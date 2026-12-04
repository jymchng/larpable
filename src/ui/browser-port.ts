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

import type {
  BrowserActionTarget,
  BrowserActionResult,
  BrowserCaptureReport,
  BrowserPort,
  BrowserSnapshot,
} from "@/agent/tools/types";
import { INTERRUPTED_REFUSAL, type TabArbiter } from "@/ui/tab-arbiter";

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
 * How a mutating action names the element it acts on (PRD 07 §9.1 click/type).
 *
 * A model cannot hand over a DOM node, so it names one the way the snapshot described it: by role
 * and/or accessible name, or by a CSS selector when it knows the markup. Kept as data rather than a
 * selector string so the *resolution* can be bounded and explained — "no button named Save" is a
 * usable answer, whereas `querySelectorAll` returning nothing is not.
 */
export interface ActionTarget {
  /** A CSS selector, tried first because it is the most precise thing a model can say. */
  selector?: string;
  /** A role word, as `controlRole` reports it: `button`, `link`, `text input`. */
  role?: string;
  /** The accessible name, matched case-insensitively against `controlName`. */
  name?: string;
}

/** How many candidates an ambiguous target may match before it is refused as ambiguous. */
export const AMBIGUOUS_LIMIT = 2;

export interface TargetResolution {
  /** The element, when exactly one matched. */
  element: Element | null;
  /** How many candidates matched; more than one means the caller should be more specific. */
  matched: number;
  /** A human sentence explaining the outcome, always set. */
  detail: string;
}

/**
 * Resolve an `ActionTarget` to one element, or explain why not.
 *
 * Bounded and total: it never throws on a bad selector (a model writes those), and it refuses an
 * ambiguous target rather than acting on the first match — clicking the wrong `Delete` is a far
 * worse outcome than being told to be more specific.
 */
export function resolveTarget(document: Document, target: ActionTarget): TargetResolution {
  const candidates = (): Element[] => {
    if (target.selector !== undefined && target.selector.trim() !== "") {
      let found: Element[];
      try {
        found = Array.from(document.querySelectorAll(target.selector));
      } catch {
        // An invalid selector is a model error, not a crash. Reported like any other miss.
        found = [];
      }
      if (found.length === 0) {
        return [];
      }
      return found;
    }
    const all = Array.from(document.querySelectorAll(CONTROL_SELECTOR));
    const byRole =
      target.role === undefined
        ? all
        : all.filter((element) => controlRole(element).toLowerCase() === target.role?.toLowerCase());
    if (target.name === undefined) return byRole;
    const wanted = target.name.trim().toLowerCase();
    return byRole.filter((element) => controlName(element).toLowerCase().includes(wanted));
  };

  const found = candidates();
  if (found.length === 0) {
    return { element: null, matched: 0, detail: "Nothing on the page matched that target." };
  }
  if (found.length >= AMBIGUOUS_LIMIT) {
    const names = found.slice(0, 4).map((element) => `${controlRole(element)} "${controlName(element)}"`);
    return {
      element: null,
      matched: found.length,
      detail: `That target matched ${String(found.length)} elements (${names.join(", ")}), so nothing was touched. Use a selector to name one.`,
    };
  }
  const first = found[0] ?? null;
  if (first === null) {
    return { element: null, matched: 0, detail: "Nothing on the page matched that target." };
  }
  return {
    element: first,
    matched: 1,
    detail: `${controlRole(first)} "${controlName(first)}"`,
  };
}

/**
 * Click an element the way a person does enough for a page to react.
 *
 * `HTMLElement.click()` dispatches the full trusted-ish sequence the DOM defines for a programmatic
 * click, and it is what every test tool uses. Calling it rather than dispatching a bare `MouseEvent`
 * is deliberate: a React `onClick` and a plain `addEventListener("click")` both receive it, whereas a
 * hand-built event with missing `bubbles` reaches only one.
 */
export function clickElement(element: Element): void {
  // `ownerDocument.defaultView` is null for a document that was never attached to a window
  // (`DOMParser`, an inert template). Guarding on it rather than asserting is what lets this
  // function work on both a live frame and a parsed one.
  const view = element.ownerDocument.defaultView;
  const HTMLElementCtor = view?.HTMLElement;
  if (HTMLElementCtor !== undefined && element instanceof HTMLElementCtor) {
    element.click();
    return;
  }
  element.dispatchEvent(new Event("click", { bubbles: true }));
}

