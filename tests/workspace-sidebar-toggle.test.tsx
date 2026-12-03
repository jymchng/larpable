// @vitest-environment jsdom
/**
 * The workspace header's sidebar toggles, and the one sidebar they open.
 *
 * The header used to end in a command-palette button and a settings cog, and the workspace had
 * its own drawer. All of that now lives in the one `AppSidebar`: below `lg` the workspace's
 * floating toggle opens the shell's sidebar sheet (the same sheet the shell header's toggle
 * opens on every other surface); from `lg` up the other toggle collapses the desktop column.
 * jsdom has no media queries, so the breakpoint split is pinned through its classes; the
 * presses are real.
 */

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { AppShell } from "../src/ui/app-shell";
import { AppSidebar, type WorkspaceNavState, type WorkspaceTarget } from "../src/ui/app-sidebar";
import { Dashboard } from "../src/ui/dashboard";
import type { SurfaceKind } from "../src/ui/surface";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = "";
});

const noop = () => undefined;
const byTestId = <T extends Element = HTMLButtonElement>(id: string): T | null =>
  document.querySelector<T>(`[data-testid="${id}"]`);

/**
 * App's wiring in miniature: the shell, the one sidebar (rail and sheet), and the workspace,
 * with the sheet's open state and the workspace's navigation lifted above both.
 */
function Wired({ initial = "workspace" }: { initial?: SurfaceKind }) {
  const [surface, setSurface] = useState<SurfaceKind>(initial);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [request, setRequest] = useState<{ target: WorkspaceTarget; seq: number } | null>(null);
  const [nav, setNav] = useState<WorkspaceNavState>({ stage: "agent", toolsView: "menu" });
  return (
    <AppShell
      surface={surface}
      onNavigate={setSurface}
      sidebarSheetOpen={sheetOpen}
      onSidebarSheetOpenChange={setSheetOpen}
      sidebar={(presentation, close) => (
        <AppSidebar
          presentation={presentation}
          onDismiss={close}
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((value) => !value)}
          surface={surface}
          onNavigate={(target) => setSurface(target === "templates" ? "landing" : target)}
          onNewProject={() => setSurface("landing")}
          onOpenSettings={() => setSurface("settings")}
          onWorkspaceTarget={(target) => {
            setSurface("workspace");
            setRequest((previous) => ({ target, seq: (previous?.seq ?? 0) + 1 }));
          }}
          workspaceNav={nav}
          theme="dark"
          onToggleTheme={noop}
          version="1.0.0"
        />
      )}
      landing={<div>landing-body</div>}
      projects={<div>projects-body</div>}
      settings={<div>settings-body</div>}
      workspace={
        <Dashboard
          version="1.0.0"
          environment={INITIAL_ENVIRONMENT}
          sidebarCollapsed={collapsed}
          onToggleSidebar={() => setCollapsed((value) => !value)}
          onOpenSidebar={() => setSheetOpen(true)}
          sidebarOpen={sheetOpen}
          navigationRequest={request}
          onNavigationChange={setNav}
        />
      }
    />
  );
}

describe("the workspace header", () => {
  it("ends with the inspector toggle only: no palette, no settings cog", () => {
    const html = renderToStaticMarkup(
      <Dashboard
        version="1.0.0"
        environment={INITIAL_ENVIRONMENT}
        onOpenSidebar={noop}
        inspectorButton={<button type="button" data-testid="inspector-toggle" />}
      />,
    );
    expect(html).not.toContain('data-testid="palette-toggle"');
    expect(html).not.toContain('data-testid="settings-toggle"');
    expect(html).toContain('data-testid="inspector-toggle"');
  });

  it("splits the toggle by breakpoint: the sheet below lg, the column's collapse from lg up", () => {
    let opened = 0;
    function Harness() {
      const [collapsed, setCollapsed] = useState(false);
      return (
        <Dashboard
          version="1.0.0"
          environment={INITIAL_ENVIRONMENT}
          sidebarCollapsed={collapsed}
          onToggleSidebar={() => setCollapsed((value) => !value)}
          onOpenSidebar={() => {
            opened += 1;
          }}
        />
      );
    }
    mount(<Harness />);
    const sheetToggle = byTestId("workspace-menu-toggle")!;
    const desktopToggle = byTestId("workspace-sidebar-toggle")!;
    expect(sheetToggle.getAttribute("aria-label")).toBe("Toggle sidebar");
    expect(sheetToggle.title).toMatch(/^Show the sidebar/);
    expect(sheetToggle.querySelector("svg")?.getAttribute("class")).toContain("lucide-panel-left");
    // The breakpoint split, by CSS: one control per layout, never both on screen.
    expect(sheetToggle.parentElement?.className).toContain("lg:hidden");
    expect(desktopToggle.parentElement?.className).toContain("hidden");
    expect(desktopToggle.parentElement?.className).toContain("lg:flex");

    expect(desktopToggle.getAttribute("aria-label")).toBe("Toggle sidebar");
    expect(desktopToggle.getAttribute("aria-controls")).toBe("app-sidebar");
    expect(desktopToggle.getAttribute("aria-expanded")).toBe("true");
    expect(desktopToggle.title).toBe("Hide the sidebar (Ctrl+B)");
    act(() => desktopToggle.click());
    expect(desktopToggle.getAttribute("aria-expanded")).toBe("false");
    expect(desktopToggle.title).toBe("Show the sidebar (Ctrl+B)");
    // Collapsing the column is not opening the sheet.
    expect(opened).toBe(0);

    act(() => sheetToggle.click());
    expect(opened).toBe(1);
  });

  it("renders neither toggle without a sidebar to open", () => {
    const html = renderToStaticMarkup(<Dashboard version="1.0.0" environment={INITIAL_ENVIRONMENT} />);
    expect(html).not.toContain('data-testid="workspace-menu-toggle"');
    expect(html).not.toContain('data-testid="workspace-sidebar-toggle"');
  });
});

