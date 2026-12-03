/**
 * Browser tools (PRD 07 §9) — the read-only half.
 *
 * §9.1 lists a full surface: snapshot, click, type, navigate, screenshot, console, network. This
 * file ships `browser_snapshot` and nothing else, on purpose:
 *
 * - A *snapshot* answers the question an agent has right after it writes a component — "did it
 *   render, and does the markup mean what I meant?" — and it answers it without touching the
 *   page. The user keeps their tab exactly as it was.
 * - Every other §9.1 tool either mutates the page or needs instrumentation that does not exist
 *   in this codebase yet (console and network capture need a hook inside the preview frame; see
 *   `src/gateway/html-inject.ts`, which is the only place anything is injected). Shipping those
 *   behind a half-built bridge would give the model a tool that answers *something* and lets it
 *   believe it is the truth.
 * - §9.3 requires that a tool not surprise the user by taking over the tab they are using.
 *   Reading raises no such question, so it needs no arbitration — which means it can ship before
 *   the ownership question is answered.
 *
 * The tool asks the port; it never describes what it hopes the page says. A `null` snapshot
 * means no page is showing, and it is reported as that, not as an empty document.
 */

import { clampText, defineTool, failure, success, type AgentTool } from "./types";
import type { BrowserActionTarget } from "./types";

export const browserSnapshotTool: AgentTool = defineTool(
  {
    name: "browser_snapshot",
    description:
      "Read the page currently open in the preview: its URL, title, viewport size, and an " +
      "outline of its headings, landmarks and form controls. Use it to check that what you " +
      "built actually rendered. It only reads — it cannot click, type or navigate.",
    readOnly: true,
    parameters: {
      type: "object",
      description: "browser_snapshot arguments",
      properties: {},
      required: [],
    },
  },
  async (_args, context) => {
    if (context.browser == null) {
      return failure(
        "This run has no browser to inspect, so nothing was read. Do not describe the page as if you had seen it.",
      );
    }
    // A tool must honour the signal (§ tool contract): a cancelled turn should not wait on a frame.
    if (context.signal?.aborted === true) return failure("The turn was cancelled before the page was read.");

    const snapshot = await context.browser.snapshot({ signal: context.signal });
    if (snapshot === null) {
      return failure(
        "No page is open in the preview, so there was nothing to read. Publish a build first, then look again.",
        { url: null },
      );
    }

    const lines = [
      `URL: ${snapshot.url}`,
      `Title: ${snapshot.title === "" ? "(none)" : snapshot.title}`,
      `Viewport: ${String(snapshot.viewport.width)}x${String(snapshot.viewport.height)}`,
    ];
    if (snapshot.controls > 0) lines.push(`Interactive controls: ${String(snapshot.controls)}`);
    lines.push(
      snapshot.outline.trim() === ""
        ? "The document has no headings, landmarks or controls to outline."
        : `Outline:\n${snapshot.outline}`,
    );
    return success(clampText(lines.join("\n")), {
      url: snapshot.url,
      title: snapshot.title,
      controls: snapshot.controls,
      viewport: snapshot.viewport,
    });
  },
);

/**
 * The target parameters every mutating tool shares.
 *
 * Described in the tool's own words because the model chooses from them: a selector when it knows
 * the markup, otherwise the role and name a snapshot showed it. All three are optional at the schema
 * level and validated by the resolver, which explains a miss far better than a schema error can.
 */
const TARGET_PARAMETERS = {
  selector: {
    type: "string",
    description: "A CSS selector for the element, e.g. `#login button[type=submit]`. Most precise; try it first.",
  },
  role: {
    type: "string",
    description: "The element's role as the snapshot reported it: button, link, text input, select, textarea.",
  },
  name: {
    type: "string",
    description: "Part of the element's visible or accessible name, case-insensitive, e.g. `Save`.",
  },
} as const;

