// @vitest-environment jsdom
/**
 * The Projects page: the one canonical project directory. Search narrows without
 * re-sorting, the two views share the store's order, the card actions are the manager's
 * own callbacks, and the empty/unavailable states say what to do next instead of nothing.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import type { ProjectMetadata } from "../src/projects/store";
import { ProjectsPage } from "../src/ui/projects-page";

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

const NOW = 1_000_000_000;

function project(overrides: Partial<ProjectMetadata> = {}): ProjectMetadata {
  return {
    id: "p1",
    name: "portfolio site",
    template: "vite-react",
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    fileCount: 12,
    conversation: [],
    ...overrides,
  };
}

const projects = [
  project(),
  project({ id: "p2", name: "saas landing", updatedAt: NOW - 120_000 }),
  project({ id: "p3", name: "docs hub", updatedAt: NOW - 180_000 }),
];

function renderPage(overrides: Partial<Parameters<typeof ProjectsPage>[0]> = {}): string {
  return renderToStaticMarkup(
    <ProjectsPage
      projects={projects}
      activeProjectId="p1"
      onOpenProject={() => undefined}
      onRenameProject={() => undefined}
      onRemoveProject={() => undefined}
      now={() => NOW}
      {...overrides}
    />,
  );
}

describe("ProjectsPage", () => {
  it("lists every project in the store's order, with the active one marked", () => {
    const html = renderPage();
    expect(html).toContain('data-testid="projects-page"');
    const cards = html.match(/data-testid="project-card"/g) ?? [];
    expect(cards).toHaveLength(3);
    expect(html.indexOf("portfolio site")).toBeLessThan(html.indexOf("saas landing"));
    expect(html.indexOf("saas landing")).toBeLessThan(html.indexOf("docs hub"));
    expect(html).toMatch(/data-testid="project-card"[^>]*data-active="true"/);
  });

  it("offers the grid and list views over the same data", () => {
    const grid = renderPage();
    expect(grid).toContain('data-testid="projects-grid"');
    expect(grid).toMatch(/data-testid="projects-view-grid"[^>]*aria-pressed="true"/);
    expect(grid).toMatch(/data-testid="projects-view-list"[^>]*aria-pressed="false"/);
  });

  it("searches by name without inventing projects", () => {
    // The search is controlled state, so the filtered render is exercised from the page's
    // own logic in the jsdom block below; the static render shows the field and the count.
    const html = renderPage();
    expect(html).toContain('data-testid="projects-search"');
    expect(html).toContain('aria-label="Search projects by name"');
  });

  it("keeps the destructive actions on the card, in its overflow menu", () => {
    mount(<ProjectsPage projects={projects} onOpenProject={() => undefined} onRenameProject={() => undefined} onRemoveProject={() => undefined} now={() => NOW} />);
    act(() => {
      (container!.querySelector('[data-testid="project-card-menu-p1"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-testid="project-card-menu-list-p1"]')).not.toBeNull();
    act(() => {
      (container!.querySelector('[data-testid="project-card-rename-p1"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-testid="project-card-rename-form"]')).not.toBeNull();
  });

  it("says something useful when there is nothing to list, and offers creation", () => {
    const empty = renderPage({ projects: [], onNewProject: () => undefined });
    expect(empty).toContain('data-testid="projects-empty"');
    expect(empty).toContain("No projects yet");
    expect(empty).toContain('data-testid="projects-empty-new"');
  });

  it("narrows the directory from the search, and says when nothing matches", () => {
    mount(
      <ProjectsPage
        projects={projects}
        onOpenProject={() => undefined}
        onRenameProject={() => undefined}
        onRemoveProject={() => undefined}
        now={() => NOW}
      />,
    );
    const input = container!.querySelector('[data-testid="projects-search"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "saas");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    let cards = [...container!.querySelectorAll('[data-testid="project-card"]')];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.getAttribute("data-project")).toBe("p2");

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "zzz-nothing");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container!.textContent).toContain("No project matches");
    expect(container!.textContent).toContain("zzz-nothing");

    // Clearing hands the whole directory back.
    act(() => {
      (container!.querySelector('[data-testid="projects-search-clear"]') as HTMLButtonElement).click();
    });
    cards = [...container!.querySelectorAll('[data-testid="project-card"]')];
    expect(cards).toHaveLength(3);
  });

  it("explains the unavailable state instead of rendering a dead list", () => {
    const html = renderPage({ projectsUnavailable: true });
    expect(html).toContain('data-testid="projects-unavailable"');
    expect(html).toContain("Linux environment is ready");
  });
});
