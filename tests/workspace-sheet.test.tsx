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

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Sheet } from "../src/ui/components/sheet";
import { WorkspaceDrawer } from "../src/ui/workspace-drawer";
import type { PaneStage } from "../src/ui/stage";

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
});

describe("the workspace drawer", () => {
  const noop = () => undefined;

  function drawer(overrides: Partial<Parameters<typeof WorkspaceDrawer>[0]> = {}): React.ReactNode {
    return (
      <WorkspaceDrawer
        open
        onClose={noop}
        stage="agent"
        toolsView="menu"
        onStage={noop}
        onOpenChanges={noop}
        onOpenBuild={noop}
        onOpenStatus={noop}
        onOpenSettings={noop}
        onNewProject={noop}
        onOpenProjects={noop}
        activeProjectName="my-site"
        version="9.9.9"
        {...overrides}
      />
    );
  }

  it("names the workspace destinations, the project context and the app destinations", () => {
    mount(drawer());

    for (const row of [
      "drawer-stage-agent",
      "drawer-stage-preview",
      "drawer-stage-files",
      "drawer-stage-terminal",
      "drawer-open-changes",
      "drawer-open-build",
      "drawer-new-project",
      "drawer-open-projects",
      "drawer-open-status",
      "drawer-open-settings",
    ]) {
      expect(document.querySelector(`[data-testid=${JSON.stringify(row)}]`)).not.toBeNull();
    }
    expect(document.querySelector("[data-testid=drawer-project]")?.textContent).toContain("my-site");
    expect(document.querySelector('[data-testid="drawer-toggle-theme"]')).toBeNull();
  });

  it("marks the stage the workspace is on", () => {
    mount(drawer({ stage: "files" as PaneStage }));
    const files = document.querySelector('[data-testid=drawer-stage-files]');
    expect(files?.getAttribute("data-selected")).toBe("true");
    const agent = document.querySelector('[data-testid=drawer-stage-agent]');
    expect(agent?.getAttribute("data-selected")).toBe("false");
  });

  it("navigates and closes in one press", () => {
    const stages: PaneStage[] = [];
    let closed = false;
    mount(
      drawer({
        onStage: (stage) => stages.push(stage),
        onClose: () => {
          closed = true;
        },
      }),
    );

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid=drawer-stage-preview]')?.click();
    });
    expect(stages).toEqual(["preview"]);
    expect(closed).toBe(true);
  });

  it("routes Changes through the tools view, not a stage of its own", () => {
    let changesOpened = false;
    mount(drawer({ onOpenChanges: () => { changesOpened = true; } }));

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid=drawer-open-changes]')?.click();
    });
    expect(changesOpened).toBe(true);
  });
});
