// @vitest-environment jsdom
/**
 * The settings page: the canonical sections, the theme and layout are settable, the
 * provider and preview bodies are the same single implementation, sections deep-link,
 * the machine's facts are *not* here (System Status owns them, and the page links to it),
 * and the security note stays honest about the limitation the UI did not fix.
 */

// @vitest-environment jsdom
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

  it("keeps tool descriptions visible in the compact mobile tool cards", () => {
    const tool = {
      name: "read_file",
      description: "Read project files on this device and return their complete contents, including nested files and long descriptions that must wrap without clipping on narrow screens.",
    };
    const html = renderToStaticMarkup(
      <SettingsPage {...pageProps({ toolOptions: [tool], selectedTools: [], onToolsChange: () => undefined })} />,
    );
    const card = html.match(/<label[^>]*title="Read project files on this device and return their complete contents, including nested files and long descriptions that must wrap without clipping on narrow screens\."[^>]*>(.*?)<\/label>/)?.[1];
    expect(card).toBeDefined();
    expect(card).toContain("Read project files on this device");
    const descriptionMarkup = card.match(/<span data-testid="settings-tool-description"[^>]*>.*?<\/span>/)?.[0];
    expect(descriptionMarkup).toMatch(/whitespace-normal break-words/);
    expect(descriptionMarkup).toMatch(/sm:line-clamp-2/);
    expect(descriptionMarkup).not.toMatch(/(?<!sm:)line-clamp-2/);
  });

  it("puts per-session tool toggles under the AI Harness subsection", () => {
    const tools = [{ name: "read_file", description: "Read project files" }, { name: "write_file", description: "Write project files" }];
    let selected = ["read_file"];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: selected, onToolsChange: (next) => { selected = next; } })} />);
    expect(container!.querySelector('[data-testid="settings-harness-tools"]')?.textContent).toContain("Harness");
    const write = Array.from(container!.querySelectorAll('input[type="checkbox"]')).find((input) => (input as HTMLInputElement).parentElement?.textContent?.includes("write_file")) as HTMLInputElement;
    expect(write.checked).toBe(false);
    expect(container!.querySelector('[data-testid="settings-tools-count"]')?.textContent).toContain("1 of 2 enabled");
    expect(write.getAttribute("aria-label")).toBe("write_file: Write project files");
    act(() => write.click());
    expect(selected).toEqual(["read_file", "write_file"]);
    act(() => root!.render(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: selected, onToolsChange: (next) => { selected = next; } })} />));
    expect(container!.querySelector('[data-testid="settings-tools-count"]')?.textContent).toContain("2 of 2 enabled");
  });

  it("groups tools into scannable categories and exposes enabled states as accessible switches", () => {
    const tools = [
      { name: "read_file", description: "Read files" },
      { name: "write_file", description: "Write files" },
      { name: "run_command", description: "Run a command" },
      { name: "custom_action", description: "Other action" },
    ];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: ["read_file"], onToolsChange: () => undefined })} />);
    expect(container!.querySelector('[data-testid="settings-tool-category-read-inspect"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="settings-tool-category-file-operations"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="settings-tool-category-terminal"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="settings-tool-category-other-tools"]')).not.toBeNull();
    const read = container!.querySelector<HTMLInputElement>('[role="switch"][aria-label="read_file: Read files"]')!;
    const write = container!.querySelector<HTMLInputElement>('[role="switch"][aria-label="write_file: Write files"]')!;
    expect(read.checked).toBe(true);
    expect(write.checked).toBe(false);
    expect(read.parentElement?.textContent).toContain("Enabled");
    expect(write.parentElement?.textContent).toContain("Disabled");
  });

  it("keeps labels uniquely associated when tool names sanitize to the same id", () => {
    const tools = [{ name: "custom.action", description: "First action" }, { name: "custom/action", description: "Second action" }];
    let selected: string[] = [];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: selected, onToolsChange: (next) => { selected = next; } })} />);
    const inputs = Array.from(container!.querySelectorAll<HTMLInputElement>('input[role="switch"]'));
    expect(new Set(inputs.map((input) => input.id)).size).toBe(2);
    expect(inputs.map((input) => input.labels?.[0]?.getAttribute("title"))).toEqual(["First action", "Second action"]);
    act(() => inputs[1]!.labels![0]!.click());
    expect(selected).toEqual(["custom/action"]);
  });

  it("explains when tool management is unavailable", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).toContain('data-testid="settings-tools-unavailable"');
    expect(html).toContain("start or connect a project session");
  });

  it("does not render browser diagnostics in Settings", () => {
    const html = renderToStaticMarkup(
      <SettingsPage
        {...pageProps({
          diagnostics: undefined,
        })}
      />,
    );
    expect(html).not.toContain('data-testid="environment-verdict"');
    expect(html).not.toContain('data-testid="requirements-summary"');
    expect(html).not.toContain('data-testid="requirements-status"');
    expect(html).not.toContain("WebAssembly JSPI");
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

  it("does not render a duplicate machine diagnostics panel without the system diagnostics input", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).not.toContain('data-testid="settings-section-diagnostics"');
    expect(html).not.toContain('data-testid="environment-verdict"');
    expect(html).not.toContain('data-testid="requirements-status"');
  });
});
