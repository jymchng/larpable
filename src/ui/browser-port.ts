/**
 * The agent's view of the page in the preview (PRD 07 §9.1's `snapshot`), over the frame the app
 * already holds.
 *
 * Two halves, and the split is the point:
 *
 * - `outlineDocument` is **pure** and takes a `Document`. It is where the judgement lives — which
 *   elements are worth telling a model about, how much of each, and what "bounded" means — so it
 *   can be tested against a real DOM in jsdom without a frame, a guest or a browser.
 * - `createBrowserPort` is the adapter that reaches a `HTMLIFrameElement` and calls the pure half.
 *   It exists because `ToolContext.browser` may not import the UI's object graph, exactly as
 *   `preview-port.ts` explains for the preview controller.
 *
 * Why this access is allowed at all: the preview frame is same-origin
 * (`PREVIEW_IFRAME_SANDBOX` includes `allow-same-origin`, `src/preview/sandbox.ts`), which is what
 * lets `readFrameUrl`/`readFrameTitle` already read `contentWindow.location` and
 * `contentDocument.title`. That is a deliberate, documented cost of the current design, and one
 * with a real consequence: the text read here is **guest-authored** (the user's own project, but
 * still untrusted input), so it is bounded hard and the tool tells the model it is data.
 *
 * A separate preview origin — deferred in `docs/preview-origin-plan.md` — would make
 * `contentDocument` throw for every read. That is why every read here is defensive and returns
 * `null` rather than throwing: the day that lands, the tool reports "nothing to look at" instead
 * of breaking the turn.
 */

import type { BrowserPort, BrowserSnapshot } from "@/agent/tools/types";

/** How many outline lines a snapshot may carry. Beyond this the model is reading a sitemap. */
export const OUTLINE_MAX_LINES = 60;

/** How long one outline line may be. A heading is not a paragraph. */
export const OUTLINE_MAX_LINE = 120;

/** How many controls are counted at most, so a table of 500 rows cannot blow the budget. */
export const CONTROL_COUNT_LIMIT = 200;

/** The roles a document's skeleton is made of, in the order they read usefully. */
const LANDMARK_SELECTOR = [
  "header",
  "nav",
  "main",
  "aside",
  "footer",
  "form",
  "[role='banner']",
  "[role='navigation']",
  "[role='main']",
  "[role='complementary']",
  "[role='contentinfo']",
  "[role='region']",
].join(",");

const HEADING_SELECTOR = "h1, h2, h3, h4, h5, h6";

/** A control's own words: its accessible name, roughly, without a full a11y tree. */
const CONTROL_SELECTOR = "a[href], button, input, select, textarea, [role='button'], [role='link']";

const TAG_ROLE: Record<string, string> = {
  header: "banner",
  nav: "navigation",
  main: "main",
  aside: "complementary",
  footer: "contentinfo",
  form: "form",
  h1: "heading 1",
  h2: "heading 2",
  h3: "heading 3",
  h4: "heading 4",
  h5: "heading 5",
  h6: "heading 6",
};

