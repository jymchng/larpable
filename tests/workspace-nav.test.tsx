// @vitest-environment jsdom
/**
 * The workspace's v0.4 navigation primitives, asserted in the markup a browser receives.
 *
 * The bottom bar, the Tools screen and the project selector are the parts a thumb meets
 * most; their claims are structural — which destinations exist, which one is pressed,
 * what each control is named, which element a pressed item controls — and those live in
 * the markup, where `renderToStaticMarkup` can read them without a browser. The real
 * presses and rectangles belong to `scripts/mobile-acceptance.ts` in Chromium.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ToolsMenu, ToolsBackBar } from "../src/ui/tools-menu";
import { WorkspaceBottomNav, STAGE_ICON } from "../src/ui/workspace-nav";
import { ProjectSelector } from "../src/ui/project-selector";
import { Dashboard } from "../src/ui/dashboard";
import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { evaluateMediaQuery } from "../src/ui/use-media-query";
import type { ProjectMetadata } from "../src/projects/store";

const project = (over: Partial<ProjectMetadata> = {}): ProjectMetadata => ({
  id: "p1",
  name: "my-site",
  template: "vite-react",
  createdAt: 1,
  updatedAt: 1,
  fileCount: 12,
  conversation: [],
  ...over,
});

describe("the bottom navigation bar", () => {
  it("carries exactly the four primary destinations, named and pressed", () => {
    const html = renderToStaticMarkup(
      <WorkspaceBottomNav stage="tools" onChange={() => undefined} />,
    );

    expect(html).toContain('data-testid="nav-tab-agent"');
    expect(html).toContain('data-testid="nav-tab-preview"');
    expect(html).toContain('data-testid="nav-tab-files"');
    expect(html).toContain('data-testid="nav-tab-tools"');
    expect(html).toMatch(/data-testid="nav-tab-tools"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-testid="nav-tab-agent"[^>]*aria-pressed="false"/);
    // Pressed items name the pane they show; the words are the screen reader's answer.
    expect(html).toContain('aria-label="Show changes, build output and other tools"');
    expect(html).toContain('aria-controls="agent-pane"');
  });

  it("gives every stage an icon, so the drawer and the Tools screen cannot drift", () => {
    for (const stage of ["agent", "preview", "files", "terminal", "tools"] as const) {
      expect(STAGE_ICON[stage]).toBeTruthy();
    }
  });
});

describe("the Tools screen", () => {
  it("lists the secondary tools with their facts attached", () => {
    const html = renderToStaticMarkup(
      <ToolsMenu
        changeCount={4}
        buildLabel="ok"
        healthTone="green"
        healthLabel="Everything healthy"
        onTerminal={() => undefined}
        onChanges={() => undefined}
        onBuild={() => undefined}
        onStatus={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="tools-terminal"');
    expect(html).toContain('data-testid="tools-changes"');
    expect(html).toContain('data-testid="tools-build"');
    expect(html).not.toContain('data-testid="tools-status"');
    // The status summary belongs in Settings diagnostics, not the Tools list.
    expect(html).not.toContain('data-testid="tools-health-dot"');
    expect(html).toContain('data-testid="tools-change-count"');
    expect(html).toContain("4");
    expect(html).toContain('data-testid="tools-build-label"');
    expect(html).toContain("ok");
  });

  it("withholds a fact that does not exist rather than printing a placeholder", () => {
    const html = renderToStaticMarkup(
      <ToolsMenu
        changeCount={0}
        buildLabel={null}
        healthTone="amber"
        healthLabel="Starting"
        onTerminal={() => undefined}
        onChanges={() => undefined}
        onBuild={() => undefined}
        onStatus={() => undefined}
      />,
    );
    expect(html).not.toContain('data-testid="tools-change-count"');
    expect(html).not.toContain('data-testid="tools-build-label"');
  });

  it("carries a back bar that only a phone sees", () => {
    const html = renderToStaticMarkup(<ToolsBackBar onBack={() => undefined} />);
    expect(html).toContain("max-lg:flex");
    expect(html).toContain("hidden");
    expect(html).toContain('data-testid="tools-back"');
  });
});

describe("the project selector", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    container = null;
    root = null;
  });

  function selector(overrides: Partial<Parameters<typeof ProjectSelector>[0]> = {}): void {
    act(() => {
      root = createRoot(container!);
      root.render(
        <ProjectSelector
          projects={[project()]}
          activeProjectId="p1"
          activeProjectName="my-site"
          onOpenProject={() => undefined}
          onNewProject={() => undefined}
          onOpenProjects={() => undefined}
          {...overrides}
        />,
      );
    });
  }

  it("is a chip that names the current project and advertises a dialog", () => {
    selector();
    const html = container?.innerHTML ?? "";
    expect(html).toContain('data-testid="project-selector"');
    expect(html).toContain("my-site");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
  });

  it("says what it does not know once opened: no project, no machine, empty list", () => {
    const openAndAssert = (
      overrides: Partial<Parameters<typeof ProjectSelector>[0]>,
      assert: () => void,
    ): void => {
      selector(overrides);
      act(() => {
        document.querySelector<HTMLButtonElement>('[data-testid=project-selector]')?.click();
      });
      assert();
      act(() => root?.unmount());
      root = null;
      document.body.innerHTML = "";
      container = document.createElement("div");
      document.body.appendChild(container);
    };

    openAndAssert({ activeProjectName: null }, () => {
      expect(document.body.textContent).toContain("No project");
    });
    openAndAssert({ unavailable: true }, () => {
      expect(document.querySelector("[data-testid=project-menu-unavailable]")?.textContent).toContain(
        "waits until the environment is ready",
      );
    });
    openAndAssert({ projects: [], activeProjectId: null, activeProjectName: null }, () => {
      expect(document.querySelector("[data-testid=project-menu-empty]")?.textContent).toContain(
        "No projects yet",
      );
    });
  });
});

describe("the terminal back navigation", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    act(() => {
      root = createRoot(container!);
      root.render(
        <Dashboard
          version="9.9.9"
          environment={INITIAL_ENVIRONMENT}
          initialStage="terminal"
          chat={<div />}
          terminal={<div data-testid="terminal-slot" />}
        />,
      );
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
  });

  it("returns from Terminal to the Tools launcher without leaving Workspace", () => {
    const terminalRegion = container?.querySelector<HTMLElement>('[data-region="terminal"]');
    expect(terminalRegion?.classList.contains("overflow-y-auto")).toBe(true);
    expect(terminalRegion?.classList.contains("overscroll-y-contain")).toBe(true);
    const back = container?.querySelector<HTMLButtonElement>('[data-testid="tools-back"]');
    expect(back?.textContent).toContain("Tools");
    expect(container?.querySelector('[data-testid="terminal-slot"]')).not.toBeNull();

    act(() => back?.click());

    expect(container?.querySelector('[data-testid="main-panes"]')?.getAttribute("data-stage")).toBe("tools");
    expect(container?.querySelector('[data-testid="tools-menu"]')).not.toBeNull();
    expect(container?.querySelector('[data-testid="tools-terminal"]')).not.toBeNull();
  });
});

describe("the media query hook", () => {
  it("is false without a matcher, which is the presentation that must work without JS", () => {
    expect(evaluateMediaQuery("(min-width: 768px)", null)).toBe(false);
  });
});
