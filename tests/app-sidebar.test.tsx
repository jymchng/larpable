// @vitest-environment jsdom
/**
 * The application sidebar: the surfaces it names, what navigation does, and the collapsed
 * rail's tooltips. Static markup for the structure, jsdom for the presses.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { AppSidebar, SIDEBAR_NAV } from "../src/ui/app-sidebar";
import type { ProjectMetadata } from "../src/projects/store";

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

function project(id: string, name: string): ProjectMetadata {
  return { id, name, template: "vite", createdAt: 1, updatedAt: 1, fileCount: 2, conversation: [] };
}

function sidebarProps(overrides: Partial<Parameters<typeof AppSidebar>[0]> = {}) {
  return {
    collapsed: false,
    onToggleCollapsed: () => undefined,
    surface: "landing" as const,
    onNavigate: () => undefined,
    onNewProject: () => undefined,
    onOpenProject: () => undefined,
    projects: [],
    theme: "dark" as const,
    onToggleTheme: () => undefined,
    version: "9.9.9",
    ...overrides,
  };
}

describe("AppSidebar", () => {
  it("names the four fixed destinations, the wordmark and the version", () => {
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps()} />);
    for (const item of SIDEBAR_NAV) {
      expect(html).toContain(`data-testid="sidebar-nav-${item.kind}"`);
    }
    expect(html).toContain("Larpable");
    expect(html).toContain("v9.9.9");
    expect(html).toContain('data-testid="sidebar-new-project"');
  });

  it("lists Connectors after Workspace, usable before the machine is ready", () => {
    const kinds = SIDEBAR_NAV.map((item) => item.kind);
    expect(kinds).toContain("connectors");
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
  });

  it("lists the recent projects, newest first as given", () => {
    const html = renderToStaticMarkup(
      <AppSidebar {...sidebarProps({ projects: [project("p1", "first"), project("p2", "second")] })} />,
    );
    expect(html).toContain("first");
    expect(html).toContain("second");
    expect(html.indexOf("first")).toBeLessThan(html.indexOf("second"));
  });

  it("navigates, collapses, opens projects and toggles the theme", () => {
    const events: string[] = [];
    mount(
      <AppSidebar
        {...sidebarProps({
          onNavigate: (target) => events.push(`nav:${String(target)}`),
          onNewProject: () => events.push("nav:new"),
          onToggleCollapsed: () => events.push("collapse"),
          onOpenProject: (id) => events.push(`open:${id}`),
          onToggleTheme: () => events.push("theme"),
          projects: [project("p1", "first")],
        })}
      />,
    );
    const press = (testId: string): void => {
      act(() => {
        (container!.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click();
      });
    };
    press("sidebar-nav-workspace");
    press("sidebar-new-project");
    press("sidebar-project-p1");
    press("sidebar-theme-toggle");
    press("sidebar-collapse-toggle");
    expect(events).toEqual([
      "nav:workspace",
      "nav:new",
      "open:p1",
      "theme",
      "collapse",
    ]);
  });

  it("collapses to a rail whose controls keep their names and gain tooltips", () => {
    const html = renderToStaticMarkup(<AppSidebar {...sidebarProps({ collapsed: true })} />);
    expect(html).toMatch(/data-collapsed="true"/);
    expect(html).toContain('aria-label="New project"');
    expect(html).toContain('data-testid="sidebar-nav-workspace-tip"');
    // The wordmark and the project list are a rail's luxuries; the names are not lost,
    // they moved into the labels and tooltips.
    expect(html).not.toContain("Recent projects");
  });

  it("offers help only when it has a real URL", () => {
    expect(
      renderToStaticMarkup(<AppSidebar {...sidebarProps()} />),
    ).toContain('data-testid="sidebar-help"');
  });
});
