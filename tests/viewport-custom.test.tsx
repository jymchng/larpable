// @vitest-environment jsdom
/**
 * The custom-size affordance, driven through the real toolbar and the real pane.
 *
 * The pure rules live in `viewport.test.ts` and `viewport-preferences.test.ts`; this file proves
 * the other half — that a keyboard user can reach the fields, that an unusable draft cannot
 * silently apply an old size, and that the size the user typed is still there after a reload of
 * the app (a remount of the pane, which is what a reload is to `localStorage`).
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PreviewPhase } from "../src/preview/controller";
import { PREVIEW_PREFIX } from "../src/preview/routing";
import { PreviewPane } from "../src/ui/preview-pane";
import { PreviewDeviceToolbar } from "../src/ui/preview-chrome";
import { viewportFor } from "../src/ui/viewport";
import { VIEWPORT_CHOICE_STORAGE_KEY, parseStoredViewportChoice } from "../src/ui/viewport-preferences";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const idle: PreviewPhase = { kind: "idle" };
const ready: PreviewPhase = {
  kind: "ready",
  buildId: "build-custom-1",
  url: `${PREVIEW_PREFIX}/build-custom-1/`,
  files: 2,
  served: "worker",
  note: null,
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(element: React.ReactElement): void {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(element));
}

function unmount(): void {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

const one = (selector: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
};

const maybe = (selector: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(selector);

function click(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

/**
 * Type into a controlled input the way a browser does.
 *
 * React keeps its own value tracker on the node and compares it on the way in, so assigning
 * `input.value` directly makes the change invisible to `onChange`. Going through the prototype's
 * own setter is what leaves the tracker stale, which is the same trick every React testing
 * library uses.
 */
function type(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submit(form: HTMLElement): void {
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

const pane = (phase: PreviewPhase = ready) => (
  <PreviewPane phase={phase} onRefresh={() => undefined} available />
);

describe("the custom size control", () => {
  it("is a named button in the device row, and the fields are reachable inside it", () => {
    mount(<PreviewDeviceToolbar viewport={viewportFor("desktop")} />);

    const button = one('[data-testid="preview-viewport-custom"]');
    // A pictogram with no word is still a control a screen reader can name.
    expect(button.getAttribute("aria-label")).toBe("Custom size");
    // It says whether it is the pressed preset and whether its surface is open: a popover trigger
    // that hides both facts behind a hover is unusable from a keyboard.
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("preview-viewport-custom-popover");
    // A real button, so Enter and Space both activate it without any key handler of ours.
    expect(button.tagName).toBe("BUTTON");

    click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");

    // Both number inputs carry a label of their own, which is what makes the field announce
    // "Width, edit text" rather than "edit text" twice in a row.
    expect(one('[data-testid="preview-viewport-custom-width"]').closest("label")?.textContent).toContain(
      "Width",
    );
    expect(
      one('[data-testid="preview-viewport-custom-height"]').closest("label")?.textContent,
    ).toContain("Height");
  });

  it("applies the typed size and says what it is: a frame, not a device", () => {
    let applied: { width: number; height: number } | null = null;
    mount(
      <PreviewDeviceToolbar
        viewport={viewportFor("desktop")}
        onApplyCustom={(size) => {
          applied = size;
        }}
      />,
    );

    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "1180");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "740");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    expect(applied).toEqual({ width: 1180, height: 740 });
    // The same sentence the three presets carry, because the number is exactly as much of a
    // device claim when the user typed it.
    expect(one('[data-testid="preview-viewport-custom-note"]').textContent).toContain(
      "no touch events or device pixel ratio",
    );
  });

  it("refuses to apply a draft that is not a number, and says why", () => {
    let calls = 0;
    mount(
      <PreviewDeviceToolbar
        viewport={viewportFor("desktop")}
        onApplyCustom={() => {
          calls += 1;
        }}
      />,
    );

    click(one('[data-testid="preview-viewport-custom"]'));
    const width = one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement;
    type(width, "12.5");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    // Nothing was applied: a half-typed number must not silently size the frame with the last
    // good value while the field says something else.
    expect(calls).toBe(0);
    expect(one('[data-testid="preview-viewport-custom-apply"]').hasAttribute("disabled")).toBe(true);
    expect(width.getAttribute("aria-invalid")).toBe("true");
    expect(one('[data-testid="preview-viewport-custom-note"]').textContent).toContain("whole numbers");
  });

  it("clamps a typed size the way the pure rule does, so Apply never sends 8000", () => {
    let applied: { width: number; height: number } | null = null;
    mount(
      <PreviewDeviceToolbar
        viewport={viewportFor("desktop")}
        onApplyCustom={(size) => {
          applied = size;
        }}
      />,
    );

    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "8000");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "10");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    expect(applied).toEqual({ width: 4000, height: 200 });
  });
});

