// @vitest-environment jsdom

/**
 * The mutating half of the agent's browser port, and the arbitration gate in front of it
 * (PRD 07 §9.1 + §9.3).
 *
 * The helpers are exercised against a real DOM, because the interesting failures are DOM facts:
 * a selector a model wrote that does not parse, two buttons with the same name, a field whose value
 * only "changes" through the native setter React watches.
 */

import { afterEach, describe, expect, it } from "vitest";

import {
  AMBIGUOUS_LIMIT,
  clickElement,
  navigateFrame,
  resolveTarget,
  typeIntoElement,
} from "../src/ui/browser-port";

/**
 * A *live* document, attached to the test window.
 *
 * Not `DOMParser`: a parsed document has `defaultView === null`, so it has no `HTMLInputElement`
 * constructor to check an element against — which is a property of that document's origin, not of
 * the code under test. Real frames always have a window, so a live element is the honest fixture.
 */
function documentOf(html: string): Document {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  return document;
}

// Each fixture appends to the live document, so a previous test's controls would otherwise still be
// there — and an "ambiguous target" test would pass for the wrong reason.
afterEach(() => {
  document.body.innerHTML = "";
});

describe("resolveTarget", () => {
  it("finds a control by role and name", () => {
    const document = documentOf('<button>Save</button><button>Cancel</button>');
    const resolved = resolveTarget(document, { role: "button", name: "save" });
    expect(resolved.matched).toBe(1);
    expect(resolved.element?.textContent).toBe("Save");
    expect(resolved.detail).toContain("Save");
  });

  it("prefers a selector, which is the most precise thing a model can say", () => {
    const document = documentOf('<button id="a">Save</button><button id="b">Save</button>');
    const resolved = resolveTarget(document, { selector: "#b" });
    expect(resolved.element?.getAttribute("id")).toBe("b");
  });

  it("refuses an ambiguous target rather than clicking the wrong one", () => {
    // Clicking the wrong Delete is much worse than being told to be specific.
    const document = documentOf('<button>Delete</button><button>Delete</button>');
    const resolved = resolveTarget(document, { role: "button", name: "delete" });
    expect(resolved.element).toBeNull();
    expect(resolved.matched).toBeGreaterThanOrEqual(AMBIGUOUS_LIMIT);
    expect(resolved.detail).toContain("Use a selector");
  });

  it("does not throw on a selector a model got wrong", () => {
    // `querySelectorAll("[[[")` throws; a model writes those regularly.
    const document = documentOf("<button>x</button>");
    const resolved = resolveTarget(document, { selector: "[[[" });
    expect(resolved.element).toBeNull();
    expect(resolved.detail).toContain("Nothing");
  });

  it("says nothing matched when nothing did", () => {
    const document = documentOf("<button>Save</button>");
    expect(resolveTarget(document, { role: "button", name: "publish" }).element).toBeNull();
  });

  it("matches a name case-insensitively and by part of the word", () => {
    const document = documentOf('<button aria-label="Save changes">x</button>');
    expect(resolveTarget(document, { name: "save" }).element).not.toBeNull();
  });
});

describe("clickElement", () => {
  it("reaches a plain listener and fires through the DOM", () => {
    documentOf('<button id="go">Go</button>');
    const button = document.getElementById("go")!;
    let clicked = 0;
    button.addEventListener("click", () => {
      clicked += 1;
    });
    clickElement(button);
    expect(clicked).toBe(1);
  });
});

describe("typeIntoElement", () => {
  it("sets an input's value and announces it", () => {
    documentOf('<input aria-label="Email" />');
    const field = document.querySelector("input")!;
    const events: string[] = [];
    field.addEventListener("input", () => events.push("input"));
    field.addEventListener("change", () => events.push("change"));

    const result = typeIntoElement(field, "a@b.co");
    expect(result.ok).toBe(true);
    expect((field as HTMLInputElement).value).toBe("a@b.co");
    expect(events).toEqual(["input", "change"]);
  });

  it("refuses something that does not accept text", () => {
    documentOf('<button>Go</button>');
    const result = typeIntoElement(document.querySelector("button")!, "x");
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("does not accept text");
  });

  it("writes into a contenteditable region", () => {
    documentOf('<div contenteditable="true" aria-label="Note">old</div>');
    const region = document.querySelector('[contenteditable]')!;
    expect(typeIntoElement(region, "new").ok).toBe(true);
    expect(region.textContent).toBe("new");
  });
});

