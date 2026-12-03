// @vitest-environment jsdom
/**
 * The shell and the keyboard shortcuts: surfaces switch without losing the panes, and
 * the three global chords fire their actions.
 */

import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppShell, SurfaceSwitcher } from "../src/ui/app-shell";
import type { SurfaceKind } from "../src/ui/surface";
import { useKeyboardShortcuts } from "../src/ui/use-shortcuts";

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

describe("AppShell", () => {
  function shell(surface: SurfaceKind, onNavigate: (surface: SurfaceKind) => void) {
    return (
      <AppShell
        surface={surface}
        onNavigate={onNavigate}
        sidebar={<nav data-testid="sidebar-probe" />}
        landing={<div>landing-body</div>}
        workspace={<div>workspace-body</div>}
        settings={<div>settings-body</div>}
        status={<div>status-body</div>}
      />
    );
  }

  it("renders all three surfaces, naming the visible one", () => {
    const html = renderToStaticMarkup(shell("workspace", () => undefined));
    expect(html).toContain('data-surface="workspace"');
    expect(html).toContain('data-surface-pane="landing"');
    expect(html).toContain('data-surface-pane="workspace"');
    expect(html).toContain('data-surface-pane="settings"');
    // All three stay mounted — that is the whole point (§7.8).
    expect(html).toContain("landing-body");
    expect(html).toContain("workspace-body");
    expect(html).not.toContain("settings-body");
  });

  it("has no Login or Settings button in its header: both moved into the sidebar", () => {
    mount(shell("landing", vi.fn()));
    const header = container!.querySelector("header")!;
    expect(header.querySelector('button[aria-label="Login"]')).toBeNull();
    expect(header.querySelector('button[aria-label="Settings"]')).toBeNull();
  });

  it("opens the phone sidebar from a below-lg sidebar toggle, and a row reaches Settings", () => {
    function Shell() {
      const [current, setCurrent] = useState<SurfaceKind>("landing");
      return (
        <AppShell
          surface={current}
          onNavigate={setCurrent}
          sidebar={<nav data-testid="sidebar-probe" />}
          landing={<div>landing-body</div>}
          projects={<div>projects-body</div>}
          workspace={<div>workspace-body</div>}
          settings={<div>settings-body</div>}
          phoneSidebar={(close) => (
            <button
              type="button"
              data-testid="phone-settings"
              onClick={() => {
                close();
                setCurrent("settings");
              }}
            >
              Settings
            </button>
          )}
        />
      );
    }
    mount(<Shell />);
    const toggle = container!.querySelector<HTMLButtonElement>('[data-testid="shell-sidebar-toggle"]')!;
    expect(toggle.getAttribute("aria-label")).toBe("Toggle sidebar");
    expect(toggle.getAttribute("title")).toBe("Show the sidebar");
    // A phone/tablet control: the desktop has the sidebar column itself.
    expect(toggle.parentElement?.className).toContain("lg:hidden");
    expect(toggle.className).toContain("tap-target");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle.focus());
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const menu = document.querySelector('[data-testid="sheet"]');
    expect(menu?.getAttribute("data-side")).toBe("start");
    expect(menu?.textContent).toContain("Menu");

    act(() => (document.querySelector('[data-testid="phone-settings"]') as HTMLButtonElement).click());
    const sheets = document.querySelectorAll('[data-testid="sheet"]');
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.textContent).toContain("settings-body");

    // Closing Settings hands focus back to the control the user started from.
    act(() => (document.querySelector('[data-testid="sheet-close"]') as HTMLButtonElement).click());
    expect(document.querySelector('[data-testid="sheet"]')).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("renders no sidebar toggle without a phone sidebar", () => {
    const html = renderToStaticMarkup(shell("landing", () => undefined));
    expect(html).not.toContain('data-testid="shell-sidebar-toggle"');
  });

  it("links the Larpable header brand to the Home landing page", () => {
    const html = renderToStaticMarkup(shell("workspace", () => undefined));
    expect(html).toContain('<a href="/" aria-label="Larpable home"');
    expect(html).toContain(">Larpable</a>");
  });

  it("keeps every pane mounted when the surface switches, and hides the outgoing one", () => {
    function Shell() {
      const [current, setCurrent] = useState<SurfaceKind>("landing");
      return shell(current, setCurrent);
    }
    mount(<Shell />);
    expect(container!.querySelector('[data-surface="landing"]')).not.toBeNull();
    act(() => {
      (container!.querySelector('[data-testid="surface-tab-workspace"]') as HTMLButtonElement).click();
    });
    // The attribute moved; the bodies are still there.
    expect(container!.querySelector('[data-surface="workspace"]')).not.toBeNull();
    expect(container!.textContent).toContain("landing-body");
    expect(container!.textContent).toContain("workspace-body");
    expect(container!.textContent).not.toContain("settings-body");
  });

  it("opens Settings when the parent surface changes and returns to the previous surface on close", () => {
    function Shell() {
      const [current, setCurrent] = useState<SurfaceKind>("landing");
      return (
        <AppShell
          surface={current}
          onNavigate={setCurrent}
          sidebar={<button type="button" onClick={() => setCurrent("settings")}>Desktop Settings</button>}
          landing={<div>landing-body</div>}
          projects={<div>projects-body</div>}
          workspace={<div>workspace-body</div>}
          settings={<div>settings-body</div>}
          status={<div>status-body</div>}
        />
      );
    }
    mount(<Shell />);
    act(() => {
      (container!.querySelector("button") as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-surface="settings"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="sheet"]')).not.toBeNull();

    act(() => {
      (document.querySelector('[data-testid="sheet-close"]') as HTMLButtonElement).click();
    });
    expect(container!.querySelector('[data-surface="landing"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="sheet"]')).toBeNull();
  });

  it("shows Projects and Workspace without a Home or Settings entry", () => {
    const html = renderToStaticMarkup(<SurfaceSwitcher surface="workspace" onNavigate={() => undefined} />);
    expect(html).not.toContain('data-testid="surface-tab-landing"');
    expect(html).toContain('data-testid="surface-tab-projects"');
    expect(html).toContain('data-testid="surface-tab-workspace"');
    expect(html).not.toContain('data-testid="surface-tab-settings"');
    expect((html.match(/data-testid="surface-tab-/g) ?? [])).toHaveLength(2);
    expect(html).toMatch(/data-testid="surface-tab-workspace"[^>]*aria-pressed="true"/);
  });
});

describe("keyboard shortcuts", () => {
  function Shortcuts({ log }: { log: string[] }): null {
    useKeyboardShortcuts({
      onPalette: () => log.push("palette"),
      onToggleSidebar: () => log.push("sidebar"),
      onToggleBottomPanel: () => log.push("bottom"),
    });
    return null;
  }

  function press(key: string, modifiers: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}): void {
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          ctrlKey: modifiers.ctrl ?? false,
          metaKey: modifiers.meta ?? false,
          shiftKey: modifiers.shift ?? false,
          altKey: modifiers.alt ?? false,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  it("fires the palette, the sidebar and the bottom panel chords", () => {
    const log: string[] = [];
    mount(<Shortcuts log={log} />);
    press("k", { ctrl: true });
    press("k", { meta: true });
    press("p", { ctrl: true, shift: true });
    press("b", { ctrl: true });
    press("j", { meta: true });
    expect(log).toEqual(["palette", "palette", "palette", "sidebar", "bottom"]);
  });

  it("leaves unmodified keys and chords it does not own alone", () => {
    const log: string[] = [];
    mount(<Shortcuts log={log} />);
    press("k");
    press("b");
    press("j", { shift: true });
    press("a", { ctrl: true });
    press("k", { alt: true });
    expect(log).toEqual([]);
  });
});
