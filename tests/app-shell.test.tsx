// @vitest-environment jsdom
/**
 * The shell and the keyboard shortcuts: surfaces switch without losing the panes, and
 * the three global chords fire their actions.
 */

import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { AppShell, SurfaceSwitcher } from "../src/ui/app-shell";
import { useKeyboardShortcuts } from "../src/ui/use-shortcuts";
import { useState } from "react";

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
  function shell(surface: string, onNavigate: (surface: "landing" | "workspace" | "settings") => void) {
    return (
      <AppShell
        surface={surface as "landing"}
        onNavigate={onNavigate}
        sidebar={<nav data-testid="sidebar-probe" />}
        landing={<div>landing-body</div>}
        workspace={<div>workspace-body</div>}
        settings={<div>settings-body</div>}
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
    expect(html).toContain("settings-body");
  });

  it("keeps every pane mounted when the surface switches, and hides the outgoing one", () => {
    let surface: "landing" | "workspace" | "settings" = "landing";
    function Shell() {
      const [current, setCurrent] = useState(surface);
      return shell(current, setCurrent);
    }
    mount(<Shell />);
    expect(container!.querySelector('[data-surface="landing"]')).not.toBeNull();
    act(() => {
      (container!.querySelector('[data-testid="surface-tab-settings"]') as HTMLButtonElement).click();
    });
    // The attribute moved; the bodies are still there.
    expect(container!.querySelector('[data-surface="settings"]')).not.toBeNull();
    expect(container!.textContent).toContain("landing-body");
    expect(container!.textContent).toContain("workspace-body");
    expect(container!.textContent).toContain("settings-body");
    surface = "settings";
  });

  it("shows the phone's surface switcher with three pressed buttons", () => {
    const html = renderToStaticMarkup(<SurfaceSwitcher surface="workspace" onNavigate={() => undefined} />);
    expect(html).toContain('data-testid="surface-tab-landing"');
    expect(html).toContain('data-testid="surface-tab-workspace"');
    expect(html).toContain('data-testid="surface-tab-settings"');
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
