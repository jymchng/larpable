/**
 * The phone layout, asserted where it can be: in the markup a browser receives, and in the
 * stylesheet that does the hiding.
 *
 * There is no DOM in this suite (every UI test here renders with `renderToStaticMarkup`), so the
 * division of labour is deliberate — and it matches where the decision actually lives:
 *
 * - **Markup**: `data-stage` on the panes' container, `data-pane` on each pane, two switcher
 *   buttons with `aria-pressed` and `aria-controls`, and 44 px target classes on the controls'
 *   shared component. Both panes are always present, because a streaming reply must survive the
 *   user looking at the preview, and because the desktop layout needs them.
 * - **Stylesheet**: the `@media (max-width: 1023.98px)` block that turns `data-stage` into
 *   `display: none`, the safe-area tokens, the iOS text-size guard, and the overscroll reset.
 * - **Browser**: `scripts/mobile-acceptance.ts` (`bun run acceptance:mobile`) — real presses at
 *   390 x 844 and 844 x 390, real rectangles for the targets, real `scrollWidth <= clientWidth`.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { INITIAL_ENVIRONMENT, statusLabel } from "../src/env/status";
import { evaluateSupport } from "../src/env/support";
import type { LlmSettings } from "../src/llm/settings";
import { ChatPanel } from "../src/ui/chat-panel";
import { Dashboard } from "../src/ui/dashboard";
import { EnvironmentPanel } from "../src/ui/environment-panel";
import { initialChat } from "../src/ui/chat";
import { WorkspaceBottomNav } from "../src/ui/workspace-nav";
import { StatusFacts } from "../src/ui/status-bar-view";
import type { HandsetFacts } from "../src/ui/mobile";
import { TOUCH_TARGET_BLOCK, TOUCH_TARGET_ICON, TOUCH_TARGET_MIN_PX } from "../src/ui/touch";
import { NO_TERMINAL } from "../src/ui/terminal-connection";

const root = resolve(import.meta.dirname, "..");
const globals = readFileSync(resolve(root, "src/ui/globals.css"), "utf8");
const indexHtml = readFileSync(resolve(root, "index.html"), "utf8");

const supported = evaluateSupport({
  crossOriginIsolated: true,
  jspi: true,
  sharedArrayBuffer: true,
});
const noJspi = evaluateSupport({ crossOriginIsolated: true, jspi: false, sharedArrayBuffer: true });

const settings: LlmSettings = { provider: "demo", model: "demo", apiKey: "" };
void settings;

/** A complete, valid status input: the bar derives six segments from it and one of them has to
 *  be able to fail, so the shape is the real one rather than a placeholder. */
const STATUS_INPUT = {
  environment: INITIAL_ENVIRONMENT,
  project: { name: null, root: "/workspace" },
  build: { kind: "failed", summary: "TS2307: cannot find module" },
  netlify: { kind: "ok" },
  preview: { kind: "idle" },
  terminal: NO_TERMINAL,
} as const;

function dashboard(overrides: { stage?: "agent" | "preview"; preview?: boolean; previewReady?: boolean } = {}): string {
  return renderToStaticMarkup(
    <Dashboard
      version="9.9.9"
      support={supported}
      environment={INITIAL_ENVIRONMENT}
      onOpenSidebar={() => undefined}
      chat={
        <ChatPanel
          state={initialChat()}
          onSend={() => undefined}
          onStop={() => undefined}
          unavailableReason="Boot the Linux environment before asking the agent to build anything."
        />
      }
      {...(overrides.preview === true ? { preview: <div data-testid="preview-slot" /> } : {})}
      {...(overrides.previewReady === undefined ? {} : { previewReady: overrides.previewReady })}
      {...(overrides.stage === undefined ? {} : { initialStage: overrides.stage })}
    />,
  );
}

