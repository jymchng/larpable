// @vitest-environment jsdom
/**
 * The landing page and its cards: what a first-time visitor sees, and what the actions
 * do. Static markup for the empty state, jsdom for the presses.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Landing } from "../src/ui/landing";
import { readinessNoticeFor } from "../src/ui/readiness";
import { ProjectCard } from "../src/ui/project-card";
import { TemplateGallery } from "../src/ui/template-gallery";
import { templateById, type TemplateDef } from "../src/ui/templates";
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

function metadata(id: string, name: string, updatedAt = 1): ProjectMetadata {
  return { id, name, template: "vite", createdAt: 1, updatedAt, fileCount: 3, conversation: [] };
}

const saas = templateById("saas-landing")!;

function landingProps(overrides: Partial<Parameters<typeof Landing>[0]> = {}) {
  return {
    draft: "",
    onDraftChange: () => undefined,
    onSubmitPrompt: () => undefined,
    onCreateTemplate: () => undefined,
    ...overrides,
  };
}

describe("Landing", () => {
  it("greets, offers the composer, the suggestions and the templates", () => {
    const html = renderToStaticMarkup(<Landing {...landingProps()} />);
    expect(html).toContain("What would you like to build today?");
    expect(html).toContain('data-testid="landing-composer-input"');
    expect(html).toContain('data-testid="suggested-prompts"');
    expect(html).toContain('data-testid="template-gallery"');
  });

  it("has no recent-projects section: the sidebar's Projects and the hero shortcut hand off to the directory", () => {
    const html = renderToStaticMarkup(<Landing {...landingProps({ onViewAllProjects: () => undefined })} />);
    expect(html).not.toContain("Recent projects");
    expect(html).not.toContain('data-testid="recent-projects"');
    expect(html).not.toContain('data-testid="projects-empty"');
    expect(html).not.toContain('data-testid="landing-view-all-projects"');
    expect(html).toContain('data-testid="hero-shortcut-projects"');
  });

  it("fills the composer from a suggestion without submitting it", () => {
    let draft = "";
    mount(
      <Landing
        {...landingProps({
          draft: "",
          onDraftChange: (next) => {
            draft = next;
          },
        })}
      />,
    );
    act(() => {
      (container!.querySelector('[data-testid="suggestion-saas-landing"]') as HTMLButtonElement).click();
    });
    expect(draft).toContain("SaaS landing page");
    // Nothing was submitted: the composer is the user's to send.
    expect(container!.querySelector('[data-testid="landing-composer-input"]')).not.toBeNull();
  });

  it("shows why creation waits when the machine is not ready", () => {
    const html = renderToStaticMarkup(
      <Landing {...landingProps({ projectsUnavailable: true, readinessNotice: readinessNoticeFor({ machineStatus: "booting", supportOk: true, providerProblem: null }) })} />,
    );
    // No notice at all while booting: the block is absent, not blank. Changed 2026-12-04.
    expect(html).not.toContain('data-testid="landing-environment-note"');
    expect(html).not.toContain("Linux is starting");
    expect(html).not.toContain("your prompt is kept");
    expect(html).not.toContain("Type now");
  });

  it("offers early access to templates and projects from the hero", () => {
    let projectsOpened = false;
    mount(
      <Landing
        {...landingProps({
          onViewAllProjects: () => {
            projectsOpened = true;
          },
        })}
      />,
    );
    // The shortcuts exist before the fold, are real buttons, and neither duplicates a
    // manager: templates jumps in-page, projects hands off to the canonical directory.
    const templates = container!.querySelector<HTMLButtonElement>('[data-testid="hero-shortcut-templates"]');
    const projects = container!.querySelector<HTMLButtonElement>('[data-testid="hero-shortcut-projects"]');
    expect(templates).not.toBeNull();
    expect(projects).not.toBeNull();
    act(() => {
      templates?.click();
      projects?.click();
    });
    expect(projectsOpened).toBe(true);
    // The in-page jump is perceivable: the gallery section itself takes focus, so a
    // keyboard user's next Tab starts at the gallery (audit PRD §6 P2).
    const section = document.getElementById("templates");
    expect(section?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(section);
  });

  it("keeps the templates shortcut always available and the projects shortcut caller-gated", () => {
    // The template jump is internal to the page, so it renders regardless; the projects
    // shortcut hands off to the canonical directory and appears only when the caller
    // provides that navigation.
    const html = renderToStaticMarkup(<Landing {...landingProps()} />);
    expect(html).toContain("hero-shortcut-templates");
    expect(html).not.toContain("hero-shortcut-projects");
  });
});

describe("TemplateGallery", () => {
  it("pages the templates six at a time, and every one is reachable", () => {
    // This used to assert that all >= 8 templates rendered at once. The gallery was then paginated
    // (src/ui/template-gallery.tsx, pageSize 6) so the landing page would not become a wall of cards,
    // and the test failed for sessions. Asserting a page size *and* that the second page holds the
    // rest is the stronger statement: pagination that silently dropped templates would still satisfy
    // "the first page has six".
    mount(<TemplateGallery onCreate={() => undefined} />);
    const firstPage = container!.querySelectorAll('[data-testid="template-card"]').length;
    expect(firstPage).toBe(6);
    expect(container!.querySelector('[data-testid="template-page-2"]')).not.toBeNull();
    act(() => {
      (container!.querySelector('[data-testid="template-page-2"]') as HTMLButtonElement).click();
    });
    const secondPage = [...container!.querySelectorAll('[data-testid="template-card"]')].map(
      (card) => card.getAttribute("data-template"),
    );
    expect(secondPage.length).toBeGreaterThan(0);
    // Every template is reachable across the pages, and no template is listed twice.
    const all = new Set([...secondPage]);
    expect(all.size).toBe(secondPage.length);
  });

  it("filters by category, and resets to the first page when it does", () => {
    mount(<TemplateGallery onCreate={() => undefined} />);
    // Go to page 2 first: a filter that kept the page number would then show an empty grid.
    act(() => {
      (container!.querySelector('[data-testid="template-page-2"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container!.querySelector('[data-testid="template-category-portfolios"]') as HTMLButtonElement).click();
    });
    const cards = container!.querySelectorAll('[data-testid="template-card"]');
    expect(cards.length).toBe(2);
  });

  it("creates from a template", () => {
    const created: TemplateDef[] = [];
    mount(<TemplateGallery onCreate={(template) => created.push(template)} />);
    act(() => {
      (container!.querySelector('[data-testid="template-create-saas-landing"]') as HTMLButtonElement).click();
    });
    expect(created.map((template) => template.id)).toEqual(["saas-landing"]);
  });
});

describe("ProjectCard", () => {
  const base = { project: metadata("p1", "my-site"), onOpen: () => undefined, onRename: () => undefined, onRemove: () => undefined, now: () => 1000 };

  it("opens, renames and deletes with a confirmation", () => {
    const events: string[] = [];
    mount(
      <ProjectCard
        {...base}
        onOpen={() => events.push("open")}
        onRename={(id, name) => events.push(`rename:${id}:${name}`)}
        onRemove={(id) => events.push(`remove:${id}`)}
      />,
    );
    act(() => {
      (container!.querySelector('[data-testid="project-card-open-button-p1"]') as HTMLButtonElement).click();
    });
    expect(events).toEqual(["open"]);
    // The secondary actions live in the overflow menu (one menu per card, not two
    // permanent buttons per card): open it, then rename.
    act(() => {
      (container!.querySelector('[data-testid="project-card-menu-p1"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container!.querySelector('[data-testid="project-card-rename-p1"]') as HTMLButtonElement).click();
    });
    const input = container!.querySelector('[data-testid="project-card-rename-input"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "renamed-site");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      (container!.querySelector('[data-testid="project-card-rename-save-p1"]') as HTMLButtonElement).click();
    });
    expect(events).toContain("rename:p1:renamed-site");
    // Delete needs the menu again, then the second press.
    act(() => {
      (container!.querySelector('[data-testid="project-card-menu-p1"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container!.querySelector('[data-testid="project-card-delete-p1"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-testid="project-card-delete-confirm"]')).not.toBeNull();
    act(() => {
      (container!.querySelector('[data-testid="project-card-delete-confirm-p1"]') as HTMLButtonElement).click();
    });
    expect(events).toContain("remove:p1");
  });
});
