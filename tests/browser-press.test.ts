// @vitest-environment jsdom
/**
 * `browser_press` (PRD 07 §9.1).
 *
 * A synthetic key event cannot perform the browser's own default action, so the tests that matter
 * are the ones pinning what this *refuses* and what it reports — a caller that believed Enter had
 * submitted a form would write a wrong conclusion into the transcript and no later tool call would
 * contradict it.
 */

import { afterEach, describe, expect, it } from "vitest";

import { pressKey } from "../src/ui/browser-port";

/** A document with one focusable input, so there is an activeElement to send keys to. */
function page(html = '<input id="field" aria-label="Email">'): Document {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (doc === null) throw new Error("jsdom gave no contentDocument");
  doc.open();
  doc.write(`<!doctype html><html><body>${html}</body></html>`);
  doc.close();
  return doc;
}

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
  document.body.innerHTML = "";
});

function trackedPage(html?: string): Document {
  const doc = page(html);
  const frame = doc.defaultView?.frameElement;
  if (frame instanceof HTMLIFrameElement) frames.push(frame);
  return doc;
}

describe("pressKey", () => {
  it("dispatches keydown, keypress and keyup for a printable character", () => {
    const doc = trackedPage();
    const seen: string[] = [];
    doc.addEventListener("keydown", (event) => seen.push(`down:${event.key}`));
    doc.addEventListener("keypress", (event) => seen.push(`press:${event.key}`));
    doc.addEventListener("keyup", (event) => seen.push(`up:${event.key}`));
    doc.body.focus();

    const result = pressKey(doc, "a");
    expect(result.ok).toBe(true);
    expect(seen).toEqual(["down:a", "press:a", "up:a"]);
  });

  it("does not send keypress for a named key, matching the browser", () => {
    // The platform does not fire `keypress` for Escape; a page counting them would double-count.
    const doc = trackedPage();
    const seen: string[] = [];
    doc.addEventListener("keypress", (event) => seen.push(event.key));

    pressKey(doc, "Escape");
    expect(seen).toEqual([]);
  });

  it("sends a named key with its real key and code", () => {
    const doc = trackedPage();
    let captured: KeyboardEvent | null = null;
    doc.addEventListener("keydown", (event) => {
      captured = event as KeyboardEvent;
    });
    pressKey(doc, "Enter");
    expect(captured).not.toBeNull();
    expect((captured as unknown as KeyboardEvent).key).toBe("Enter");
    expect((captured as unknown as KeyboardEvent).code).toBe("Enter");
    expect((captured as unknown as KeyboardEvent).bubbles).toBe(true);
  });

  it("gives a letter its Key<X> code, which is what keydown listeners compare", () => {
    const doc = trackedPage();
    let code = "";
    doc.addEventListener("keydown", (event) => {
      code = (event as KeyboardEvent).code;
    });
    pressKey(doc, "k");
    expect(code).toBe("KeyK");
  });

  it("REFUSES Tab, because moving focus is a default action it cannot perform", () => {
    // Dispatching a Tab keydown moves nothing. Reporting success would tell the caller focus had
    // moved, and the next snapshot would contradict it with no explanation.
    const doc = trackedPage();
    const result = pressKey(doc, "Tab");
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("default action");
  });

  it("refuses an unknown multi-character key and lists the ones it knows", () => {
    const doc = trackedPage();
    const result = pressKey(doc, "Hyper");
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("Enter");
    expect(result.detail).toContain("Escape");
  });

  it("says whether the page handled the key", () => {
    // `defaultPrevented` is the only signal a caller has that the page's own handler ran, since the
    // browser's default action never runs for a synthetic event.
    const doc = trackedPage();
    doc.addEventListener("keydown", (event) => event.preventDefault());
    expect(pressKey(doc, "Enter").detail).toContain("handled it");

    const plain = trackedPage();
    expect(pressKey(plain, "Enter").detail).not.toContain("handled it");
  });

  it("names the focused control, so a caller can tell where the key went", () => {
    const doc = trackedPage();
    const field = doc.getElementById("field");
    field?.focus();
    expect(pressKey(doc, "Enter").detail).toContain("Email");
  });

  it("falls back to the page body when nothing is focused, rather than failing", () => {
    const doc = trackedPage();
    (doc.activeElement as HTMLElement | null)?.blur();
    const result = pressKey(doc, "Escape");
    expect(result.ok).toBe(true);
    expect(result.detail).toContain("page body");
  });
});
