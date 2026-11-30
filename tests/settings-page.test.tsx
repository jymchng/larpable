// @vitest-environment jsdom
/**
 * The settings page: the categories exist, the theme and layout are settable, the
 * provider and preview bodies are the same components the popover uses, and the security
 * note stays honest about the limitation the UI did not fix.
 */

import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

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
    environmentSummary: "Linux: Ready | CPUs: 2",
    version: "9.9.9",
    ...overrides,
  };
}

describe("SettingsPage", () => {
  it("has the PRD's sections, with the provider body intact", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).toContain('data-testid="settings-section-general"');
    expect(html).toContain('data-testid="settings-section-provider"');
    expect(html).toContain('data-testid="settings-section-environment"');
    expect(html).toContain('data-testid="settings-section-advanced"');
    // The provider body is the same panel the popover holds: same testids, same note.
    expect(html).toContain('data-testid="settings-panel"');
    expect(html).toContain('data-testid="settings-provider-default"');
    expect(html).toContain('data-testid="settings-model"');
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

  it("names the environment's facts and the boot duration when it has them", () => {
    const html = renderToStaticMarkup(
      <SettingsPage {...pageProps({ environmentSummary: "Linux: Ready | CPUs: 2", bootDurationMs: 4200 })} />,
    );
    expect(html).toContain("Linux: Ready");
    expect(html).toContain("4.2 s");
  });
});
