// @vitest-environment jsdom
/**
 * The preview browser's tabs, driven through the real pane and the real `usePortBrowser` (PRD 07
 * §6.1–6.3): the strip, the keyboard, close, the phone switcher, page zoom, Copy URL, Stop, hidden
 * frames that stay mounted, where "Open in Browser" lands, and the workspace boundary.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PortResolution } from "../src/ports/access";
import type { WorkspacePort } from "../src/ports/registry";
import type { PreviewPhase } from "../src/preview/controller";
import { PREVIEW_PREFIX } from "../src/preview/routing";
import { browserTabsStorageKey } from "../src/ui/browser-tabs";
import { usePortBrowser, type PortBrowserControl } from "../src/ui/port-browser";
import { frameStyleFor } from "../src/ui/preview-frame";
import { PreviewPane } from "../src/ui/preview-pane";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const idle: PreviewPhase = { kind: "idle" };
const ready: PreviewPhase = {
  kind: "ready",
  buildId: "build-1",
  url: `${PREVIEW_PREFIX}/build-1/`,
  files: 3,
  served: "worker",
  note: null,
};

function listed(port: number): PortResolution {
  const entry: WorkspacePort = { id: `w:${String(port)}`, workspaceId: "w", port, protocol: "http", status: "ready", detectedAt: 0 };
  return { kind: "open", port: entry };
}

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

interface HarnessProps {
  phase?: PreviewPhase;
  workspaceId?: string;
  resolve?: (port: number) => Promise<PortResolution>;
  maxTabs?: number;
  persist?: boolean;
  onCopy?: (text: string) => void;
}

/** The pane wired as App wires it: one `usePortBrowser`, handed to the pane. */
function mount(initial: HarnessProps = {}) {
  const control: { current: PortBrowserControl | null } = { current: null };
  function Harness(props: HarnessProps) {
    const browser = usePortBrowser({
      resolve: props.resolve ?? ((port) => Promise.resolve(listed(port))),
      gateway: { kind: "ready" },
      workspaceId: props.workspaceId ?? "w",
      ...(props.maxTabs !== undefined ? { maxTabs: props.maxTabs } : {}),
      ...(props.persist !== undefined ? { persist: props.persist } : {}),
      buildReady: (props.phase ?? idle).kind === "ready",
    });
    control.current = browser;
    return (
      <PreviewPane
        phase={props.phase ?? idle}
        onRefresh={() => undefined}
        available
        browser={browser}
        {...(props.onCopy !== undefined ? { onCopy: props.onCopy } : {})}
      />
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Harness {...initial} />));
  return {
    control,
    rerender: (props: HarnessProps) => act(() => root!.render(<Harness {...initial} {...props} />)),
  };
}

const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector));
const one = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`nothing matches ${selector}`);
  return found;
};
const tabs = () => all('[data-testid="preview-tab"]');
const selectedTab = () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true")!;

