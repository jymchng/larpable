// @vitest-environment jsdom
/**
 * The overlays' behaviour, driven through the real components in a real React tree.
 *
 * `tests/mobile-layout.test.tsx` proves the markup; this file proves the part markup
 * cannot: that a sheet actually *behaves* — focus moves in on open and back on close,
 * Escape closes, a press on the backdrop closes, a press inside does not — because an
 * overlay whose focus or dismissal is wrong is an overlay that traps someone.
 *
 * jsdom has no layout engine, so nothing here measures rectangles; the hit-target and
 * overflow claims belong to `scripts/mobile-acceptance.ts` in a real Chromium.
 */

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sheet } from "../src/ui/components/sheet";
import { INITIAL_ENVIRONMENT } from "../src/env/status";
import type { WorkspaceTarget } from "../src/ui/app-sidebar";
import { Dashboard } from "../src/ui/dashboard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(node);
  });
}

function unmount(): void {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  container = null;
  root = null;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  unmount();
});

function press(key: string): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function pointerDownAt(target: Element): void {
  act(() => {
    // jsdom predates PointerEvent; a MouseEvent with the pointerdown type exercises the
    // same listener the browser fires (the handler reads only `target`, never pointer
    // coordinates).
    target.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, composed: true }),
    );
  });
}

function sheetSurface(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-testid=sheet]");
}

describe("the bottom sheet", () => {
  it("renders into the document body, outside any clipping shell", () => {
    mount(
      <div style={{ overflowX: "clip" }}>
        <Sheet title="Test sheet" open onClose={() => undefined}>
          <p>content</p>
        </Sheet>
      </div>,
    );

    // The sheet is a sibling of the clipping wrapper, not a child of it — the shell's
    // `overflow-x-clip` must never clip a modal.
    const surface = sheetSurface();
    expect(surface).not.toBeNull();
    expect(container?.contains(surface)).toBe(false);
    expect(document.body.contains(surface)).toBe(true);
    expect(surface?.getAttribute("role")).toBe("dialog");
    expect(surface?.getAttribute("aria-modal")).toBe("true");
    expect(surface?.getAttribute("aria-labelledby")).toContain("sheet-heading-");
  });

  it("renders nothing at all while closed, so there is nothing to tab into", () => {
    mount(
      <Sheet title="Closed sheet" open={false} onClose={() => undefined}>
        <p>content</p>
      </Sheet>,
    );
    expect(sheetSurface()).toBeNull();
    expect(document.querySelector("[data-testid=sheet-backdrop]")).toBeNull();
  });

  it("focuses the surface on open and returns focus to the trigger on close", () => {
    const anchor = document.createElement("div");
    anchor.innerHTML = '<button type="button">Trigger</button>';
    document.body.appendChild(anchor);
    const trigger = anchor.querySelector("button");
    trigger?.focus();
    expect(document.activeElement).toBe(trigger);

    mount(
      <Sheet title="Focused sheet" open onClose={() => undefined} anchorRef={{ current: anchor }}>
        <p>content</p>
      </Sheet>,
    );
    expect(document.activeElement).toBe(sheetSurface());

    // Closing unmounts the sheet; the cleanup runs first and puts focus back.
    unmount();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on Escape and on a press on the backdrop, and not on a press inside", () => {
    let closes = 0;
    mount(
      <Sheet title="Dismissable sheet" open onClose={() => { closes += 1; }}>
        <button type="button" data-testid="inside">Inside</button>
      </Sheet>,
    );

    press("Escape");
    expect(closes).toBe(1);

    pointerDownAt(document.querySelector("[data-testid=sheet-backdrop]")!);
    expect(closes).toBe(2);

    // A scroll or a press that begins inside the surface is the user's, not a dismissal.
    pointerDownAt(document.querySelector("[data-testid=inside]")!);
    expect(closes).toBe(2);
  });

  it("is a bottom sheet for the default side and a drawer for side=start", () => {
    mount(
      <Sheet title="Drawer" open side="start" onClose={() => undefined}>
        <p>content</p>
      </Sheet>,
    );
    expect(sheetSurface()?.getAttribute("data-side")).toBe("start");
  });

  it("cannot be scrolled sideways by the tooltips inside it", () => {
    // `overflow-y: auto` computes `overflow-x` to `auto` too, so this box was a horizontal
    // scroll container as well. Nothing the user reads is wider than it, but the sidebar's
    // tooltips are `position: absolute` bubbles inside it and an absolutely-positioned
    // descendant still counts toward an ancestor's scrollable overflow: the "Help and
    // documentation" bubble reached 148 px past the right edge on a 390 px phone, and a
    // sideways gesture dragged the whole Menu panel. Measured in Chromium before the fix:
    // a horizontal wheel moved scrollLeft from 0 to 148; after it, it stays 0.
    mount(
      <Sheet title="Menu" open side="start" onClose={() => undefined}>
        <p>content</p>
      </Sheet>,
    );
    const body = sheetSurface()?.querySelector("div.min-h-0");
    expect(body).not.toBeNull();
    expect(body!.className).toContain("overflow-y-auto");
    expect(body!.className).toContain("overflow-x-hidden");
  });
});

describe("the sidebar's Workspace segment driving the workspace", () => {
  function Harness({ reports }: { reports: string[] }) {
    const [request, setRequest] = useState<{ target: WorkspaceTarget; seq: number } | null>(null);
    return (
      <>
        {(["preview", "changes", "build", "terminal", "files"] as const).map((target) => (
          <button
            key={target}
            type="button"
            data-testid={`ask-${target}`}
            onClick={() => setRequest((previous) => ({ target, seq: (previous?.seq ?? 0) + 1 }))}
          />
        ))}
        <Dashboard
          version="1.0.0"
          environment={INITIAL_ENVIRONMENT}
          navigationRequest={request}
          onNavigationChange={(nav) => reports.push(`${nav.stage}/${nav.toolsView}`)}
        />
      </>
    );
  }

  const panes = () => document.querySelector<HTMLElement>("[data-testid=main-panes]")!;
  const ask = (target: string) =>
    act(() => document.querySelector<HTMLButtonElement>(`[data-testid=ask-${target}]`)!.click());

  it("moves the stage per request and reports where it landed", () => {
    const reports: string[] = [];
    mount(<Harness reports={reports} />);
    expect(reports).toEqual(["agent/menu"]);
    ask("preview");
    expect(panes().dataset["stage"]).toBe("preview");
    // Changes and Build output are the Tools stage's two tools, not stages of their own.
    ask("changes");
    expect(panes().dataset["stage"]).toBe("tools");
    expect(panes().dataset["toolsView"]).toBe("inspector");
    ask("build");
    expect(panes().dataset["toolsView"]).toBe("build");
    ask("terminal");
    expect(panes().dataset["stage"]).toBe("terminal");
    expect(reports).toEqual(["agent/menu", "preview/menu", "tools/inspector", "tools/build", "terminal/build"]);
  });

  it("acts on the same place asked twice (a new request, not a new target)", () => {
    mount(<Harness reports={[]} />);
    ask("files");
    expect(panes().dataset["stage"]).toBe("files");
    // The user moves on from the bottom bar; asking for Files again still lands there.
    act(() => document.querySelector<HTMLButtonElement>("[data-testid=nav-tab-preview]")!.click());
    expect(panes().dataset["stage"]).toBe("preview");
    ask("files");
    expect(panes().dataset["stage"]).toBe("files");
  });
});