describe("the custom size through the pane", () => {
  it("sizes the frame and presses its own button", () => {
    mount(pane());

    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "1180");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "740");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    expect(one('[data-testid="preview-viewport-custom"]').getAttribute("aria-pressed")).toBe("true");
    expect(one('[data-testid="preview-viewport-mobile"]').getAttribute("aria-pressed")).toBe("false");
    // The frame itself carries the size: `100vw` inside the document is 1180 px.
    expect(one('[data-testid="preview-frame-box"]').innerHTML).toContain("width: 1180px");
  });

  it("survives a reload, because a typed size is not worth retyping every morning", () => {
    mount(pane());
    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "1180");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "740");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    expect(
      parseStoredViewportChoice(localStorage.getItem(VIEWPORT_CHOICE_STORAGE_KEY)),
    ).toEqual({ name: "custom", custom: { width: 1180, height: 740 } });

    // A reload of the app is a new mount with the same `localStorage`.
    unmount();
    mount(pane());

    expect(one('[data-testid="preview-viewport-custom"]').getAttribute("aria-pressed")).toBe("true");
    expect(one('[data-testid="preview-frame-box"]').innerHTML).toContain("width: 1180px");
    // The fields reopen on the stored size, not on the default one.
    click(one('[data-testid="preview-viewport-custom"]'));
    expect(
      (maybe('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement | null)?.value,
    ).toBe("1180");
  });

  it("remembers the preset too, so a chosen frame is not forgotten on the next visit", () => {
    mount(pane({ ...idle }));
    click(one('[data-testid="preview-viewport-tablet"]'));

    unmount();
    mount(pane());

    expect(one('[data-testid="preview-viewport-tablet"]').getAttribute("aria-pressed")).toBe("true");
    expect(one('[data-testid="preview-frame-box"]').innerHTML).toContain("width: 834px");
  });

  it("a size typed earlier is still there when the user comes back to custom", () => {
    mount(pane());
    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "1180");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "740");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    // Switching to a preset does not throw the custom numbers away: they are the answer to the
    // next question, and retyping them after a glance at the tablet would be the friction this
    // control exists to remove.
    click(one('[data-testid="preview-viewport-tablet"]'));
    click(one('[data-testid="preview-viewport-custom"]'));

    expect(
      (one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement).value,
    ).toBe("1180");
  });

  it("drops a half-typed draft when the surface is closed, back to the size that is applied", () => {
    mount(pane());

    click(one('[data-testid="preview-viewport-custom"]'));
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "1180");
    type(one('[data-testid="preview-viewport-custom-height"]') as HTMLInputElement, "740");
    submit(one('[data-testid="preview-viewport-custom-form"]'));

    // A draft that was never applied must not become the next draft: closing is the undo, and
    // the fields must not reopen on a number the frame was never drawn at.
    type(one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement, "9999");
    click(one('[data-testid="preview-viewport-custom"]'));
    click(one('[data-testid="preview-viewport-custom"]'));

    expect(
      (one('[data-testid="preview-viewport-custom-width"]') as HTMLInputElement).value,
    ).toBe("1180");
  });
});
