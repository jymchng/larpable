// @vitest-environment jsdom
/**
 * The phone layout's chrome rules (mobile-friendliness pass): one header bar in the
 * workspace, the bottom bar stepping aside while the keyboard is up, the Tools item lit on the
 * terminal stage, no doubled inspector tab bar on the Files stage, a touch way to the command
 * palette and the app destinations in the one sidebar's sheet, and a transcript that keeps its newest
 * message in view. The rectangles themselves are measured in Chromium by the Playwright
 * audit; these assert the markup and the decisions that produce them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { AppShell } from "../src/ui/app-shell";
import { isScrolledToBottom } from "../src/ui/chat-panel";
import { Dashboard } from "../src/ui/dashboard";
import { InspectorPanel } from "../src/ui/inspector-panel";
import { isTextEntry, keyboardShrink, viewportRoom } from "../src/ui/use-app-height";
import { AppSidebar } from "../src/ui/app-sidebar";
import { WorkspaceBottomNav, navItemForStage } from "../src/ui/workspace-nav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: ReactNode): void {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
}

const originalVisualViewport = window.visualViewport;
const originalInnerHeight = window.innerHeight;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  Object.defineProperty(window, "visualViewport", { configurable: true, value: originalVisualViewport });
  window.innerHeight = originalInnerHeight;
});

/** A fake visual viewport whose height a test moves, as a phone keyboard would. */
function fakeViewport(height: number): { resize: (next: number) => void } {
  const listeners = new Set<() => void>();
  const viewport = {
    height,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  window.innerHeight = height;
  return {
    resize: (next) => {
      viewport.height = next;
      act(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}

const noop = () => undefined;

describe("viewport room and text entry", () => {
  it("names the room a phone layout has", () => {
    expect(viewportRoom(null)).toBe("roomy");
    expect(viewportRoom(844)).toBe("roomy");
    expect(viewportRoom(500)).toBe("roomy");
    expect(viewportRoom(390)).toBe("short");
    expect(viewportRoom(299)).toBe("tiny");
    expect(viewportRoom(176)).toBe("tiny");
  });

  it("counts the fields that raise a keyboard, and nothing else", () => {
    const make = (html: string) => {
      const host = document.createElement("div");
      host.innerHTML = html;
      return host.firstElementChild;
    };
    expect(isTextEntry(make("<textarea></textarea>"))).toBe(true);
    expect(isTextEntry(make("<input>"))).toBe(true);
    expect(isTextEntry(make('<input type="search">'))).toBe(true);
    expect(isTextEntry(make('<div contenteditable="true"></div>'))).toBe(true);
    expect(isTextEntry(make('<input type="checkbox">'))).toBe(false);
    expect(isTextEntry(make("<button></button>"))).toBe(false);
    expect(isTextEntry(make('<div contenteditable="false"></div>'))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });

  it("calls a shrink of 120 px or more a keyboard", () => {
    expect(keyboardShrink(844, 508)).toBe(true);
    expect(keyboardShrink(390, 176)).toBe(true);
    expect(keyboardShrink(844, 800)).toBe(false);
  });
});

describe("the bottom bar on a phone", () => {
  it("lights Tools on the terminal stage, which Tools is the way to", () => {
    expect(navItemForStage("terminal")).toBe("tools");
    expect(navItemForStage("files")).toBe("files");
    const html = renderToStaticMarkup(<WorkspaceBottomNav stage="terminal" onChange={noop} />);
    expect(html).toMatch(/data-testid="nav-tab-tools"[^>]*data-selected="true"/);
    expect(html).toMatch(/data-testid="nav-tab-agent"[^>]*data-selected="false"/);
  });

  it("shows icons only, keeps names for assistive tech, and tightens when the viewport is short", () => {
    const roomy = renderToStaticMarkup(<WorkspaceBottomNav stage="agent" onChange={noop} />);
    // No visible words: each item is an icon with an accessible name and a tooltip.
    expect(roomy).not.toMatch(/>Agent</);
    expect(roomy).not.toMatch(/>Preview</);
    expect(roomy).toMatch(/data-testid="nav-tab-agent"[^>]*aria-label="Show the agent conversation"/);
    expect(roomy).toMatch(/data-testid="nav-tab-files"[^>]*title="Files"/);
    // The current item sits on a filled pill, not an underline.
    expect(roomy).toMatch(/data-testid="nav-tab-agent"[^>]*class="[^"]*bg-primary text-primary-foreground/);
    expect(roomy).toContain('data-compact="false"');
    const compact = renderToStaticMarkup(<WorkspaceBottomNav stage="agent" onChange={noop} compact />);
    expect(compact).toContain('data-compact="true"');
    expect(compact.split("min-h-11").length - 1).toBe(4);
  });

  it("steps aside, still mounted, while concealed", () => {
    const html = renderToStaticMarkup(<WorkspaceBottomNav stage="agent" onChange={noop} concealed />);
    expect(html).toMatch(/data-testid="workspace-bottom-nav"[^>]*data-concealed="true"[^>]*class="[^"]*\bhidden\b/);
  });

  it("is concealed by the dashboard while the keyboard is up — focus and a shrunk viewport", () => {
    const viewport = fakeViewport(844);
    mount(
      <Dashboard
        version="1.0.0"
        environment={INITIAL_ENVIRONMENT}
        chat={<textarea data-testid="probe-field" />}
      />,
    );
    const nav = () => document.querySelector("[data-testid=workspace-bottom-nav]");
    expect(nav()?.getAttribute("data-concealed")).toBe("false");
    act(() => {
      (document.querySelector("[data-testid=probe-field]") as HTMLTextAreaElement).focus();
    });
    // Focus alone (the terminal focuses itself on open) raises no keyboard: the bar stays.
    expect(nav()?.getAttribute("data-concealed")).toBe("false");
    viewport.resize(508);
    expect(nav()?.getAttribute("data-concealed")).toBe("true");
    expect(document.querySelector("[data-testid=app-shell]")?.getAttribute("data-keyboard")).toBe("true");
    viewport.resize(844);
    expect(nav()?.getAttribute("data-concealed")).toBe("false");
  });
});

describe("the workspace header on a phone", () => {
  it("opens the shell's sidebar sheet, and is measured for the toast offset", () => {
    let opened = 0;
    mount(
      <Dashboard
        version="1.0.0"
        environment={INITIAL_ENVIRONMENT}
        onOpenSidebar={() => {
          opened += 1;
        }}
      />,
    );
    const header = document.querySelector("[data-testid=workspace-header]");
    expect(header?.hasAttribute("data-top-chrome")).toBe(true);
    // The header carries no palette button any more: the sidebar's row is the thumb's way in.
    expect(document.querySelector("[data-testid=palette-toggle]")).toBeNull();
    act(() => document.querySelector<HTMLButtonElement>("[data-testid=workspace-menu-toggle]")!.click());
    expect(opened).toBe(1);
    // The workspace renders no sheet of its own: the one sidebar is the shell's.
    expect(document.querySelector("[data-testid=sheet]")).toBeNull();
  });

  it("has no palette or settings button in the header", () => {
    const html = renderToStaticMarkup(<Dashboard version="1.0.0" environment={INITIAL_ENVIRONMENT} onOpenSidebar={noop} />);
    expect(html).not.toContain('data-testid="palette-toggle"');
    expect(html).not.toContain('data-testid="settings-toggle"');
  });
});

describe("the shell's own chrome", () => {
  const shell = (surface: "workspace" | "landing") => (
    <AppShell
      surface={surface}
      onNavigate={noop}
      sidebar={() => null}
      landing={<input data-testid="landing-field" />}
      projects={null}
      workspace={null}
      settings={null}
    />
  );

  it("marks the header as shell chrome the workspace hides on a phone, with no switcher strip", () => {
    const html = renderToStaticMarkup(shell("workspace"));
    expect(html).toMatch(/<header data-shell-chrome="" data-top-chrome=""/);
    expect(html).not.toContain("surface-switcher");
    expect(html.match(/data-shell-chrome=""/g) ?? []).toHaveLength(1);
    // The home link is a 44 px row on a phone, not a 24 px line of text.
    expect(html).toMatch(/aria-label="Larpable home" class="[^"]*max-lg:min-h-11/);
  });

  it("says when the keyboard is up, for the stylesheet", () => {
    const viewport = fakeViewport(740);
    mount(shell("landing"));
    const frame = () => document.querySelector("[data-testid=app-frame]");
    expect(frame()?.getAttribute("data-keyboard")).toBe("false");
    act(() => {
      (document.querySelector("[data-testid=landing-field]") as HTMLInputElement).focus();
    });
    viewport.resize(407);
    expect(frame()?.getAttribute("data-keyboard")).toBe("true");
  });

  it("carries the phone rules in the stylesheet", () => {
    const css = readFileSync(join(__dirname, "../src/ui/globals.css"), "utf8");
    expect(css).toContain('[data-surface="workspace"] [data-shell-chrome]');
    expect(css).not.toContain("surface-switcher");
    // The fill rule names both levels a pane can sit at: directly under the stage, and inside the
    // panes' row (the side-by-side panes, with the bottom band as the row's sibling underneath).
    // Either selector alone leaves half the panes unsized on a phone.
    expect(css).toMatch(
      /\[data-stage\] > \[data-pane\],\s*\[data-stage\] > \[data-testid="panes-row"\] > \[data-pane\] \{\s*flex: 1 1 0%;\s*min-height: 0;/,
    );
    expect(css).toContain("var(--top-chrome");
  });
});

describe("the inspector's tab bar on a phone", () => {
  const panel = (tab: "files" | "changes") =>
    renderToStaticMarkup(
      <InspectorPanel tab={tab} onTabChange={noop} bodies={{ files: <p>tree</p>, changes: <p>changes</p> }} />,
    );

  it("steps aside on the Files view, where the Explorer has its own tabs", () => {
    expect(panel("files")).toMatch(/data-testid="inspector-tabbar" class="[^"]*max-lg:hidden/);
  });

  it("stays on the Changes view, with thumb-sized tabs", () => {
    const html = panel("changes");
    expect(html).not.toMatch(/data-testid="inspector-tabbar" class="[^"]*max-lg:hidden/);
    expect(html).toMatch(/data-testid="inspector-tab-files"[^>]*class="[^"]*max-lg:min-h-11/);
  });
});