/**
 * Type into a field the way a person does, as far as a DOM can be driven.
 *
 * A real keystroke cannot be synthesised: `dispatchEvent` produces an event with `isTrusted: false`,
 * which is what the platform's own input machinery would set, and no trusted event can be minted
 * from script. So the value is set the way React's controlled inputs observe it — through the
 * prototype's native setter, which is what makes React's synthetic `input` handler fire — and then
 * the events a listener would expect are dispatched. That is a faithful *enough* simulation for the
 * page's own handlers, and it is the reason the result reports what it did rather than claiming a
 * keystroke happened.
 */
export function typeIntoElement(element: Element, text: string): { ok: boolean; detail: string } {
  const view = element.ownerDocument.defaultView;
  const InputCtor = view?.HTMLInputElement;
  const TextareaCtor = view?.HTMLTextAreaElement;

  const isInput = InputCtor !== undefined && element instanceof InputCtor;
  const isTextarea = TextareaCtor !== undefined && element instanceof TextareaCtor;

  if (isInput || isTextarea) {
    const field = element as HTMLInputElement | HTMLTextAreaElement;
    const prototype = isTextarea ? TextareaCtor!.prototype : InputCtor!.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter === undefined) return { ok: false, detail: "That field has no writable value." };
    // The prototype's own setter, not `field.value = text`: React installs a value tracker on the
    // element instance, and writing through the instance is exactly what it does not observe.
    setter.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    field.focus();
    return {
      ok: true,
      detail: `typed ${String(text.length)} characters into ${controlRole(field)} "${controlName(field)}"`,
    };
  }

  // A detached document has no `HTMLInputElement` constructor to check against, so a plain
  // `contenteditable` region is recognised by its attribute rather than by its interface.
  if (element.getAttribute("contenteditable") !== null && element.getAttribute("contenteditable") !== "false") {
    element.textContent = text;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true, detail: `set the text of the editable region "${controlName(element)}"` };
  }

  return {
    ok: false,
    detail: `"${controlName(element)}" is a ${controlRole(element)} and does not accept text.`,
  };
}