/** Read a target out of tool arguments, ignoring anything that is not a string. */
function targetOf(args: Record<string, unknown>): BrowserActionTarget {
  const pick = (key: string): string | undefined => {
    const value = args[key];
    return typeof value === "string" && value.trim() !== "" ? value : undefined;
  };
  return { selector: pick("selector"), role: pick("role"), name: pick("name") };
}

/** The failure a model gets when it has not been granted the tab, worded so it stops and asks. */
function refusalFailure(refusal: { code: string; message: string }): ReturnType<typeof failure> {
  return failure(refusal.message, { refused: true, code: refusal.code });
}

export const browserClickTool: AgentTool = defineTool(
  {
    name: "browser_click",
    description:
      "Click an element in the preview. Name it with a CSS selector, or by its role and/or name as " +
      "`browser_snapshot` reported them. The tab must have been handed to you first; if the user is " +
      "using the page this refuses and tells you so.",
    // Mutating: it changes the page, and the schema has no "do not replay" flag, so the
    // description says so and the tool reports exactly what it did.
    readOnly: false,
    parameters: {
      type: "object",
      description: "browser_click arguments",
      properties: { ...TARGET_PARAMETERS },
      required: [],
    },
  },
  async (args, context) => {
    const browser = context.browser;
    if (browser == null) {
      return failure("This run has no browser, so nothing was clicked. Do not describe the page as if you had.");
    }
    const result = await browser.click(targetOf(args), { signal: context.signal });
    if (result.refusal !== undefined) return refusalFailure(result.refusal);
    return result.ok
      ? success(`Clicked ${result.detail}.`, { url: result.url ?? null })
      : failure(result.detail, { url: result.url ?? null });
  },
);

export const browserTypeTool: AgentTool = defineTool(
  {
    name: "browser_type",
    description:
      "Type text into a field in the preview. Name the field with a CSS selector or by its role and " +
      "name. The value is set the way the page's own handlers observe it, so React inputs update; " +
      "this is not a real keystroke and the result says so.",
    readOnly: false,
    parameters: {
      type: "object",
      description: "browser_type arguments",
      properties: {
        ...TARGET_PARAMETERS,
        text: { type: "string", description: "The text to put in the field." },
      },
      required: ["text"],
    },
  },
  async (args, context) => {
    const browser = context.browser;
    if (browser == null) {
      return failure("This run has no browser, so nothing was typed. Do not describe the field as if you had filled it.");
    }
    const text = typeof args.text === "string" ? args.text : "";
    const result = await browser.type(targetOf(args), text, { signal: context.signal });
    if (result.refusal !== undefined) return refusalFailure(result.refusal);
    return result.ok
      ? success(`Typed into ${result.detail}.`, { url: result.url ?? null })
      : failure(result.detail, { url: result.url ?? null });
  },
);

export const browserNavigateTool: AgentTool = defineTool(
  {
    name: "browser_navigate",
    description:
      "Navigate the preview to a path on the running app, e.g. `/login`. Only same-app paths are " +
      "allowed: the preview exists to show what you built, not the wider web.",
    readOnly: false,
    parameters: {
      type: "object",
      description: "browser_navigate arguments",
      properties: {
        path: { type: "string", description: "An absolute path beginning with /, e.g. `/about`." },
      },
      required: ["path"],
    },
  },
  async (args, context) => {
    const browser = context.browser;
    if (browser == null) {
      return failure("This run has no browser, so the preview did not move.");
    }
    const path = typeof args.path === "string" ? args.path : "";
    const result = await browser.navigate(path, { signal: context.signal });
    if (result.refusal !== undefined) return refusalFailure(result.refusal);
    return result.ok ? success(`Navigated: ${result.detail}.`) : failure(result.detail);
  },
);

export const BROWSER_TOOLS: readonly AgentTool[] = [
  browserSnapshotTool,
  browserClickTool,
  browserTypeTool,
  browserNavigateTool,
];