describe("the sidebar sheet's app destinations", () => {
  it("lists Home, Connectors, Projects and the command palette, each closing the sheet first", () => {
    const calls: string[] = [];
    mount(
      <AppSidebar
        presentation="sheet"
        collapsed={false}
        onToggleCollapsed={noop}
        surface="workspace"
        onDismiss={() => calls.push("close")}
        onNavigate={(target) => calls.push(target)}
        onNewProject={noop}
        onOpenSettings={noop}
        onWorkspaceTarget={noop}
        onOpenPalette={() => calls.push("palette")}
        theme="dark"
        onToggleTheme={noop}
        version="1.0.0"
      />,
    );
    for (const [id, verb] of [
      ["sidebar-nav-landing", "landing"],
      ["sidebar-nav-connectors", "connectors"],
      ["sidebar-nav-projects", "projects"],
      ["sidebar-open-palette", "palette"],
    ] as const) {
      const row = document.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);
      expect(row).not.toBeNull();
      act(() => row!.click());
      expect(calls.slice(-2)).toEqual(["close", verb]);
    }
  });
});

describe("the transcript's stick-to-bottom rule", () => {
  it("counts the last few pixels as the end", () => {
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 580, clientHeight: 400 })).toBe(true);
    expect(isScrolledToBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false);
  });
});
