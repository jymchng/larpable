// @vitest-environment jsdom
/**
 * The one application sidebar: its segments (no duplicated rows), what navigation does, the
 * sheet presentation and the collapsed rail's tooltips. Static markup for the structure,
 * jsdom for the presses.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { AppSidebar, SIDEBAR_NAV, SIDEBAR_WORKSPACE, isCurrentWorkspaceTarget } from "../src/ui/app-sidebar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  root = null;
  container = null;
});

function mount(node: React.ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

function sidebarProps(overrides: Partial<Parameters<typeof AppSidebar>[0]> = {}) {
  return {
    collapsed: false,
    onToggleCollapsed: () => undefined,
    surface: "landing" as const,
    onNavigate: () => undefined,
    onNewProject: () => undefined,
    onOpenSettings: () => undefined,
    onWorkspaceTarget: () => undefined,
    theme: "dark" as const,
    onToggleTheme: () => undefined,
    version: "9.9.9",
    ...overrides,
  };
}

/** Mount a sidebar and read its DOM: the presses and the structure from one tree. */
function mounted(overrides: Partial<Parameters<typeof AppSidebar>[0]> = {}): HTMLElement {
  mount(<AppSidebar {...sidebarProps(overrides)} />);
  return container!;
}

const ids = (root: ParentNode): string[] =>
  Array.from(root.querySelectorAll<HTMLElement>("[data-testid]"), (node) => node.dataset["testid"] ?? "");

