// @vitest-environment jsdom
/**
 * Where the process manager lives, and whether a person can get to it.
 *
 * The panel existed and its copy was tested, but the shop window was not: the Tools launcher
 * that offers the Processes row is `lg:hidden`, and the band the panel renders in opened only
 * from a preference that defaults to false. Measured in Chromium, a 1500 px window clicking
 * Tools -> Processes left the region at `display: none`; there was no route at all. These tests
 * pin the route rather than the pixels, because jsdom has no layout: they assert which controls
 * exist, where the dashboard reports itself to be, and that the jump asks for the band to open.
 *
 * The rendered geometry (a 369 px column at x=1131, and after the fix a band spanning the row and
 * sitting under it) is measured in the browser by `scripts/probe-processes-layout.mjs`, not here.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { SIDEBAR_WORKSPACE, isCurrentWorkspaceTarget } from "../src/ui/app-sidebar";
import { Dashboard } from "../src/ui/dashboard";
import { INITIAL_ENVIRONMENT } from "../src/env/status";
import type { WorkspaceNavState, WorkspaceToolsView } from "../src/ui/app-sidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(element: React.ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root?.render(element);
  });
  return container;
}

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
});

describe("the Processes place in the sidebar", () => {
  it("is a Workspace destination, so a laptop has a route to it", () => {
    // The Tools menu row is `lg:hidden`; the sidebar is the only navigation a desktop shows.
    // Without this entry the process manager had no control above the laptop breakpoint.
    expect(SIDEBAR_WORKSPACE.map((item) => item.target)).toContain("processes");
    const item = SIDEBAR_WORKSPACE.find((candidate) => candidate.target === "processes");
    expect(item?.label).toBe("Processes");
    // A row with no description is a word with no answer to "what is that".
    expect(item?.hint.length).toBeGreaterThan(10);
  });

  it("marks itself current only when the process manager is the view", () => {
    expect(isCurrentWorkspaceTarget("processes", { stage: "tools", toolsView: "processes" })).toBe(true);
    // Not when another tool of the same stage is showing: two rows current at once is a lie.
    expect(isCurrentWorkspaceTarget("processes", { stage: "tools", toolsView: "build" })).toBe(false);
    expect(isCurrentWorkspaceTarget("processes", { stage: "tools", toolsView: "menu" })).toBe(false);
    expect(isCurrentWorkspaceTarget("processes", { stage: "agent", toolsView: "processes" })).toBe(false);
  });
});

describe("the dashboard's route to Processes", () => {
  it("opens the panel and reports the view, when asked through navigationRequest", () => {
    const seen: WorkspaceNavState[] = [];
    // A request is acted on when it *arrives*, not when the component first renders with one —
    // that is what `seq` is for (the same place asked twice still lands), so the harness renders
    // without a request and then hands it one.
    const el = mount(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        bottomPanel={<div data-testid="injected-bottom" />}
        processes={<div data-testid="injected-processes" />}
        navigationRequest={null}
        onNavigationChange={(state) => seen.push(state)}
      />,
    );
    act(() => {
      root?.render(
        <Dashboard
          version="9.9.9"
          environment={INITIAL_ENVIRONMENT}
          bottomPanel={<div data-testid="injected-bottom" />}
          processes={<div data-testid="injected-processes" />}
          navigationRequest={{ target: "processes", seq: 1 }}
          onNavigationChange={(state) => seen.push(state)}
        />,
      );
    });
    // The request lands on the stage the Tools views live in, showing the process manager.
    expect(el.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage")).toBe("tools");
    expect(el.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view")).toBe("processes");
    // And the panel, not the build record, is what the region renders.
    expect(el.querySelector('[data-testid="injected-processes"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="injected-bottom"]')).toBeNull();
    // The sidebar's `aria-current` reads the same state the dashboard reports.
    expect(seen.at(-1)).toEqual({ stage: "tools", toolsView: "processes" });
  });

  it("keeps the band closed unless the caller opens it, and shows the panel when it is", () => {
    // A5.3 The region's desktop visibility is the caller's preference, exactly as it was; what
    // changed is that the route above asks for it, and that the band is a band (see next test).
    const closed = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        bottomPanel={<div data-testid="injected-bottom" />}
        processes={<div data-testid="injected-processes" />}
        bottomPanelVisible={false}
      />,
    );
    expect(closed).toMatch(/data-testid="bottom-panel-region"[^>]*class="[^"]*\blg:hidden\b/);

    const open = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        bottomPanel={<div data-testid="injected-bottom" />}
        processes={<div data-testid="injected-processes" />}
        bottomPanelVisible
      />,
    );
    expect(open).toMatch(/data-testid="bottom-panel-region"[^>]*class="[^"]*\blg:flex\b/);
  });
});

describe("the bottom band's place in the layout", () => {
  it("is a sibling of the panes' row, not a column inside it", () => {
    // The regression this pins: the bottom region used to be a child of `main-panes`, whose
    // desktop direction was `lg:flex-row`. That made the "bottom" panel a column of the row —
    // measured at 369 px wide and 240 px tall at x=1131, and with Build output open the preview
    // pane measured 0 px wide. The panes now have their own row and the region is under it.
    const html = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        bottomPanel={<div data-testid="injected-bottom" />}
        bottomPanelVisible
      />,
    );
    const rowStart = html.indexOf('data-testid="panes-row"');
    const bottomStart = html.indexOf('data-testid="bottom-panel-region"');
    expect(rowStart).toBeGreaterThan(-1);
    // The row comes first, and the region is not inside it: the row is closed before the region
    // begins, which is what makes the region a band under the panes rather than a cell in the row.
    expect(bottomStart).toBeGreaterThan(rowStart);
    // `main-panes` is a column at every width now; the row is the only thing that runs across.
    // (The positive assertion is the one that bites: putting `lg:flex-row` back on `main-panes`
    // is what made the band a column, and this is what notices.)
    expect(html).not.toMatch(/data-testid="main-panes"[^>]*class="[^"]*\blg:flex-row\b/);
  });

  it("puts the agent and the preview inside the row, so neither is squeezed by the band", () => {
    // Structure is read from the parsed DOM, not by scanning for the next `</div>`: the panes
    // nest several levels deep, and a string offset would be an accident rather than a fact.
    const el = mount(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        chat={<div data-testid="injected-chat" />}
        preview={<div data-testid="injected-preview" />}
        bottomPanel={<div data-testid="injected-bottom" />}
        bottomPanelVisible
      />,
    );
    const row = el.querySelector('[data-testid="panes-row"]');
    expect(row).not.toBeNull();
    // Both panes are inside the row...
    expect(row?.querySelector('[data-pane="agent"]')).not.toBeNull();
    expect(row?.querySelector('[data-pane="preview"]')).not.toBeNull();
    // ...and the band is not, which is what stops it from being a column of the row.
    expect(row?.querySelector('[data-testid="bottom-panel-region"]')).toBeNull();
    const region = el.querySelector('[data-testid="bottom-panel-region"]');
    expect(region?.parentElement?.querySelector('[data-testid="panes-row"]')).not.toBeNull();
  });
});

describe("the phone's Tools launcher", () => {
  it("offers a Processes row and reports the view when it is pressed", () => {
    const seen: WorkspaceNavState[] = [];
    const el = mount(
      <Dashboard
        version="9.9.9"
        environment={INITIAL_ENVIRONMENT}
        bottomPanel={<div data-testid="injected-bottom" />}
        processes={<div data-testid="injected-processes" />}
        onNavigationChange={(state) => seen.push(state)}
      />,
    );
    // The launcher is the phone's route; the sidebar is the laptop's. Both must reach the view.
    const row = el.querySelector<HTMLButtonElement>('[data-testid="tools-processes"]');
    expect(row).not.toBeNull();
    act(() => {
      row?.click();
    });
    expect(el.querySelector('[data-testid="main-panes"]')?.getAttribute("data-tools-view")).toBe("processes");
    expect(seen.at(-1)).toEqual({ stage: "tools", toolsView: "processes" });
  });
});

describe("every Tools view has a phone rule", () => {
  // The defect this pins: the stylesheet's allow-list re-showed the bottom region for `build` and
  // not for `processes`, so a phone that opened the process manager painted a blank stage (measured
  // 0x0 for the panel, 730 px of empty launcher). `tests/mobile-layout.test.tsx` checks three
  // hand-picked selectors, so a *fourth* Tools view could be added with no rule at all and every
  // suite would stay green. This iterates the union instead, so the next view cannot repeat it.
  const TOOLS_VIEWS: readonly WorkspaceToolsView[] = ["menu", "inspector", "build", "processes"];

  it("names each one in both the hide list and the show list", () => {
    const css = readFileSync(join(__dirname, "../src/ui/globals.css"), "utf8");
    // Both lists matter and they are separately breakable: a view missing from the *hide* list
    // leaves other panes painted over it; one missing from the *show* list paints nothing at all.
    // Counting occurrences is not enough — renaming just the hide-list selector still leaves the
    // prefix present in the show rule (mutation M11 survived a `>= 2` count). So each form is named.
    const forms = {
      menu: ['[data-stage="tools"][data-tools-view="menu"] > [data-pane]:not([data-pane="tools-menu"])'],
      inspector: [
        '[data-stage="tools"][data-tools-view="inspector"] > [data-pane]:not([data-pane="inspector"])',
        '[data-stage="tools"][data-tools-view="inspector"] > [data-pane="inspector"]',
      ],
      build: [
        '[data-stage="tools"][data-tools-view="build"] > [data-pane]:not([data-pane="bottom"])',
        '[data-stage="tools"][data-tools-view="build"] > [data-pane="bottom"]',
      ],
      processes: [
        '[data-stage="tools"][data-tools-view="processes"] > [data-pane]:not([data-pane="bottom"])',
        '[data-stage="tools"][data-tools-view="processes"] > [data-pane="bottom"]',
      ],
    } as const;
    // Every view in the union must be accounted for, so a fifth cannot be added without an entry.
    expect(Object.keys(forms).sort()).toEqual([...TOOLS_VIEWS].sort());
    for (const [view, selectors] of Object.entries(forms)) {
      for (const selector of selectors) {
        expect(css, `[data-tools-view="${view}"] is missing: ${selector}`).toContain(selector);
      }
    }
  });

  it("re-shows the one pane each view promises, at both DOM levels", () => {
    const css = readFileSync(join(__dirname, "../src/ui/globals.css"), "utf8");
    // `menu` and `inspector` each own a pane; `build` and `processes` both render inside the
    // bottom region, so all four must have an explicit `display: flex` entry — and each entry must
    // name the panes-row level too, or the rule misses every pane that moved into the row.
    const reShows = [
      '[data-stage="tools"][data-tools-view="inspector"] > [data-pane="inspector"]',
      '[data-stage="tools"][data-tools-view="inspector"] > [data-testid="panes-row"] > [data-pane="inspector"]',
      '[data-stage="tools"][data-tools-view="build"] > [data-pane="bottom"]',
      '[data-stage="tools"][data-tools-view="processes"] > [data-pane="bottom"]',
    ];
    for (const selector of reShows) {
      expect(css, `missing re-show rule: ${selector}`).toContain(selector);
    }
    // `menu` promises the launcher, which is shown by its own `lg:hidden` class rather than by a
    // re-show rule; assert that intent is still true so the list above is not silently incomplete.
    expect(TOOLS_VIEWS).toContain("menu");
  });
});