/** The keys a page can reasonably be sent, keyed by the name a caller uses. */
const NAMED_KEYS: Readonly<Record<string, { key: string; code: string; keyCode: number }>> = {
  Enter: { key: "Enter", code: "Enter", keyCode: 13 },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  Delete: { key: "Delete", code: "Delete", keyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  Home: { key: "Home", code: "Home", keyCode: 36 },
  End: { key: "End", code: "End", keyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  Space: { key: " ", code: "Space", keyCode: 32 },
};

/**
 * Send one key press to whatever the page has focused (PRD 07 §9.1 `press(key)`).
 *
 * Same limit as typing, stated rather than papered over: a synthetic `KeyboardEvent` has
 * `isTrusted: false`, and **the browser's own default actions do not run** — a dispatched
 * `keydown` does not move the caret, submit a form on Enter, or activate a button. So a page whose
 * behaviour lives in its own `keydown`/`keyup` handlers (a combobox, a shortcut, a grid) responds
 * exactly as it would to a person, and a page relying on the platform's default action does not.
 * The result says which happened by naming the focused element, so a caller can tell that the key
 * went *somewhere* rather than assuming it did what a keystroke would.
 *
 * `Tab` is refused rather than faked: focus traversal is a default action, so a dispatched Tab
 * moves nothing, and reporting "pressed Tab" would be a lie about the one thing the caller wanted.
 */
export function pressKey(document: Document, key: string): { ok: boolean; detail: string } {
  const view = document.defaultView;
  if (view === null) return { ok: false, detail: "The page has no window to send a key to." };

  if (key === "Tab") {
    return {
      ok: false,
      detail: "Tab cannot be sent from script: moving focus is the browser's own default action, and a dispatched key event does not perform it.",
    };
  }

  // A single character is its own key; anything longer must be one of the named keys.
  const named = NAMED_KEYS[key];
  const single = [...key].length === 1;
  if (named === undefined && !single) {
    return {
      ok: false,
      detail: `"${key}" is not a key this can send. Use a single character, or one of: ${Object.keys(NAMED_KEYS).join(", ")}.`,
    };
  }

  const init: KeyboardEventInit = {
    key: named?.key ?? key,
    code: named?.code ?? "",
    bubbles: true,
    cancelable: true,
    ...(single && /^[a-z]$/i.test(key) ? { code: `Key${key.toUpperCase()}` } : {}),
  };

  const target = document.activeElement ?? document.body;
  if (target === null) return { ok: false, detail: "The page has nothing to send a key to." };

  const KeyboardEventCtor = view.KeyboardEvent;
  if (KeyboardEventCtor === undefined) return { ok: false, detail: "The page has no KeyboardEvent to construct." };

  const down = new KeyboardEventCtor("keydown", init);
  target.dispatchEvent(down);
  // `keypress` for the printable keys that still get one, matching the browser's own order.
  if (single) target.dispatchEvent(new KeyboardEventCtor("keypress", init));
  target.dispatchEvent(new KeyboardEventCtor("keyup", init));

  const where = document.activeElement === null || document.activeElement === document.body
    ? "the page body"
    : `${controlRole(document.activeElement)} "${controlName(document.activeElement)}"`;
  // A page that called `preventDefault` owns this key; that is the signal the caller needs, since
  // the browser's own default action never runs for a synthetic event either way.
  const handled = down.defaultPrevented ? " (the page handled it)" : "";
  return { ok: true, detail: `sent ${named === undefined ? `"${key}"` : key} to ${where}${handled}` };
}

/**
 * Navigate the frame to a same-origin path on the running app.
 *
 * Only the path is accepted, never another origin: PRD 07 §4 refuses external browsing because a
 * frame that leaves the workspace is no longer testing the user's app, and an agent that could
 * navigate anywhere could make the preview show a page the user did not ask for.
 */
export function navigateFrame(frame: HTMLIFrameElement, path: string): { ok: boolean; detail: string } {
  if (!path.startsWith("/")) {
    return { ok: false, detail: "Only a path beginning with / can be navigated to, because the preview only shows this app." };
  }
  const view = frame.contentWindow;
  if (view === null) return { ok: false, detail: "The preview frame has no window." };
  try {
    view.location.assign(path);
    return { ok: true, detail: `navigated to ${path}` };
  } catch {
    // A cross-origin frame, or a document that refuses navigation.
    return { ok: false, detail: "The preview could not be navigated (its document is not readable from here)." };
  }
}

/** Resolve a target, then apply one action to the element it names. */
function resolveAnd(
  document: Document,
  target: BrowserActionTarget,
  act: (element: Element) => { ok: boolean; detail: string } | void,
): { ok: boolean; detail: string } {
  const resolved = resolveTarget(document, target);
  if (resolved.element === null) return { ok: false, detail: resolved.detail };
  const outcome = act(resolved.element);
  return outcome ?? { ok: true, detail: resolved.detail };
}

/** The frame's current URL, or a marker string when it cannot be read. Never throws. */
function readFrameUrl(frame: HTMLIFrameElement): string {
  try {
    return frame.contentWindow?.location.href ?? "(unreadable)";
  } catch {
    return "(unreadable)";
  }
}

/**
 * The port the agent's `browser_snapshot` calls.
 *
 * `getFrame` is a callback rather than a frame so the adapter always reads the frame that is on
 * screen *now*: the user can open another tab, close the pane or publish another build between
 * two tool calls, and a snapshot must describe the page they are looking at, not the one that was
 * showing when the session started.
 */
export function createBrowserPort(
  getFrame: () => HTMLIFrameElement | null,
  /**
   * Who may drive the tab (PRD 07 §9.3). Optional so the read-only port still works without one —
   * and `snapshot` never consults it, because reading is not a takeover.
   */
  arbiter?: TabArbiter | null,
  /**
   * The console/network history for the frame the app is showing (PRD 07 §18.5).
   *
   * Optional because a capture bridge is only created once the pane exists, and because the rest of
   * the port — snapshot, click, type, navigate — is useful without it. Absent, the two capture tools
   * report "not available" rather than an empty history, which is the difference between "the page
   * logged nothing" and "nobody was listening".
   */
  capture?: () => { console: BrowserCaptureReport; network: BrowserCaptureReport } | null,
): BrowserPort {
  /**
   * Run one mutating action under §9.3 arbitration.
   *
   * The order is the whole point: **check ownership, then act, then re-check**. A grant at the start
   * does not survive the user touching the page during the action, so the re-check is what turns
   * "the user grabbed the tab" into an honest reply instead of a silent half-applied interaction.
   * Ownership is also re-released here when the action was the only one in flight, so the tab goes
   * back to the user without a second tool call.
   */
  const act = (
    perform: (document: Document) => { ok: boolean; detail: string },
    options: { signal?: AbortSignal | undefined } | undefined,
  ): Promise<BrowserActionResult> => {
    if (options?.signal?.aborted === true) {
      return Promise.resolve({ ok: false, detail: "The turn was cancelled before the page was touched." });
    }
    if (arbiter != null) {
      const started = arbiter.beginAction();
      if ("refusal" in started) {
        return Promise.resolve({
          ok: false,
          detail: "Nothing was done: the tab is the user's.",
          refusal: { code: started.refusal.code, message: started.refusal.message },
        });
      }
      try {
        const frame = getFrame();
        const document = frame?.contentDocument ?? null;
        if (document === null) {
          return Promise.resolve({ ok: false, detail: "No page is open in the preview, so there was nothing to act on." });
        }
        const outcome = perform(document);
        if (!started.token.valid) {
          // The user took the tab back during the action: say so rather than report a success.
          return Promise.resolve({
            ok: false,
            detail: outcome.detail,
            refusal: { code: INTERRUPTED_REFUSAL.code, message: INTERRUPTED_REFUSAL.message },
          });
        }
        return Promise.resolve({
          ok: outcome.ok,
          detail: outcome.detail,
          ...(frame === null ? {} : { url: readFrameUrl(frame) }),
        });
      } finally {
        arbiter.endAction();
        // Give it back when nothing else is running, so the user is not left holding a lease the
        // agent forgot about. `release` itself refuses while an action is in flight.
        arbiter.release();
      }
    }
    const frame = getFrame();
    const document = frame?.contentDocument ?? null;
    if (document === null) {
      return Promise.resolve({ ok: false, detail: "No page is open in the preview, so there was nothing to act on." });
    }
    const outcome = perform(document);
    return Promise.resolve({ ok: outcome.ok, detail: outcome.detail });
  };

  const UNAVAILABLE: BrowserCaptureReport = {
    available: false,
    text: "",
    counts: { console: 0, errors: 0, requests: 0, failed: 0 },
  };

  /**
   * Both capture methods share everything but which report they hand back.
   *
   * `available: false` is not an empty history: it means nobody was listening (no capture bridge, no
   * page). The tool says that out loud, because a model told "nothing logged" will conclude the page
   * is fine.
   */
  const captureReport =
    (kind: "console" | "network") =>
    (options?: { signal?: AbortSignal | undefined }): Promise<BrowserCaptureReport> => {
      if (options?.signal?.aborted === true) return Promise.resolve(UNAVAILABLE);
      const both = capture?.() ?? null;
      if (both === null) return Promise.resolve(UNAVAILABLE);
      return Promise.resolve(both[kind]);
    };

  return {
    consoleLog: captureReport("console"),
    networkLog: captureReport("network"),
    click: (target, options) => act((document) => resolveAnd(document, target, clickElement), options),
    type: (target, text, options) =>
      act((document) => resolveAnd(document, target, (element) => typeIntoElement(element, text)), options),
    press: (key, options) => act((document) => pressKey(document, key), options),
    navigate: (path, options) => {
      if (options?.signal?.aborted === true) {
        return Promise.resolve({ ok: false, detail: "The turn was cancelled before the page was touched." });
      }
      const frame = getFrame();
      if (frame === null) return Promise.resolve({ ok: false, detail: "No page is open in the preview." });
      if (arbiter != null) {
        const started = arbiter.beginAction();
        if ("refusal" in started) {
          return Promise.resolve({
            ok: false,
            detail: "Nothing was done: the tab is the user's.",
            refusal: { code: started.refusal.code, message: started.refusal.message },
          });
        }
        try {
          const outcome = navigateFrame(frame, path);
          if (!started.token.valid) {
            return Promise.resolve({
              ok: false,
              detail: outcome.detail,
              refusal: { code: INTERRUPTED_REFUSAL.code, message: INTERRUPTED_REFUSAL.message },
            });
          }
          return Promise.resolve({ ok: outcome.ok, detail: outcome.detail });
        } finally {
          arbiter.endAction();
          arbiter.release();
        }
      }
      const outcome = navigateFrame(frame, path);
      return Promise.resolve({ ok: outcome.ok, detail: outcome.detail });
    },
    snapshot: (options) => {
      // A cancelled turn must not wait on a frame, and reading is synchronous — so between the
      // cancel and the read there is nothing to wait for, only a decision not to read.
      if (options?.signal?.aborted === true) return Promise.resolve(null);
      return Promise.resolve(snapshotFrame(getFrame()));
    },
  };
}
