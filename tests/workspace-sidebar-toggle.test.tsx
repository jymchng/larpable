// @vitest-environment jsdom
/**
 * The workspace header's sidebar toggle and the controls that moved off the header.
 *
 * The header used to end in a command-palette button and a settings cog, and the shell
 * header carried Login and Settings. All of them now live in the sidebar: the workspace
 * drawer below `lg` (which the folder-turned-sidebar-toggle opens), `AppSidebar` from `lg`
 * up (which the same header slot collapses). jsdom has no media queries, so the breakpoint
 * split is pinned through its classes; the presses are real.
 */

import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { AppShell } from "../src/ui/app-shell";
import { Dashboard } from "../src/ui/dashboard";
import type { SurfaceKind } from "../src/ui/surface";
import { WorkspaceDrawer } from "../src/ui/workspace-drawer";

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

describe("the workspace header", () => {
  it("ends with the inspector toggle only: no palette, no settings cog", () => {
    const html = renderToStaticMarkup(
      <Dashboard
        version="1.0.0"
        environment={INITIAL_ENVIRONMENT}
        onOpenPalette={noop}
        onOpenSettings={noop}
        inspectorButton={<button type="button" data-testid="inspector-toggle" />}
      />,
    );
    expect(html).not.toContain('data-testid="palette-toggle"');
    expect(html).not.toContain('data-testid="settings-toggle"');
    expect(html).toContain('data-testid="inspector-toggle"');
  });

  it("turns the folder into a sidebar toggle that opens the drawer", () => {
    mount(<Dashboard version="1.0.0" environment={INITIAL_ENVIRONMENT} />);
    const toggle = byTestId("workspace-menu-toggle")!;
    expect(toggle.getAttribute("aria-label")).toBe("Toggle sidebar");
    expect(toggle.title).toMatch(/^Show the sidebar/);
    expect(toggle.querySelector("svg")?.getAttribute("class")).toContain("lucide-panel-left");
    expect(toggle.querySelector(".lucide-folder")).toBeNull();
    // Without an AppSidebar to collapse it is the drawer's trigger at every size.
    expect(toggle.parentElement?.className).not.toContain("lg:hidden");
    expect(byTestId("workspace-sidebar-toggle")).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(byTestId<HTMLElement>("sheet")?.getAttribute("data-side")).toBe("start");
  });

  it("opens the drawer below lg and collapses the AppSidebar from lg up", () => {
    function Harness() {
      const [collapsed, setCollapsed] = useState(false);
      return (
        <Dashboard
          version="1.0.0"
          environment={INITIAL_ENVIRONMENT}
          sidebarCollapsed={collapsed}
          onToggleSidebar={() => setCollapsed((value) => !value)}
        />
      );
    }
    mount(<Harness />);
    const drawerToggle = byTestId("workspace-menu-toggle")!;
    const desktopToggle = byTestId("workspace-sidebar-toggle")!;
    // The breakpoint split, by CSS: one control per layout, never both on screen.
    expect(drawerToggle.parentElement?.className).toContain("lg:hidden");
    expect(desktopToggle.parentElement?.className).toContain("hidden");
    expect(desktopToggle.parentElement?.className).toContain("lg:flex");

    expect(desktopToggle.getAttribute("aria-label")).toBe("Toggle sidebar");
    expect(desktopToggle.getAttribute("aria-controls")).toBe("app-sidebar");
    expect(desktopToggle.getAttribute("aria-expanded")).toBe("true");
    expect(desktopToggle.title).toBe("Hide the sidebar (Ctrl+B)");
    act(() => desktopToggle.click());
    expect(desktopToggle.getAttribute("aria-expanded")).toBe("false");
    expect(desktopToggle.title).toBe("Show the sidebar (Ctrl+B)");
    // Collapsing the AppSidebar is not opening the drawer.
    expect(byTestId("sheet")).toBeNull();

    act(() => drawerToggle.click());
    expect(byTestId<HTMLElement>("sheet")?.getAttribute("data-side")).toBe("start");
  });
});

describe("the drawer's app controls", () => {
  function drawer(calls: string[]): React.ReactNode {
    return (
      <WorkspaceDrawer
        open
        onClose={() => calls.push("close")}
        stage="agent"
        toolsView="menu"
        onStage={noop}
        onOpenChanges={noop}
        onOpenBuild={noop}
        onOpenSettings={() => calls.push("settings")}
        onNewProject={noop}
        onOpenProjects={noop}
        onOpenPalette={() => calls.push("palette")}
        activeProjectName={null}
        version="1.0.0"
      />
    );
  }

  it("lists the palette with its chord, Settings, and an inert Login with the reason", () => {
    const calls: string[] = [];
    mount(drawer(calls));
    const palette = byTestId("drawer-open-palette")!;
    expect(palette.textContent).toContain("Command palette");
    expect(palette.querySelector("kbd")?.textContent).toBe("Ctrl+K");
    act(() => palette.click());
    expect(calls).toEqual(["close", "palette"]);

    act(() => byTestId("drawer-open-settings")!.click());
    expect(calls.slice(-2)).toEqual(["close", "settings"]);

    const login = byTestId("drawer-login")!;
    expect(login.textContent).toContain("Login");
    expect(login.disabled).toBe(true);
    expect(login.title).toMatch(/not available/);
    act(() => login.click());
    expect(calls).toHaveLength(4);
  });

  it("renders the same rows whatever the breakpoint: none of them is hidden by a class", () => {
    mount(drawer([]));
    for (const id of ["drawer-open-palette", "drawer-open-settings", "drawer-login"]) {
      let node: Element | null = byTestId(id);
      expect(node).not.toBeNull();
      while (node !== null && node !== document.body) {
        expect(node.getAttribute("class") ?? "").not.toMatch(/(^|\s)(lg:hidden|hidden|max-lg:hidden)(\s|$)/);
        node = node.parentElement;
      }
    }
  });
});

describe("Settings opened from the workspace drawer", () => {
  it("opens the shell's Settings sheet and returns focus to the sidebar toggle on close", () => {
    function Shell() {
      const [surface, setSurface] = useState<SurfaceKind>("workspace");
      return (
        <AppShell
          surface={surface}
          onNavigate={setSurface}
          sidebar={null}
          landing={null}
          projects={null}
          settings={<div>settings-body</div>}
          workspace={
            <Dashboard
              version="1.0.0"
              environment={INITIAL_ENVIRONMENT}
              onOpenSettings={() => setSurface("settings")}
            />
          }
        />
      );
    }
    mount(<Shell />);
    const toggle = byTestId("workspace-menu-toggle")!;
    act(() => toggle.focus());
    act(() => toggle.click());
    act(() => byTestId("drawer-open-settings")!.click());

    const sheets = document.querySelectorAll('[data-testid="sheet"]');
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.textContent).toContain("settings-body");
    expect(sheets[0]?.querySelector("h2, [id^=sheet-heading]")?.textContent).toBe("Settings");

    act(() => byTestId("sheet-close")!.click());
    expect(byTestId("sheet")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });
});
