// @vitest-environment jsdom
/** Visual viewport changes keep the app shell above an on-screen keyboard. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppHeight } from "../src/ui/use-app-height";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;
let originalVisualViewport: VisualViewport | null = null;
let originalInnerHeight = 0;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  Object.defineProperty(window, "visualViewport", { configurable: true, value: originalVisualViewport });
  window.innerHeight = originalInnerHeight;
});

function HeightProbe() {
  const height = useAppHeight();
  return <output data-testid="height">{height ?? "fallback"}</output>;
}

describe("useAppHeight", () => {
  it("tracks visual viewport resizing and unregisters its listeners on unmount", () => {
    originalVisualViewport = window.visualViewport;
    originalInnerHeight = window.innerHeight;
    window.innerHeight = 900;
    const viewport = new EventTarget() as VisualViewport;
    Object.defineProperty(viewport, "height", { configurable: true, writable: true, value: 740 });
    const add = vi.spyOn(viewport, "addEventListener");
    const remove = vi.spyOn(viewport, "removeEventListener");
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<HeightProbe />));
    expect(container.textContent).toBe("740");
    expect(add).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(add).toHaveBeenCalledWith("scroll", expect.any(Function));

    act(() => {
      Object.defineProperty(viewport, "height", { configurable: true, writable: true, value: 430 });
      viewport.dispatchEvent(new Event("resize"));
    });
    expect(container.textContent).toBe("430");

    act(() => root!.unmount());
    root = null;
    expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function));
  });
});