describe("the phone opens on one surface, with a bottom bar to switch it", () => {
  it("renders the panes and marks which stage is showing", () => {
    const html = dashboard();

    expect(html).toContain('data-testid="main-panes"');
    expect(html).toContain('data-stage="agent"');
    expect(html).toContain('data-pane="agent"');
    expect(html).toContain('data-pane="preview"');
    expect(html).toContain('id="agent-pane"');
    expect(html).toContain('id="preview-pane"');
  });

  it("keeps the other panes mounted, so a run keeps streaming while the preview is read", () => {
    // The CSS hides them; React does not unmount them. A conditional render would throw
    // away the chat's scroll position, the terminal's shell and any reply still arriving.
    expect(dashboard({ stage: "preview" })).toContain('data-testid="agent-pane"');
    expect(dashboard({ stage: "agent", preview: true })).toContain('data-testid="preview-slot"');
    expect(dashboard({ stage: "preview", preview: true })).toContain('data-testid="preview-slot"');
  });

  it("opens on the stage a link asked for", () => {
    expect(dashboard({ stage: "preview" })).toContain('data-stage="preview"');
    expect(dashboard({ stage: "agent" })).toContain('data-stage="agent"');
  });

  it("offers four pressed items in a bottom nav that control the panes", () => {
    const html = dashboard();

    expect(html).toContain('data-testid="workspace-bottom-nav"');
    // Use the theme background token, not the always-light card surface.
    expect(html).toContain("bg-background/95");
    expect(html).not.toContain("bg-card/70");
    expect(html).toContain('aria-label="Workspace sections"');
    expect(html).toContain('data-testid="nav-tab-agent"');
    expect(html).toContain('data-testid="nav-tab-preview"');
    expect(html).toContain('data-testid="nav-tab-files"');
    expect(html).toContain('data-testid="nav-tab-tools"');
    // Pressed and unpressed, announced, pointing at a real element.
    expect(html).toMatch(/data-testid="nav-tab-agent"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-testid="nav-tab-preview"[^>]*aria-pressed="false"/);
    expect(html).toContain('aria-controls="agent-pane"');
    expect(html).toContain('aria-controls="preview-pane"');
    expect(html).toContain('aria-controls="inspector-pane"');
    // The stage is visible in the markup, not only in the stylesheet.
    expect(html).toContain('data-selected="true"');
  });

  it("swaps which item is pressed when the stage changes", () => {
    const html = dashboard({ stage: "preview" });

    expect(html).toMatch(/data-testid="nav-tab-preview"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-testid="nav-tab-agent"[^>]*aria-pressed="false"/);
  });

  it("puts the bar at the bottom of the shell, out of the desktop layout", () => {
    const html = renderToStaticMarkup(
      <WorkspaceBottomNav stage="agent" onChange={() => undefined} />,
    );

    expect(html).toContain("lg:hidden");
    // Each item is a 44 px (min-h-11) touch target inside the floating, rounded pill.
    expect(html.split("min-h-11").length - 1).toBe(4);
    expect(html).toContain("rounded-full");
    // The home indicator's inset is spent inside the bar, not under it.
    expect(html).toContain("pb-[max(0.75rem,var(--safe-bottom))]");
  });

  it("advertises a published build on the Preview item without jumping panes", () => {
    const quiet = dashboard();
    expect(quiet).not.toContain('data-testid="nav-preview-ready"');

    const ready = dashboard({ previewReady: true });
    expect(ready).toContain('data-testid="nav-preview-ready"');
    expect(ready).toContain('aria-label="A build is published and ready to look at"');
    // Still on the agent stage: the dot exists so the app does *not* move under the user.
    expect(ready).toContain('data-stage="agent"');
  });

  it("drops the duplicate pane headings on a phone, keeping them for a screen reader", () => {
    const html = dashboard();

    // The bottom bar already names the visible surface; the `<h2>` returns at `lg`.
    expect(html).toMatch(/id="agent-heading"[^>]*class="[^"]*hidden[^"]*lg:block/);
    expect(html).toMatch(/id="preview-heading"[^>]*class="[^"]*hidden[^"]*lg:(block|flex)/);
    // `aria-labelledby` may point at hidden content, so the pane keeps its name.
    expect(html).toContain('aria-labelledby="agent-heading"');
    expect(html).toContain('aria-labelledby="preview-heading"');
  });

  it("keeps the conversation and the terminal in one parent, named for the stylesheet", () => {
    const html = renderToStaticMarkup(
      <Dashboard
        version="9.9.9"
        support={supported}
        environment={INITIAL_ENVIRONMENT}
        chat={<div data-testid="chat-slot" />}
        terminal={<div data-testid="terminal-slot" />}
      />,
    );

    // The terminal cannot move between DOM parents (a live pty tears down); the phone's
    // focused stages hide one region instead.
    expect(html).toContain('data-region="chat"');
    expect(html).toContain('data-region="terminal"');
    expect(html).toContain('data-testid="terminal-slot"');
  });

  it("carries the mobile chrome: sidebar toggle and the Larpable home link, without overflow actions", () => {
    const html = dashboard();

    expect(html).toContain('data-testid="workspace-menu-toggle"');
    expect(html).toContain('data-testid="workspace-home-link"');
    expect(html).toMatch(/data-testid="workspace-home-link"[^>]*href="\/"|href="\/"[^>]*data-testid="workspace-home-link"/);
    expect(html).not.toContain('data-testid="project-selector"');
    expect(html).not.toContain('data-testid="workspace-overflow-toggle"');
    expect(html).not.toContain('data-testid="overflow-open-settings"');
    expect(html).not.toContain('data-testid="overflow-reload-preview"');
    expect(html).not.toContain('data-testid="overflow-toggle-theme"');
  });

  it("renders the Tools screen the fourth bar slot opens", () => {
    const html = dashboard();

    expect(html).toContain('data-testid="tools-menu-pane"');
    expect(html).toContain('data-testid="tools-terminal"');
    expect(html).toContain('data-testid="tools-changes"');
    expect(html).toContain('data-testid="tools-build"');
    expect(html).not.toContain('data-testid="tools-status"');
  });
});

describe("the stylesheet that does the hiding", () => {
  it("hides the panes the stage is not showing, below the laptop breakpoint only", () => {
    expect(globals).toContain("@media (max-width: 1023.98px)");
    // Allow-list entries: each stage names the pane it shows, and the rest go away.
    expect(globals).toContain('[data-stage="preview"] > [data-pane]:not([data-pane="preview"])');
    expect(globals).toContain('[data-stage="files"] > [data-pane]:not([data-pane="inspector"])');
    expect(globals).toContain('[data-stage="terminal"] > [data-pane]:not([data-pane="agent"])');
    expect(globals).toContain('[data-stage="tools"][data-tools-view="menu"]');
    expect(globals).toContain("display: none");
  });

  it("keeps the terminal in its parent and hides only the region the stage is not showing", () => {
    // The pty rule: the element never moves between DOM parents.
    expect(globals).toContain('[data-stage="agent"] [data-region="terminal"]');
    expect(globals).toContain('[data-stage="terminal"] [data-region="chat"]');
  });

  it("publishes the safe-area insets as tokens, with a 0px fallback", () => {
    for (const edge of ["top", "bottom", "left", "right"]) {
      expect(globals).toContain(`--safe-${edge}: env(safe-area-inset-${edge}, 0px);`);
    }
    // The shell actually spends them at the edges that matter: the workspace header keeps
    // the notch clear at the top, the app shell's header spends the notch inside itself, and
    // the bottom navigation spends the home indicator's inset inside itself (so a bar row
    // never sits under it).
    const shell = readFileSync(resolve(root, "src/ui/dashboard.tsx"), "utf8");
    expect(shell).toContain("pt-[max(0.35rem,var(--safe-top))]");
    const appShell = readFileSync(resolve(root, "src/ui/app-shell.tsx"), "utf8");
    expect(appShell).toContain("pt-[var(--safe-top)]");
    const nav = readFileSync(resolve(root, "src/ui/workspace-nav.tsx"), "utf8");
    expect(nav).toContain("pb-[max(0.75rem,var(--safe-bottom))]");
  });

  it("stops iOS inflating text and stops the page rubber-banding under the VM", () => {
    expect(globals).toContain("-webkit-text-size-adjust: 100%");
    expect(globals).toContain("text-size-adjust: 100%");
    expect(globals).toContain("overscroll-behavior: none");
    expect(globals).toContain("-webkit-tap-highlight-color: transparent");
  });

  it("asks the browser for the whole screen, notch included", () => {
    expect(indexHtml).toContain("viewport-fit=cover");
    expect(indexHtml).toContain("width=device-width");
    expect(indexHtml).toContain("interactive-widget=resizes-content");
    // The phone's own chrome is painted in the app's background colour.
    expect(indexHtml).toContain('name="theme-color"');
  });
});

describe("what a phone sees inside the panes", () => {
  it("gives the prompt box 16 px text, so iOS does not zoom the app when it is focused", () => {
    const html = renderToStaticMarkup(
      <ChatPanel
        state={initialChat()}
        onSend={() => undefined}
        onStop={() => undefined}
        unavailableReason={null}
      />,
    );

    // 16 px below `lg` (a landscape phone is wider than `sm`) and on any coarse pointer; the
    // compact 12.5 px is the desktop's.
    expect(html).toContain("max-lg:text-base");
    expect(html).toContain("pointer-coarse:text-base");
    expect(html).toContain("text-[12.5px]");
    // The placeholder is smaller than typed text; only the pseudo-element shrinks, so the
    // field itself keeps its 16 px (iOS zooms on the field's font-size, not the hint's).
    expect(html).toContain("max-lg:placeholder:text-[13px]");
    expect(html).toContain("pointer-coarse:placeholder:text-[13px]");
    expect(html).toContain("placeholder:text-[11.5px]");
    // Enter on a phone's keyboard inserts a newline; explicit Arrow action sends.
    expect(html.toLowerCase()).toContain('enterkeyhint="enter"');
    expect(html).toContain("min-h-[38px]");
  });

  it("shows every status label on its own row, so nothing has to collapse to fit 390 px", () => {
    const html = renderToStaticMarkup(
      <StatusFacts
        input={{
          ...STATUS_INPUT,
          environment: { ...INITIAL_ENVIRONMENT, status: "ready" },
        }}
      />,
    );

    // This was a horizontal bar that hid its words behind `hidden sm:inline`; as a list inside
    // the popover the labels are the point, so every one of the seven is painted at every width.
    expect(html).not.toContain("hidden sm:inline");
    expect(html.match(/<dt /g)).toHaveLength(7);
    expect(html).toContain(statusLabel("ready"));
    // A long value truncates inside its own column instead of widening the surface.
    expect(html).toContain("truncate");
    expect(html).toContain("min-w-0");
  });
});

describe("the handset notes in the boot card", () => {
  const iphone: HandsetFacts = {
    width: 390,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
    deviceMemoryGb: null,
    coarsePointer: true,
  };

  function panel(support: typeof supported, handset?: HandsetFacts): string {
    return renderToStaticMarkup(
      <EnvironmentPanel
        support={support}
        snapshot={INITIAL_ENVIRONMENT}
        stage={null}
        busy={false}
        selfTest={null}
        selfTestBusy={false}
        error={null}
        onBoot={() => undefined}
        onSelfTest={() => undefined}
        onShutdown={() => undefined}
        {...(handset === undefined ? {} : { handset })}
      />,
    );
  }

  it("shows nothing extra when the caller does not know the device", () => {
    expect(panel(noJspi)).not.toContain('data-testid="handset-notes"');
    expect(panel(supported)).not.toContain('data-testid="handset-notes"');
  });

  it("explains a phone failure in the phone's own terms, and says nothing is lost", () => {
    const html = panel(noJspi, iphone);

    expect(html).toContain('data-testid="handset-notes"');
    expect(html).toContain("every browser is Safari under the hood");
    expect(html).toContain("Nothing you have built is lost");
    expect(html).toContain('data-tone="warn"');
    // The support problems are still listed below it: the notes are an addition, not a filter.
    expect(html).toContain('data-testid="support-problems"');
  });

  it("asks a phone that can boot to keep the tab in front", () => {
    const html = panel(supported, iphone);

    expect(html).toContain('data-testid="handset-notes"');
    expect(html).toContain("suspends a backgrounded tab");
    expect(html).toContain('data-tone="info"');
  });

  it("keeps each note on the panel's own inset, not one step wider", () => {
    // The notes live in the densest surface in the app (the debug popover), where a `p-2` row is
    // the one gutter a size larger than every neighbour it sits among; it was tightened to the
    // `p-1.5` the rest of the panel uses. The phone-only rows cannot be reached by the browser
    // audit (`scripts/spacing-evidence.ts` measures a desktop page), so the class is pinned here
    // instead: this fails if the row drifts back to a wider step.
    const html = panel(noJspi, iphone);

    expect(html).toContain("gap-1.5 rounded-md border border-warning/30 bg-warning/10 p-1.5");
    expect(html).not.toContain("bg-warning/10 p-2");
  });

  it("does not repeat the desktop advice on a phone", () => {
    // The support report's own sentence says "Chrome/Edge 137+ … Safari 27+", which on iOS is
    // the wrong instruction; the note corrects it, and both are visible together.
    const html = panel(noJspi, iphone);
    expect(html).toContain("Chrome/Edge 137+");
    expect(html).toContain("Updating iOS is the only fix on this device");
  });
});

describe("the touch floor the components apply", () => {
  it("gives icon buttons 44 px below the laptop breakpoint", () => {
    const source = readFileSync(resolve(root, "src/ui/components/icon-button.tsx"), "utf8");
    expect(source).toContain("TOUCH_TARGET_ICON");
    expect(source).toContain("size-8");
    expect(TOUCH_TARGET_ICON).toBe("max-lg:size-9 tap-target");
    expect(TOUCH_TARGET_MIN_PX).toBe(44);
  });

  it("gives every button a 44 px hit box on a phone without painting one", () => {
    const source = readFileSync(resolve(root, "src/ui/components/button.tsx"), "utf8");
    // The base no longer forces a phone height: that `max-lg:min-h-11` is what made every row of
    // controls 44 px of ink and every mobile toolbar look inflated. The icon size keeps the hit
    // box by pairing a 36 px square with `tap-target`, and worded buttons take
    // `TOUCH_TARGET_BLOCK` where they are used.
    expect(source).not.toContain("max-lg:min-h-11");
    expect(source).toContain("size-8 max-lg:size-9 tap-target");
    expect(TOUCH_TARGET_ICON).toContain("tap-target");
    expect(TOUCH_TARGET_BLOCK).toContain("tap-target");
    const styles = readFileSync(resolve(root, "src/ui/globals.css"), "utf8");
    expect(styles).toContain("@utility tap-target {\n  position: relative;\n  /* Keep the control's own box above nearby text when expanded hit regions overlap. */\n  z-index: 1;");
  });
});