describe("one sidebar, every surface", () => {
  it("opens the same sidebar sheet from the workspace's toggle as from the shell header's", () => {
    mount(<Wired />);
    const workspaceToggle = byTestId("workspace-menu-toggle")!;
    expect(workspaceToggle.getAttribute("aria-expanded")).toBe("false");
    act(() => workspaceToggle.focus());
    act(() => workspaceToggle.click());
    expect(workspaceToggle.getAttribute("aria-expanded")).toBe("true");
    expect(byTestId("shell-sidebar-toggle")!.getAttribute("aria-expanded")).toBe("true");
    const sheets = document.querySelectorAll('[data-testid="sheet"]');
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.querySelector('[data-testid="app-sidebar-sheet"]')).not.toBeNull();
    // One component, one set of segments: the sheet is the desktop column's twin.
    const segments = (root: Element) =>
      Array.from(root.querySelectorAll<HTMLElement>("[data-testid^=sidebar-segment-]"), (node) => node.dataset["testid"]);
    expect(segments(sheets[0]!)).toEqual(segments(byTestId<HTMLElement>("app-sidebar")!));

    // The Workspace segment drives the workspace: it lands on the stage and closes the sheet,
    // and focus returns to the toggle that opened it.
    act(() => sheets[0]!.querySelector<HTMLButtonElement>('[data-testid="sidebar-workspace-preview"]')!.click());
    expect(byTestId("sheet")).toBeNull();
    expect(byTestId<HTMLElement>("main-panes")?.dataset["stage"]).toBe("preview");
    expect(document.activeElement).toBe(workspaceToggle);

    // Reopened, the sheet marks where the user is.
    act(() => workspaceToggle.click());
    expect(
      document.querySelector('[data-testid="app-sidebar-sheet"] [data-testid="sidebar-workspace-preview"]')?.getAttribute("aria-current"),
    ).toBe("location");
  });

  it("is the same sidebar on the landing page: the header's toggle opens it, and it reaches the workspace", () => {
    mount(<Wired initial="landing" />);
    const shellToggle = byTestId("shell-sidebar-toggle")!;
    act(() => shellToggle.click());
    const sheet = byTestId<HTMLElement>("app-sidebar-sheet")!;
    expect(sheet).not.toBeNull();
    expect(sheet.querySelector('[data-testid="sidebar-nav-landing"]')?.getAttribute("aria-current")).toBe("page");
    act(() => sheet.querySelector<HTMLButtonElement>('[data-testid="sidebar-workspace-files"]')!.click());
    expect(byTestId<HTMLElement>("app-frame")?.dataset["surface"]).toBe("workspace");
    expect(byTestId<HTMLElement>("main-panes")?.dataset["stage"]).toBe("files");
    expect(byTestId("sheet")).toBeNull();
  });

  it("opens Settings from the sheet and returns focus to the workspace's toggle on close", () => {
    mount(<Wired />);
    const toggle = byTestId("workspace-menu-toggle")!;
    act(() => toggle.focus());
    act(() => toggle.click());
    act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-testid="app-sidebar-sheet"] [data-testid="sidebar-nav-settings"]')!
        .click(),
    );

    const sheets = document.querySelectorAll('[data-testid="sheet"]');
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.textContent).toContain("settings-body");
    expect(sheets[0]?.querySelector("h2, [id^=sheet-heading]")?.textContent).toBe("Settings");

    act(() => byTestId("sheet-close")!.click());
    expect(byTestId("sheet")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
});
