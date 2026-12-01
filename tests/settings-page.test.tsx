// @vitest-environment jsdom
/**
 * The settings page: the canonical sections, the theme and layout are settable, the
 * provider and preview bodies are the same single implementation, sections deep-link,
 * the machine's facts are *not* here (System Status owns them, and the page links to it),
 * and the security note stays honest about the limitation the UI did not fix.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { INITIAL_ENVIRONMENT } from "../src/env/status";
import { evaluateSupport } from "../src/env/support";
import { SettingsPage } from "../src/ui/settings-page";
import { defaultSettings } from "../src/llm/settings";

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

function pageProps(overrides: Partial<Parameters<typeof SettingsPage>[0]> = {}) {
  return {
    settings: defaultSettings(),
    onSettingsChange: () => undefined,
    theme: "dark" as const,
    onThemeChange: () => undefined,
    preset: "balanced" as const,
    onPresetChange: () => undefined,
    version: "9.9.9",
    ...overrides,
  };
}

describe("SettingsPage", () => {
  it("has the canonical sections, with the one provider body intact", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).toContain('data-testid="settings-section-general"');
    expect(html).toContain('data-testid="settings-section-provider"');
    expect(html).toContain('data-testid="settings-section-advanced"');
    // The provider body is the one implementation: same testids, same note.
    expect(html).toContain('data-testid="settings-panel"');
    expect(html).toContain('data-testid="settings-provider-default"');
    expect(html).toContain('data-testid="settings-model"');
    // Machine facts are not settings — the environment card is gone from this page.
    expect(html).not.toContain('data-testid="settings-section-environment"');
    expect(html).not.toContain('data-testid="environment-panel"');
    expect(html).not.toContain('data-testid="settings-section-status"');
    expect(html).not.toContain('data-testid="settings-open-system-status"');
  });

  it("renders live environment and browser requirements only when diagnostics are supplied", () => {
    const basic = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(basic).not.toContain('data-testid="settings-section-diagnostics"');

    const html = renderToStaticMarkup(
      <SettingsPage
        {...pageProps({
          environment: {
            ...INITIAL_ENVIRONMENT,
            status: "ready",
            distro: "debian",
            runtime: "node (guest shim)",
            cpus: 2,
            memoryMiB: 1024,
          },
          support: evaluateSupport({ jspi: false, crossOriginIsolated: true, sharedArrayBuffer: true }),
        })}
      />,
    );
    expect(html).toContain('data-testid="settings-section-diagnostics"');
    expect(html).toContain("Linux: Ready | Distro: debian | Runtime: node (guest shim) | CPUs: 2 | Memory: 1024 MiB");
    expect(html).toContain('data-testid="requirements-status"');
    expect(html).toContain("2/3 met");
    expect(html).toContain("WebAssembly JSPI");
    expect(html).toContain('data-testid="app-version"');
    expect(html).toContain("v9.9.9");
  });

  it("marks the section a deep link named, and carries each section's DOM id", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps({ section: "ai" })} />);
    expect(html).toContain('id="settings-section-ai"');
    expect(html).toMatch(/data-testid="settings-section-provider"[^\n]*class="[^"]*ring-primary/);
    const plain = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(plain).not.toMatch(/ring-primary/);
  });

  it("embeds the preview fields when there is a machine to point at", () => {
    const preview = {
      settings: { port: 5173, buildDirectory: "dist", prod: false },
      draft: { port: "5173", buildDirectory: "dist" },
      setPort: () => undefined,
      setBuildDirectory: () => undefined,
      setProd: () => undefined,
      problem: null,
    };
    const html = renderToStaticMarkup(<SettingsPage {...pageProps({ preview })} />);
    expect(html).toContain('data-testid="settings-section-preview"');
    expect(html).toContain('data-testid="settings-port"');
    expect(html).toContain('data-testid="settings-build-directory"');
    expect(html).toContain('data-testid="settings-prod"');
  });

  it("sets the theme and the layout from a press", () => {
    const events: string[] = [];
    mount(
      <SettingsPage
        {...pageProps({
          onThemeChange: (theme) => events.push(`theme:${theme}`),
          onPresetChange: (preset) => events.push(`preset:${preset}`),
        })}
      />,
    );
    act(() => {
      (container!.querySelector('[data-testid="settings-theme-light"]') as HTMLButtonElement).click();
    });
    act(() => {
      (container!.querySelector('[data-testid="settings-preset-developer"]') as HTMLButtonElement).click();
    });
    expect(events).toEqual(["theme:light", "preset:developer"]);
  });

  it("keeps the security note honest about the localStorage limitation", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).toContain("still open");
    expect(html).toContain("docs/security.md");
  });

  it("keeps machine diagnostics within Settings instead of linking to a standalone page", () => {
    const html = renderToStaticMarkup(
      <SettingsPage
        {...pageProps({
          environment: { ...INITIAL_ENVIRONMENT, status: "ready", distro: "debian" },
          support: evaluateSupport({ jspi: true, crossOriginIsolated: true, sharedArrayBuffer: true }),
        })}
      />,
    );
    expect(html).toContain('data-testid="settings-section-diagnostics"');
    expect(html).toContain('data-testid="environment-verdict"');
    expect(html).toContain('data-testid="requirements-status"');
    expect(html).not.toContain("System Status page");
    expect(html).not.toContain('data-testid="settings-open-system-status"');
  });
});
