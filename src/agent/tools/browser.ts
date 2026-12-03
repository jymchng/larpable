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

export const BROWSER_TOOLS: readonly AgentTool[] = [browserSnapshotTool];