function click(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function key(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** Let the port checks' promises settle. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function typeAddress(text: string): void {
  const input = one('[data-testid="preview-address"]') as HTMLInputElement;
  act(() => {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  key(input, { key: "Enter" });
}

describe("the tab strip", () => {
  it("is an ARIA tab list with one selected tab that controls the panel", () => {
    mount({ phase: ready });
    expect(one('[role="tablist"]').getAttribute("aria-label")).toBe("Preview tabs");
    expect(tabs()).toHaveLength(1);
    const tab = tabs()[0]!;
    expect(tab.getAttribute("role")).toBe("tab");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(tab.getAttribute("tabindex")).toBe("0");
    const panel = one('[role="tabpanel"]');
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
    expect(tab.textContent).toContain("Website preview");
    expect(tab.getAttribute("data-build-id")).toBe("build-1");
  });

  it("opens a blank tab with +, focuses the address bar, and closes tabs with ×", () => {
    mount({ phase: ready });
    click(one('[data-testid="preview-tab-new"]'));
    expect(tabs()).toHaveLength(2);
    expect(selectedTab().getAttribute("data-kind")).toBe("blank");
    expect(selectedTab().textContent).toContain("New tab");
    expect(document.activeElement).toBe(one('[data-testid="preview-address"]'));
    expect(one('[data-testid="preview-placeholder"]').getAttribute("data-kind")).toBe("blank");
    // Only the selected tab is in the Tab order (roving focus).
    expect(tabs().map((tab) => tab.getAttribute("tabindex"))).toEqual(["-1", "0"]);

    click(all('[data-testid="preview-tab-close"]')[1]!);
    expect(tabs()).toHaveLength(1);
    expect(selectedTab().getAttribute("data-kind")).toBe("build");
    // Closing the last tab leaves one blank tab, which has no close button.
    click(one('[data-testid="preview-tab-close"]'));
    expect(tabs()).toHaveLength(1);
    expect(selectedTab().getAttribute("data-kind")).toBe("blank");
    expect(all('[data-testid="preview-tab-close"]')).toHaveLength(0);
  });

  it("disables New tab at the limit and says why", () => {
    mount({ phase: ready, maxTabs: 2 });
    click(one('[data-testid="preview-tab-new"]'));
    const plus = one('[data-testid="preview-tab-new"]') as HTMLButtonElement;
    expect(plus.disabled).toBe(true);
    expect(plus.title).toMatch(/2 tabs is the limit/);
  });

  it("moves between tabs with the arrow keys, Home and End, and closes with Delete", () => {
    mount({ phase: ready });
    click(one('[data-testid="preview-tab-new"]'));
    click(one('[data-testid="preview-tab-new"]'));
    const [a, b, c] = tabs().map((tab) => tab.getAttribute("data-tab-id"));
    key(selectedTab(), { key: "Home" });
    expect(selectedTab().getAttribute("data-tab-id")).toBe(a);
    expect(document.activeElement).toBe(selectedTab());
    key(selectedTab(), { key: "ArrowLeft" });
    expect(selectedTab().getAttribute("data-tab-id")).toBe(c);
    key(selectedTab(), { key: "ArrowRight" });
    expect(selectedTab().getAttribute("data-tab-id")).toBe(a);
    key(selectedTab(), { key: "End" });
    key(selectedTab(), { key: "Delete" });
    expect(tabs().map((tab) => tab.getAttribute("data-tab-id"))).toEqual([a, b]);
  });
});

describe("the keyboard, inside the pane only", () => {
  it("opens, switches and closes tabs with Ctrl+T, Ctrl+Tab and Ctrl+W", () => {
    mount({ phase: ready });
    const address = one('[data-testid="preview-address"]');
    const opened = key(address, { key: "t", ctrlKey: true });
    expect(opened.defaultPrevented).toBe(true);
    expect(tabs()).toHaveLength(2);
    key(one('[data-testid="preview-address"]'), { key: "Tab", ctrlKey: true });
    expect(selectedTab().getAttribute("data-kind")).toBe("build");
    key(one('[data-testid="preview-address"]'), { key: "Tab", ctrlKey: true, shiftKey: true });
    expect(selectedTab().getAttribute("data-kind")).toBe("blank");
    key(one('[data-testid="preview-address"]'), { key: "w", metaKey: true });
    expect(tabs()).toHaveLength(1);
  });

  it("leaves the chords alone outside the pane", () => {
    mount({ phase: ready });
    const outside = document.createElement("button");
    document.body.append(outside);
    const event = key(outside, { key: "t", ctrlKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(tabs()).toHaveLength(1);
    outside.remove();
  });
});

describe("page zoom", () => {
  it("combines the fit factor and the page zoom in one CSS zoom, keeping the box on screen", () => {
    expect(frameStyleFor(null, 1, 1)).toBeUndefined();
    expect(frameStyleFor(null, 1, 1.25)).toEqual({ zoom: 1.25 });
    expect(frameStyleFor({ width: "390px", height: "844px", maxWidth: "100%" }, 0.5, 2)).toEqual({
      width: "195px",
      height: "422px",
      maxWidth: "100%",
    });
    expect(frameStyleFor({ width: "834px" }, 0.47, 1)).toEqual({ width: "834px", zoom: 0.47 });
  });

  it("zooms the active tab with the buttons and Ctrl +/−/0, per tab", () => {
    mount({ phase: ready });
    // jsdom drops the CSS `zoom` property, so the layer's own attribute carries the factor here;
    // `frameStyleFor` above is what turns it into the frame's style.
    const level = () => one('[data-testid="preview-frame-layer"][data-active="true"]').getAttribute("data-page-zoom");
    const label = () => one('[data-testid="preview-zoom-reset"]').textContent;
    expect(level()).toBe("1");
    click(one('[data-testid="preview-zoom-in"]'));
    expect(level()).toBe("1.1");
    expect(label()).toBe("110%");
    key(one('[data-testid="preview-address"]'), { key: "=", ctrlKey: true });
    expect(level()).toBe("1.25");
    key(one('[data-testid="preview-address"]'), { key: "-", ctrlKey: true });
    key(one('[data-testid="preview-address"]'), { key: "-", ctrlKey: true });
    key(one('[data-testid="preview-address"]'), { key: "-", ctrlKey: true });
    expect(level()).toBe("0.9");
    key(one('[data-testid="preview-address"]'), { key: "0", ctrlKey: true });
    expect(level()).toBe("1");

    click(one('[data-testid="preview-zoom-in"]'));
    click(one('[data-testid="preview-tab-new"]'));
    typeAddress("/");
    // The second tab shows the same build at its own zoom; the first keeps its own.
    expect(label()).toBe("100%");
    click(tabs()[0]!);
    expect(label()).toBe("110%");
  });
});

describe("Copy URL", () => {
  it("copies the build's full URL, and a port's localhost address", async () => {
    const copied: string[] = [];
    mount({ phase: ready, onCopy: (text) => copied.push(text) });
    click(one('[data-testid="preview-copy-url"]'));
    expect(copied[0]).toBe(`${window.location.origin}${PREVIEW_PREFIX}/build-1/`);

    click(one('[data-testid="preview-tab-new"]'));
    typeAddress("localhost:3000/app?x=1");
    await settle();
    click(one('[data-testid="preview-copy-url"]'));
    expect(copied[1]).toBe("http://localhost:3000/app?x=1");
  });

  it("has nothing to copy in a blank tab", () => {
    mount({ phase: ready });
    click(one('[data-testid="preview-tab-new"]'));
    expect(all('[data-testid="preview-copy-url"]')).toHaveLength(0);
  });
});

describe("Stop and the loading state", () => {
  it("stops a port check that has not answered, and says so in the tab", () => {
    mount({ resolve: () => new Promise<PortResolution>(() => undefined) });
    typeAddress("localhost:3000");
    expect(selectedTab().getAttribute("data-loading")).toBe("true");
    expect(one('[data-testid="preview-loading-bar"]').getAttribute("data-loading")).toBe("true");
    click(one('[data-testid="preview-stop"]'));
    expect(all('[data-testid="preview-stop"]')).toHaveLength(0);
    expect(selectedTab().getAttribute("data-loading")).toBe("false");
    expect(one('[data-testid="preview-error-title"]').textContent).toBe("Stopped loading localhost:3000");
  });

  it("stops a loading document with the frame's own window.stop()", async () => {
    mount();
    typeAddress("localhost:3000");
    await settle();
    expect(selectedTab().getAttribute("data-loading")).toBe("true");
    const frame = one('[data-testid="preview-frame-layer"][data-active="true"] iframe') as HTMLIFrameElement;
    const stop = vi.fn();
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: { stop, location: { href: "about:blank" } } });
    click(one('[data-testid="preview-stop"]'));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(selectedTab().getAttribute("data-loading")).toBe("false");
  });

  it("ends loading on the frame's load event", async () => {
    mount();
    typeAddress("localhost:3000");
    await settle();
    const frame = one('[data-testid="preview-frame-layer"][data-active="true"] iframe');
    act(() => {
      frame.dispatchEvent(new Event("load"));
    });
    expect(selectedTab().getAttribute("data-loading")).toBe("false");
  });
});

describe("frames of hidden tabs", () => {
  it("stay mounted and hidden, and closing a tab unmounts only its frame", async () => {
    const { control } = mount();
    act(() => {
      void control.current!.open(3000);
    });
    await settle();
    act(() => {
      void control.current!.open(4000);
    });
    await settle();
    expect(tabs()).toHaveLength(2);
    const layers = all('[data-testid="preview-frame-layer"]');
    expect(layers).toHaveLength(2);
    const first = layers[0]!.querySelector("iframe")!;
    expect(first.getAttribute("src")).toBe("/__preview__/port-3000/");
    expect(layers[0]!.getAttribute("data-active")).toBe("false");
    expect(layers[0]!.className).toContain("invisible");
    expect(layers[0]!.getAttribute("aria-hidden")).toBe("true");
    expect(first.getAttribute("tabindex")).toBe("-1");

    // Switching back shows the same element: the document was never reloaded.
    click(tabs()[0]!);
    const again = one('[data-testid="preview-frame-layer"][data-active="true"] iframe');
    expect(again).toBe(first);
    expect(again.hasAttribute("tabindex")).toBe(false);

    click(all('[data-testid="preview-tab-close"]')[1]!);
    expect(all('[data-testid="preview-frame-layer"]')).toHaveLength(1);
    expect(first.isConnected).toBe(true);
  });
});

describe("Open in Browser", () => {
  it("uses the empty build tab, then a new tab, then the port's existing tab", async () => {
    const { control } = mount();
    act(() => {
      void control.current!.open(3000);
    });
    await settle();
    expect(tabs()).toHaveLength(1);
    expect(selectedTab().getAttribute("data-kind")).toBe("port");

    act(() => {
      void control.current!.open(4000);
    });
    await settle();
    expect(tabs()).toHaveLength(2);
    expect(selectedTab().textContent).toContain("localhost:4000");

    act(() => {
      void control.current!.open(3000, "/again");
    });
    await settle();
    expect(tabs()).toHaveLength(2);
    expect(selectedTab().textContent).toContain("localhost:3000");
    expect((one('[data-testid="preview-address"]') as HTMLInputElement).value).toBe("localhost:3000/again");
  });

  it("keeps a published build's tab and opens the port beside it", async () => {
    const { control } = mount({ phase: ready });
    act(() => {
      void control.current!.open(3000);
    });
    await settle();
    expect(tabs().map((tab) => tab.getAttribute("data-kind"))).toEqual(["build", "port"]);
  });
});

describe("the phone's tab switcher", () => {
  it("counts the tabs and lists them, with New tab and close", () => {
    mount({ phase: ready });
    click(one('[data-testid="preview-tab-new"]'));
    const switcher = one('[data-testid="preview-tab-switcher"]');
    expect(switcher.textContent).toBe("2");
    expect(switcher.getAttribute("aria-label")).toBe("2 tabs, show the list");
    click(switcher);
    const items = all('[data-testid="preview-tab-switcher-item"]');
    expect(items).toHaveLength(2);
    click(items[0]!);
    expect(selectedTab().getAttribute("data-kind")).toBe("build");
    click(one('[data-testid="preview-tab-switcher"]'));
    click(one('[data-testid="preview-tab-switcher-new"]'));
    expect(tabs()).toHaveLength(3);
    click(one('[data-testid="preview-tab-switcher"]'));
    click(all('[data-testid="preview-tab-switcher-close"]')[2]!);
    expect(tabs()).toHaveLength(2);
  });
});

describe("workspaces", () => {
  it("switches session with the workspace and re-checks a port tab on return", async () => {
    const resolve = vi.fn((port: number) => Promise.resolve(listed(port)));
    const { rerender } = mount({ workspaceId: "w1", resolve });
    typeAddress("localhost:3000");
    await settle();
    click(one('[data-testid="preview-tab-new"]'));
    expect(tabs()).toHaveLength(2);
    expect(resolve).toHaveBeenCalledTimes(1);

    rerender({ workspaceId: "w2", resolve });
    await settle();
    expect(tabs()).toHaveLength(1);
    expect(all('[data-testid="preview-frame-layer"]')).toHaveLength(0);
    expect(one('[data-testid="preview-pane"]').getAttribute("data-workspace")).toBe("w2");

    rerender({ workspaceId: "w1", resolve });
    await settle();
    expect(tabs()).toHaveLength(2);
    click(tabs()[0]!);
    await settle();
    // The port is checked again in the workspace it belongs to before the frame comes back.
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(one('[data-testid="preview-frame-layer"][data-active="true"] iframe').getAttribute("src")).toBe(
      "/__preview__/port-3000/",
    );
  });

  it("persists each workspace's addresses separately and restores them", async () => {
    const first = mount({ workspaceId: "w1", persist: true });
    typeAddress("localhost:3000/app");
    await settle();
    const stored = localStorage.getItem(browserTabsStorageKey("w1"));
    expect(stored).toContain('"port":3000');
    expect(localStorage.getItem(browserTabsStorageKey("w2"))).toBeNull();
    act(() => root?.unmount());
    root = null;
    host?.remove();
    void first;

    mount({ workspaceId: "w1", persist: true });
    await settle();
    expect(selectedTab().getAttribute("data-kind")).toBe("port");
    expect((one('[data-testid="preview-address"]') as HTMLInputElement).value).toBe("localhost:3000/app");
  });
});