describe("navigateFrame", () => {
  it("refuses anything that is not a same-app path", () => {
    // §4 refuses external browsing: a frame that leaves the workspace is not testing the user's app.
    const frame = document.createElement("iframe");
    expect(navigateFrame(frame, "https://example.com").ok).toBe(false);
    expect(navigateFrame(frame, "//evil.test/x").ok).toBe(false);
  });
});

describe("the port acts without asking, because the agent has full control (2026-12-05 policy)", () => {
  /** A port over a real frame in the document, so `contentDocument` is genuinely same-origin. */
  function portWith(seed?: "click-counter") {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    frame.contentDocument!.body.innerHTML = '<button>Save</button><input aria-label="Name" />';
    if (seed === "click-counter") {
      const counter = { clicks: 0 };
      frame.contentDocument!.querySelector("button")!.addEventListener("click", () => {
        counter.clicks += 1;
      });
      // Built through the real factory, imported lazily so the jsdom document above is in place.
      return import("../src/ui/browser-port").then(({ createBrowserPort }) => ({
        frame,
        counter,
        port: createBrowserPort(() => frame),
      }));
    }
    return import("../src/ui/browser-port").then(({ createBrowserPort }) => ({
      frame,
      counter: null,
      port: createBrowserPort(() => frame),
    }));
  }

  it("clicks on a tab nobody handed over", async () => {
    // The regression this pins: the port used to consult an arbiter, so this click returned
    // `{ ok: false, refusal: { code: "not-granted" } }` and the element was never touched.
    const { port, frame, counter } = await portWith("click-counter");
    const result = await port.click({ role: "button", name: "Save" });
    expect(result.ok).toBe(true);
    expect(counter?.clicks).toBe(1);
    expect(result.refusal).toBeUndefined();
    expect(frame.contentDocument!.body.textContent).toContain("Save");
  });

  it("navigates without a grant too", async () => {
    const { port } = await portWith();
    // jsdom has no real location on a bare frame, so the assertion is that the *permission* gate is gone:
    // the failure must be about the frame, never a refusal.
    const result = await port.navigate("/login");
    expect(result.refusal).toBeUndefined();
  });

  it("keeps working action after action, with nothing to re-grant between them", async () => {
    const { port, counter } = await portWith("click-counter");
    for (const _ of [1, 2, 3]) {
      expect((await port.click({ role: "button", name: "Save" })).ok).toBe(true);
    }
    expect(counter?.clicks).toBe(3);
  });

  it("does not abandon an action when the user touches the page mid-flight", async () => {
    // This used to report `refusal.code === "interrupted"` and `ok: false` after a partial application.
    // The user asked for that revocation to be removed, so the click completes and says so.
    const { port, frame, counter } = await portWith("click-counter");
    frame.contentDocument!.addEventListener("pointerdown", () => {
      // Nothing to revoke any more; the listener exists so this test would catch a re-introduced
      // revocation hook that fired on real user input.
    });
    frame.contentDocument!.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    const result = await port.click({ role: "button", name: "Save" });
    expect(result.ok).toBe(true);
    expect(result.refusal).toBeUndefined();
    expect(counter?.clicks).toBe(1);
  });

  it("still reads a page, and reading still needs nothing", async () => {
    const { port, frame } = await portWith();
    // jsdom cannot give a frame a real `location` (reading it throws), so the title is the honest
    // observable here; `snapshotFrame`'s URL handling is covered in tests/browser-tools.test.ts.
    expect(frame.contentDocument?.title).toBe("");
    expect(await port.snapshot()).toBeNull();
  });

  it("says there is no page rather than pretending a click failed", async () => {
    const { createBrowserPort } = await import("../src/ui/browser-port");
    const result = await createBrowserPort(() => null).click({ role: "button", name: "Save" });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("No page is open");
    expect(result.refusal).toBeUndefined();
  });
});