describe("AppSidebar", () => {
  it("names the fixed destinations, the wordmark and the version", () => {
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps()} />);
    for (const item of SIDEBAR_NAV) {
      expect(html).toContain(`data-testid="sidebar-nav-${item.kind}"`);
    }
    expect(html).toContain("Larpable");
    expect(html).toContain("v9.9.9");
    expect(html).toContain('data-testid="sidebar-new-project"');
  });

  it("groups one set of segments in order: Navigate, Workspace, Project, App", () => {
    const root = mounted({ onOpenPalette: () => undefined });
    expect(ids(root).filter((id) => id.startsWith("sidebar-segment-"))).toEqual([
      "sidebar-segment-navigate",
      "sidebar-segment-workspace",
      "sidebar-segment-project",
      "sidebar-segment-app",
    ]);
    expect(SIDEBAR_NAV.map((item) => item.kind)).toEqual(["landing", "projects", "workspace", "templates", "connectors"]);
    expect(SIDEBAR_WORKSPACE.map((item) => item.target)).toEqual([
      "agent",
      "preview",
      "files",
      "terminal",
      "tools",
      "changes",
      "build",
      // The process manager is a place in the workspace, not just a phone launcher row: the
      // Tools menu that offered it is `lg:hidden`, so without this a laptop had no route.
      "processes",
    ]);
    const workspace = root.querySelector('[data-testid="sidebar-segment-workspace"]')!;
    for (const item of SIDEBAR_WORKSPACE) {
      expect(workspace.querySelector(`[data-testid="sidebar-workspace-${item.target}"]`)).not.toBeNull();
    }
    const app = root.querySelector('[data-testid="sidebar-segment-app"]')!;
    for (const id of ["sidebar-open-palette", "sidebar-nav-settings", "sidebar-login"]) {
      expect(app.querySelector(`[data-testid="${id}"]`)).not.toBeNull();
    }
  });

  it("lists every row once, in the rail and in the sheet: no duplicated ids or labels", () => {
    for (const presentation of ["rail", "sheet"] as const) {
      const root = mounted({ presentation, onOpenPalette: () => undefined });
      const all = ids(root);
      expect(new Set(all).size).toBe(all.length);
      const labels = Array.from(root.querySelectorAll("button"), (button) =>
        (button.getAttribute("aria-label") ?? button.querySelector("span")?.textContent ?? "").trim(),
      );
      expect(labels.length).toBeGreaterThan(15);
      expect(new Set(labels).size).toBe(labels.length);
      act(() => root.remove());
    }
  });

  it("has no recent-projects segment, and New project is a + icon button on the Projects row", () => {
    const root = mounted();
    expect(root.textContent).not.toContain("Recent projects");
    expect(root.querySelector('[data-testid="sidebar-recent"]')).toBeNull();
    expect(root.querySelector('[data-testid="sidebar-all-projects"]')).toBeNull();
    const plus = root.querySelector<HTMLButtonElement>('[data-testid="sidebar-new-project"]')!;
    expect(plus.getAttribute("aria-label")).toBe("New project");
    // An icon, not a worded full-width button; the tooltip carries the words for the eye.
    expect(plus.textContent).toBe("");
    expect(plus.querySelector("svg")?.getAttribute("class")).toContain("lucide-plus");
    expect(plus.parentElement?.querySelector('[data-testid="sidebar-new-project-tip"]')?.textContent).toBe("New project");
    expect(plus.closest("li")?.querySelector('[data-testid="sidebar-nav-projects"]')).not.toBeNull();
  });

  it("lists Connectors after Workspace, usable before the machine is ready", () => {
    const kinds = SIDEBAR_NAV.map((item) => item.kind);
    expect(kinds.indexOf("connectors")).toBeGreaterThan(kinds.indexOf("workspace"));
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ projectsUnavailable: true, surface: "connectors" })} />);
    expect(html).toMatch(/data-testid="sidebar-nav-connectors"[^>]*aria-current="page"/);
    expect(html).not.toMatch(/data-testid="sidebar-nav-connectors"[^>]*disabled=""/);
    expect(html).toMatch(/data-testid="sidebar-nav-projects"[^>]*disabled=""/);
  });

  it("marks the current surface with aria-current", () => {
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ surface: "workspace" })} />);
    expect(html).toMatch(/data-testid="sidebar-nav-workspace"[^>]*aria-current="page"/);
    expect(html).not.toMatch(/data-testid="sidebar-nav-landing"[^>]*aria-current/);
    const settings = renderToStaticMarkup(<AppSidebar {...sidebarProps({ surface: "settings" })} />);
    expect(settings).toMatch(/data-testid="sidebar-nav-settings"[^>]*aria-current="page"/);
  });

  it("marks the workspace's current place only in the sheet, inside the workspace", () => {
    const nav = { stage: "tools" as const, toolsView: "build" as const };
    const sheet = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ surface: "workspace", presentation: "sheet", workspaceNav: nav })} />,
    );
    expect(sheet).toMatch(/data-testid="sidebar-workspace-build"[^>]*aria-current="location"/);
    expect(sheet.match(/aria-current="location"/g) ?? []).toHaveLength(1);
    // The desktop shows every pane at once, and another surface has no current stage.
    const rail = renderToStaticMarkup(<AppSidebar {...sidebarProps({ surface: "workspace", workspaceNav: nav })} />);
    expect(rail).not.toContain('aria-current="location"');
    const landing = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ surface: "landing", presentation: "sheet", workspaceNav: nav })} />,
    );
    expect(landing).not.toContain('aria-current="location"');
    expect(isCurrentWorkspaceTarget("tools", { stage: "tools", toolsView: "menu" })).toBe(true);
    expect(isCurrentWorkspaceTarget("changes", { stage: "tools", toolsView: "inspector" })).toBe(true);
    expect(isCurrentWorkspaceTarget("tools", { stage: "tools", toolsView: "inspector" })).toBe(false);
  });

  it("keeps the workspace's places reachable inside the workspace while the machine boots", () => {
    const elsewhere = renderToStaticMarkup(<AppSidebar {...sidebarProps({ projectsUnavailable: true })} />);
    expect(elsewhere).toMatch(/data-testid="sidebar-workspace-agent"[^>]*disabled=""/);
    const inside = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ projectsUnavailable: true, surface: "workspace" })} />,
    );
    expect(inside).not.toMatch(/data-testid="sidebar-workspace-agent"[^>]*disabled=""/);
  });

  it("names the current project, or says there is none", () => {
    expect(renderToStaticMarkup(<AppSidebar {...sidebarProps()} />)).toContain("No project open");
    expect(renderToStaticMarkup(<AppSidebar {...sidebarProps({ activeProjectName: "my-site" })} />)).toContain("my-site");
  });

  it("navigates, creates, jumps into the workspace, opens Settings, toggles the theme and collapses", () => {
    const events: string[] = [];
    const root = mounted({
      onNavigate: (target) => events.push(`nav:${target}`),
      onNewProject: () => events.push("new"),
      onWorkspaceTarget: (target) => events.push(`workspace:${target}`),
      onOpenSettings: () => events.push("settings"),
      onToggleCollapsed: () => events.push("collapse"),
      onToggleTheme: () => events.push("theme"),
    });
    for (const id of [
      "sidebar-nav-workspace",
      "sidebar-nav-templates",
      "sidebar-new-project",
      "sidebar-workspace-preview",
      "sidebar-workspace-build",
      "sidebar-nav-settings",
      "sidebar-theme-toggle",
      "sidebar-collapse-toggle",
    ]) {
      act(() => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
    }
    expect(events).toEqual([
      "nav:workspace",
      "nav:templates",
      "new",
      "workspace:preview",
      "workspace:build",
      "settings",
      "theme",
      "collapse",
    ]);
  });

  it("dismisses (the sheet) before every row acts", () => {
    const events: string[] = [];
    const root = mounted({
      presentation: "sheet",
      onDismiss: () => events.push("close"),
      onNavigate: (target) => events.push(`nav:${target}`),
      onNewProject: () => events.push("new"),
      onWorkspaceTarget: (target) => events.push(`workspace:${target}`),
      onOpenSettings: () => events.push("settings"),
      onOpenPalette: () => events.push("palette"),
    });
    for (const id of [
      "sidebar-nav-projects",
      "sidebar-new-project",
      "sidebar-workspace-agent",
      "sidebar-open-palette",
      "sidebar-nav-settings",
    ]) {
      act(() => root.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click());
    }
    expect(events).toEqual([
      "close",
      "nav:projects",
      "close",
      "new",
      "close",
      "workspace:agent",
      "close",
      "palette",
      "close",
      "settings",
    ]);
  });

  it("collapses to a rail whose controls keep their names and gain tooltips", () => {
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ collapsed: true })} />);
    expect(html).toMatch(/data-collapsed="true"/);
    expect(html).toContain('aria-label="New project"');
    expect(html).toContain('data-testid="sidebar-nav-workspace-tip"');
    expect(html).toContain('data-testid="sidebar-workspace-agent-tip"');
    expect(html).toMatch(/data-testid="sidebar-workspace-files"[^>]*aria-label="Files"/);
  });

  it("carries the command palette (with its chord) and an inert Login beside Settings", () => {
    const events: string[] = [];
    const root = mounted({ onOpenPalette: () => events.push("palette") });
    expect(root.querySelector('[data-testid="sidebar-nav-settings"]')).not.toBeNull();
    const palette = root.querySelector<HTMLButtonElement>('[data-testid="sidebar-open-palette"]')!;
    expect(palette.textContent).toContain("Command palette");
    expect(palette.textContent).toContain("Ctrl+K");
    act(() => palette.click());
    expect(events).toEqual(["palette"]);
    const login = root.querySelector<HTMLButtonElement>('[data-testid="sidebar-login"]')!;
    expect(login.disabled).toBe(true);
    expect(login.title).toMatch(/not available/);
  });

  it("keeps the palette and Login named in the collapsed rail", () => {
    const html = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ collapsed: true, onOpenPalette: () => undefined })} />,
    );
    expect(html).toMatch(/data-testid="sidebar-open-palette"[^>]*aria-label="Command palette"/);
    expect(html).toMatch(/data-testid="sidebar-login"[^>]*aria-label="Login"/);
    expect(html).toContain('data-testid="sidebar-open-palette-tip"');
  });

  it("renders expanded, with 44 px rows and without a collapse control as the phone's sheet", () => {
    const html = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ collapsed: true, presentation: "sheet" })} />,
    );
    expect(html).toContain('data-testid="app-sidebar-sheet"');
    expect(html).toContain('data-collapsed="false"');
    expect(html).not.toContain('id="app-sidebar"');
    expect(html).not.toContain('data-testid="sidebar-collapse-toggle"');
    expect(html).toContain('data-testid="sidebar-nav-settings"');
    expect(html).toContain('data-testid="sidebar-login"');
    expect(html).toMatch(/data-testid="sidebar-workspace-agent"[^>]*class="[^"]*min-h-11/);
    // The rail's rows grow to 44 px under a coarse pointer.
    const rail = renderToStaticMarkup(<AppSidebar {...sidebarProps()} />);
    expect(rail).toMatch(/data-testid="sidebar-nav-projects"[^>]*class="[^"]*pointer-coarse:min-h-11/);
  });

  it("aligns the help tooltip inward in the sheet and outward on the rail", () => {
    // The same tooltip serves both presentations, and the correct alignment differs because the
    // boxes sit at different places. In the sheet (a panel up to 85vw wide, at most 19rem) an
    // end-aligned bubble fits; left-aligned it reached 148 px past the panel's right edge and
    // turned the Menu into a horizontal scroller. On the desktop rail, pinned to the left of the
    // viewport, an end-aligned bubble hangs off screen (measured: left edge at -168 px), so it
    // stays start-aligned.
    const rail = renderToStaticMarkup(<AppSidebar {...sidebarProps()} />);
    expect(rail).toMatch(/data-testid="sidebar-help-tip"[^>]*data-align="start"/);
    const sheet = renderToStaticMarkup(<AppSidebar {...sidebarProps({ presentation: "sheet" })} />);
    expect(sheet).toMatch(/data-testid="sidebar-help-tip"[^>]*data-align="end"/);
  });

  it("never scrolls sideways, with or without the rail's tooltips", () => {
    // `overflow-y: auto` computes `overflow-x` to `auto` too, and the collapsed rail's tooltips
    // are absolutely-positioned *inside* the scroll box: at 47 px wide their bubbles made the
    // scroll width 281 px, so a sideways gesture dragged the whole rail and left it off-centre.
    // Measured in Chromium before the fix: a horizontal wheel moved scrollLeft to 200.
    for (const collapsed of [true, false]) {
      const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ collapsed })} />);
      const scroller = html.match(/class="([^"]*min-h-0 flex-1[^"]*)"/)?.[1] ?? "";
      expect(scroller).toContain("overflow-y-auto");
      // The declaration that makes the box stop being a horizontal scroller.
      expect(scroller).toContain("overflow-x-hidden");
    }
  });

  it("keeps the rail's own box unscrollable, so a bubble cannot drag it", () => {
    // The rail's footer (theme, help, collapse) sits *outside* the inner scroller, so its
    // tooltip bubbles widen the nav itself: measured in Chromium at 1440, nav clientWidth 215
    // against scrollWidth 294 expanded (47 / 212 collapsed). That is only harmless because the
    // nav is `overflow: visible`, which cannot scroll at all — `nav.scrollLeft = 500` clamps to
    // 0 and a horizontal wheel over the footer moves nothing. This pins the "no overflow on the
    // nav" half of the contract: adding `overflow: auto|scroll` (or `clip` becoming a scroll
    // container) here would let the same bug the Menu sheet had reappear on the desktop.
    for (const collapsed of [true, false]) {
      const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ collapsed })} />);
      const nav = html.match(/<(?:nav|div)[^>]*data-testid="app-sidebar"[^>]*>/)?.[0] ?? "";
      expect(nav).not.toBe("");
      // No overflow declaration of its own, so it stays `visible` and cannot be scrolled.
      expect(nav).not.toMatch(/overflow-(?:x|y)?-?(?:auto|scroll|hidden)/);
    }
  });

  it("offers help only when it has a real URL", () => {
    const without = renderToStaticMarkup(<AppSidebar {...sidebarProps()} />);
    expect(without).toMatch(/data-testid="sidebar-help"[^>]*disabled=""/);
    const withUrl = renderToStaticMarkup(<AppSidebar {...sidebarProps({ helpUrl: "https://example.test" })} />);
    expect(withUrl).not.toMatch(/data-testid="sidebar-help"[^>]*disabled=""/);
  });
});