/** Collapse whitespace and bound a single line, because guest markup is not tidy. */
function oneLine(text: string, limit = OUTLINE_MAX_LINE): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 1)}…`;
}

/**
 * The word a control is announced by: `aria-label`, then `aria-labelledby`'s text, then its own
 * text, then a `name`/`placeholder`/`value` as the last resort. Deliberately *not* a full
 * accessible-name computation (§9.1's a11y tree is a larger job); it is the label a person would
 * use, which is all a snapshot needs.
 */
function controlName(element: Element): string {
  const aria = element.getAttribute("aria-label");
  if (aria !== null && aria.trim() !== "") return oneLine(aria, 60);

  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy !== null) {
    const root = element.ownerDocument;
    const text = labelledBy
      .split(/\s+/u)
      .map((id) => root.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (text.trim() !== "") return oneLine(text, 60);
  }

  const own = element.textContent ?? "";
  if (own.trim() !== "") return oneLine(own, 60);

  for (const attribute of ["name", "placeholder", "title", "value", "alt"]) {
    const value = element.getAttribute(attribute);
    if (value !== null && value.trim() !== "") return oneLine(value, 60);
  }
  return "(unlabelled)";
}

/** The role a control reads as. */
function controlRole(element: Element): string {
  const explicit = element.getAttribute("role");
  if (explicit !== null && explicit.trim() !== "") return explicit.trim();
  const tag = element.tagName.toLowerCase();
  if (tag === "a") return "link";
  if (tag === "input") {
    const type = element.getAttribute("type")?.toLowerCase() ?? "text";
    return type === "submit" || type === "button" ? "button" : `${type} input`;
  }
  if (tag === "select") return "select";
  if (tag === "textarea") return "textarea";
  return tag;
}

export interface Outline {
  /** The bounded, line-per-element description. */
  text: string;
  /** How many interactive controls the document has, capped at `CONTROL_COUNT_LIMIT`. */
  controls: number;
  /** True when the outline was cut by `OUTLINE_MAX_LINES`. */
  truncated: boolean;
}

/**
 * A document's skeleton, as lines.
 *
 * Landmarks first, in document order, then headings, then a count and a sample of controls. The
 * order is the one that answers "is the page structurally what I meant": a missing `<main>` or a
 * heading that came out as an `h3` is visible immediately, whereas a list of every link is noise
 * until the skeleton is known to be right.
 */
export function outlineDocument(document: Document): Outline {
  const lines: string[] = [];

  for (const element of document.querySelectorAll(LANDMARK_SELECTOR)) {
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role")?.trim() ?? TAG_ROLE[tag] ?? tag;
    // A landmark's own words: its heading if it has one, else its aria-label, else nothing.
    const heading = element.querySelector(HEADING_SELECTOR);
    const label =
      element.getAttribute("aria-label")?.trim() ??
      (heading === null ? "" : oneLine(heading.textContent ?? "", 60));
    const named = label === "" ? "" : ` "${label}"`;
    lines.push(oneLine(`<${tag}> ${role}${named}`));
  }

  for (const element of document.querySelectorAll(HEADING_SELECTOR)) {
    const role = TAG_ROLE[element.tagName.toLowerCase()] ?? "heading";
    const text = oneLine(element.textContent ?? "");
    lines.push(oneLine(`${role}: ${text === "" ? "(empty)" : text}`));
  }

  const controls = document.querySelectorAll(CONTROL_SELECTOR);
  const sample = Array.from(controls)
    .slice(0, 12)
    .map((element) => `${controlRole(element)} "${controlName(element)}"`);
  if (sample.length > 0) lines.push(`controls (${String(controls.length)}): ${sample.join(", ")}`);

  const truncated = lines.length > OUTLINE_MAX_LINES;
  return {
    text: lines.slice(0, OUTLINE_MAX_LINES).join("\n"),
    controls: Math.min(controls.length, CONTROL_COUNT_LIMIT),
    truncated,
  };
}

/**
 * A snapshot of a frame, or `null` when there is nothing readable.
 *
 * Every read is guarded: a not-yet-loaded frame, a cross-origin document and a detached frame all
 * throw, and all three mean the same thing to a caller — no observation.
 */
export function snapshotFrame(
  frame: HTMLIFrameElement | null,
  /**
   * The URL to report, when the caller already knows it.
   *
   * Exists because jsdom cannot give an iframe a real location — `replaceState` to any other URL
   * throws `SecurityError` — so the one thing a jsdom test cannot supply is the URL, while
   * everything else (document, title, outline, viewport) it supplies for real. The app never
   * passes this: a browser always knows its own frame's URL, and reading it is the honest source.
   */
  knownUrl?: string,
): BrowserSnapshot | null {
  if (frame === null) return null;
  const view = frame.contentWindow;
  const document = frame.contentDocument;
  if (view === null || document === null) return null;

  let url: string;
  let title: string;
  let outline: Outline;
  let width: number;
  let height: number;
  try {
    url = knownUrl ?? view.location.href;
    // `about:blank` is the frame before its document arrives: a page with no URL is not a page.
    if (url === "" || url === "about:blank") return null;
    title = oneLine(document.title, 200);
    outline = outlineDocument(document);
    width = view.innerWidth;
    height = view.innerHeight;
  } catch {
    return null;
  }

  return {
    url,
    title,
    outline: outline.truncated ? `${outline.text}\n(The outline was cut at ${String(OUTLINE_MAX_LINES)} lines.)` : outline.text,
    controls: outline.controls,
    viewport: { width, height },
  };
}

/**
 * The port the agent's `browser_snapshot` calls.
 *
 * `getFrame` is a callback rather than a frame so the adapter always reads the frame that is on
 * screen *now*: the user can open another tab, close the pane or publish another build between
 * two tool calls, and a snapshot must describe the page they are looking at, not the one that was
 * showing when the session started.
 */
export function createBrowserPort(getFrame: () => HTMLIFrameElement | null): BrowserPort {
  return {
    snapshot: (options) => {
      // A cancelled turn must not wait on a frame, and reading is synchronous — so between the
      // cancel and the read there is nothing to wait for, only a decision not to read.
      if (options?.signal?.aborted === true) return Promise.resolve(null);
      return Promise.resolve(snapshotFrame(getFrame()));
    },
  };
}
