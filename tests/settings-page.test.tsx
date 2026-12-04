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

import { LEGACY_SETTINGS_COLLAPSED_STORAGE_KEY, SETTINGS_EXPANDED_STORAGE_KEY, SettingsPage, parseExpandedSections } from "../src/ui/settings-page";
import { defaultSettings } from "../src/llm/settings";
import {
  DEFAULT_EDITOR_PREFERENCES,
  EDITOR_FONT_SIZES,
  EDITOR_PREFERENCES_STORAGE_KEY,
  EDITOR_TAB_SIZES,
  type EditorPreferences,
} from "../src/ui/editor-preferences";
import { DEFAULT_MAX_CONCURRENT, MAX_CONCURRENT_LIMIT } from "../src/agent/orchestration";
import type { SubagentPreferences } from "../src/ui/preferences";
import {
  DEFAULT_TERMINAL_FONT_SIZE,
  TERMINAL_FONT_SIZES,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
  setTerminalFontSize,
} from "../src/ui/terminal-preferences";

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
  window.localStorage.clear();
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
    expect(write.getAttribute("aria-label")).toBe("Write file: Write project files");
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
    const read = container!.querySelector<HTMLInputElement>('[role="switch"][aria-label="Read file: Read files"]')!;
    const write = container!.querySelector<HTMLInputElement>('[role="switch"][aria-label="Write file: Write files"]')!;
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

describe("SettingsPage: friendly tool names", () => {
  it("shows the friendly name as the label and keeps the raw id visible as secondary text", () => {
    const tools = [
      { name: "read_file", description: "Read files" },
      { name: "execute_command", description: "Run a command" },
      { name: "fetchRemoteURL", description: "Unknown tool" },
    ];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: ["read_file"], onToolsChange: () => undefined })} />);
    const names = Array.from(container!.querySelectorAll('[data-testid="settings-tool-name"]')).map((node) => node.textContent);
    const ids = Array.from(container!.querySelectorAll('[data-testid="settings-tool-id"]')).map((node) => node.textContent);
    expect(names).toEqual(expect.arrayContaining(["Read file", "Run command", "Fetch remote URL"]));
    expect(ids).toEqual(expect.arrayContaining(["read_file", "execute_command", "fetchRemoteURL"]));
    // The primary label is in the UI font; only the raw id is monospace.
    expect(container!.querySelector('[data-testid="settings-tool-name"]')!.className).not.toContain("font-mono");
    expect(container!.querySelector('[data-testid="settings-tool-id"]')!.className).toContain("font-mono");
    expect(container!.querySelector('[role="switch"][aria-label="Run command: Run a command"]')).not.toBeNull();
  });

  it("still stores raw tool ids when a friendly-named switch is toggled", () => {
    const tools = [{ name: "execute_command", description: "Run a command" }];
    let selected: string[] = [];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: selected, onToolsChange: (next) => { selected = next; } })} />);
    act(() => container!.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    expect(selected).toEqual(["execute_command"]);
  });
});

describe("SettingsPage: the Agents section (PRD 09 §15)", () => {
  it("renders both §15 controls, reflecting the values it was given", () => {
    // Delegation is a setting the page has to draw, not a fact it can assume: PRD 09 §15 asks for
    // an Agents section with "Enable Subagents" and "Maximum Concurrent Subagents".
    const patches: Partial<SubagentPreferences>[] = [];
    mount(
      <SettingsPage
        {...pageProps({ agents: { preferences: { enabled: true, maxConcurrent: 3 }, onChange: (patch) => patches.push(patch) } })}
      />,
    );
    const toggle = container!.querySelector<HTMLInputElement>('[data-testid="settings-agents-enabled"]');
    const max = container!.querySelector<HTMLInputElement>('[data-testid="settings-agents-max"]');
    expect(toggle).not.toBeNull();
    expect(max).not.toBeNull();
    // The switch is drawn as a switch and reflects the value it was given.
    expect(toggle!.getAttribute("role")).toBe("switch");
    expect(toggle!.checked).toBe(true);
    expect(max!.value).toBe("3");
  });

  it("says so instead of drawing dead controls when the host cannot persist delegation", () => {
    // A control that writes nowhere would be a lie, exactly as the Editor section's own note says.
    const html = renderToStaticMarkup(<SettingsPage {...pageProps()} />);
    expect(html).toContain('data-testid="settings-agents-unavailable"');
    expect(html).not.toContain('data-testid="settings-agents-max"');
  });

  it("turning the switch off reports `enabled: false`, not just a falsy", () => {
    // The bug this guards: a click handler that sends `undefined`/`false` ambiguously, or a patch
    // merged with `||`, would leave the stored switch on. The payload must be an explicit boolean.
    const patches: Partial<SubagentPreferences>[] = [];
    mount(
      <SettingsPage
        {...pageProps({ agents: { preferences: { enabled: true, maxConcurrent: 3 }, onChange: (patch) => patches.push(patch) } })}
      />,
    );
    act(() => container!.querySelector<HTMLInputElement>('[data-testid="settings-agents-enabled"]')!.click());
    expect(patches).toEqual([{ enabled: false }]);
  });

  it("commits a typed limit on blur, through the gate's own clamping", () => {
    const patches: Partial<SubagentPreferences>[] = [];
    mount(
      <SettingsPage
        {...pageProps({ agents: { preferences: { enabled: true, maxConcurrent: 3 }, onChange: (patch) => patches.push(patch) } })}
      />,
    );
    const field = container!.querySelector<HTMLInputElement>('[data-testid="settings-agents-max"]')!;
    const type = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      act(() => {
        setter.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    // A value above §7's ceiling is clamped, not stored as typed.
    type("99");
    act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(patches.at(-1)).toEqual({ maxConcurrent: MAX_CONCURRENT_LIMIT });
    expect(field.value).toBe(String(MAX_CONCURRENT_LIMIT));
    // A non-number reverts to the value in force rather than storing nonsense.
    type("abc");
    act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(field.value).toBe(String(DEFAULT_MAX_CONCURRENT));
    // Typing the value already in force does not emit a redundant patch.
    const before = patches.length;
    type("3");
    act(() => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(patches.length).toBe(before);
  });

});

describe("SettingsPage: collapsible sections", () => {
  const toggle = (section: string) =>
    container!.querySelector<HTMLButtonElement>(`[data-testid="settings-section-toggle"][data-section="${section}"]`)!;
  const storedExpanded = () => parseExpandedSections(window.localStorage.getItem(SETTINGS_EXPANDED_STORAGE_KEY));

  it("renders every section as a collapsed disclosure by default", () => {
    mount(<SettingsPage {...pageProps()} />);
    const toggles = Array.from(container!.querySelectorAll<HTMLButtonElement>('[data-testid="settings-section-toggle"]'));
    expect(toggles.map((button) => button.dataset.section)).toEqual([
      "settings-section-general",
      "settings-section-editor",
      "settings-section-ai",
      "settings-section-agents",
      "settings-section-advanced",
    ]);
    for (const button of toggles) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
      const body = document.getElementById(button.getAttribute("aria-controls")!);
      expect(body).not.toBeNull();
      expect(body!.hidden).toBe(true);
      expect(button.closest("h2")).not.toBeNull();
    }
  });

  it("expands and collapses a section from its heading, keeping the section testid", () => {
    mount(<SettingsPage {...pageProps()} />);
    const button = toggle("settings-section-general");
    const body = document.getElementById(button.getAttribute("aria-controls")!)!;
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(container!.querySelector('[data-testid="settings-section-general"]')!.getAttribute("data-expanded")).toBe("true");
    act(() => button.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
  });

  it("remembers expanded sections across mounts", () => {
    mount(<SettingsPage {...pageProps()} />);
    act(() => toggle("settings-section-advanced").click());
    expect(storedExpanded()).toEqual(["settings-section-advanced"]);
    act(() => root!.unmount());
    container!.remove();
    mount(<SettingsPage {...pageProps()} />);
    expect(toggle("settings-section-advanced").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("settings-section-general").getAttribute("aria-expanded")).toBe("false");
  });

  it("ignores malformed stored state", () => {
    window.localStorage.setItem(SETTINGS_EXPANDED_STORAGE_KEY, "{not json");
    mount(<SettingsPage {...pageProps()} />);
    expect(toggle("settings-section-general").getAttribute("aria-expanded")).toBe("false");
    expect(parseExpandedSections(JSON.stringify({ a: 1 }))).toEqual([]);
    expect(parseExpandedSections(JSON.stringify(["x", 3, "", "x"]))).toEqual(["x"]);
  });

  it("ignores and removes the retired collapsed-sections record", () => {
    window.localStorage.setItem(LEGACY_SETTINGS_COLLAPSED_STORAGE_KEY, JSON.stringify(["settings-section-ai"]));
    mount(<SettingsPage {...pageProps()} />);
    expect(toggle("settings-section-ai").getAttribute("aria-expanded")).toBe("false");
    expect(toggle("settings-section-general").getAttribute("aria-expanded")).toBe("false");
    expect(window.localStorage.getItem(LEGACY_SETTINGS_COLLAPSED_STORAGE_KEY)).toBeNull();
  });

  it("auto-expands a collapsed section that a deep link highlights, without rewriting the preference", () => {
    mount(<SettingsPage {...pageProps({ section: "ai" })} />);
    expect(toggle("settings-section-ai").getAttribute("aria-expanded")).toBe("true");
    expect(toggle("settings-section-general").getAttribute("aria-expanded")).toBe("false");
    // The arrival does not rewrite what the user chose…
    expect(storedExpanded()).toEqual([]);
    // …and the user can still collapse it again.
    act(() => toggle("settings-section-ai").click());
    expect(toggle("settings-section-ai").getAttribute("aria-expanded")).toBe("false");
    expect(storedExpanded()).toEqual([]);
    // A later deep link to another collapsed section opens that one.
    act(() => root!.render(<SettingsPage {...pageProps({ section: "general" })} />));
    expect(toggle("settings-section-general").getAttribute("aria-expanded")).toBe("true");
  });

  it("server-renders a highlighted section expanded and the rest collapsed", () => {
    const html = renderToStaticMarkup(<SettingsPage {...pageProps({ section: "ai" })} />);
    expect(html).toMatch(/data-section="settings-section-ai" aria-expanded="true"/);
    expect(html).toMatch(/data-section="settings-section-general" aria-expanded="false"/);
  });

  it("makes each Harness tools category collapsible, collapsed by default, and remembers it", () => {
    const tools = [{ name: "read_file", description: "Read files" }, { name: "execute_command", description: "Run" }];
    mount(<SettingsPage {...pageProps({ toolOptions: tools, selectedTools: [], onToolsChange: () => undefined })} />);
    const categoryToggle = () =>
      container!.querySelector<HTMLButtonElement>('[data-testid="settings-tool-category-toggle"][data-section="tools:terminal"]')!;
    for (const button of Array.from(container!.querySelectorAll<HTMLButtonElement>('[data-testid="settings-tool-category-toggle"]'))) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
    }
    const body = document.getElementById(categoryToggle().getAttribute("aria-controls")!)!;
    expect(body.hidden).toBe(true);
    expect(body.textContent).toContain("Run command");
    act(() => categoryToggle().click());
    expect(categoryToggle().getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
    expect(storedExpanded()).toEqual(["tools:terminal"]);
  });
});

describe("SettingsPage: no horizontal scroll", () => {
  it("keeps the disclosure headings inside the page on a phone", () => {
    // The heading row is deliberately full-bleed inside a section (`-mx-1` plus
    // `w-[calc(100%+0.5rem)]`), which needs the section body's padding to bleed into. Below
    // `lg` that body is `max-lg:p-0`, so on a phone the row sat 4 px past the page on each
    // side and made the Settings sheet a horizontal scroller (374 against 370, moved by a
    // sideways gesture). The bleed is cancelled where there is no padding.
    mount(<SettingsPage {...pageProps()} />);
    const html = container!.innerHTML;
    const rows = [...container!.querySelectorAll("button.-mx-1")];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // Both halves of the contract: the desktop bleed stays, the phone bleed goes.
      expect(row.className).toContain("-mx-1");
      expect(row.className).toContain("w-[calc(100%+0.5rem)]");
      expect(row.className).toContain("max-lg:mx-0");
      expect(row.className).toContain("max-lg:w-full");
    }
    expect(html.length).toBeGreaterThan(0);
  });
});

describe("SettingsPage: the Editor section", () => {
  /** The editor prop Settings needs to render live controls rather than the fallback note. */
  function editorProp(overrides: Partial<Parameters<typeof SettingsPage>[0]["editor"]> = {}) {
    return {
      preferences: { ...DEFAULT_EDITOR_PREFERENCES },
      onChange: () => undefined,
      ...overrides,
    };
  }

  /** Sections are collapsed disclosures by default, so a test that reads controls must open one. */
  function expandEditor(): void {
    const toggle = container!.querySelector<HTMLButtonElement>(
      '[data-testid="settings-section-toggle"][data-section="settings-section-editor"]',
    );
    if (toggle === null) throw new Error("No Editor section toggle");
    act(() => {
      toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  function buttons(testId: string): HTMLButtonElement[] {
    return Array.from(container!.querySelectorAll<HTMLButtonElement>(`[data-testid="${testId}"]`));
  }

  it("offers exactly the values the parser accepts, with the current one pressed", () => {
    mount(
      <SettingsPage
        {...pageProps({
          editor: editorProp({ preferences: { ...DEFAULT_EDITOR_PREFERENCES, fontSize: 14, theme: "dark", tabSize: 4 } }),
        })}
      />,
    );
    expandEditor();
    const sizes = buttons("settings-editor-font-size");
    expect(sizes).toHaveLength(EDITOR_FONT_SIZES.length);
    expect(sizes.map((button) => button.dataset.size)).toEqual(EDITOR_FONT_SIZES.map(String));
    expect(sizes.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);
    expect(sizes.find((button) => button.getAttribute("aria-pressed") === "true")?.dataset.size).toBe("14");

    expect(buttons("settings-editor-tab-size").map((button) => button.dataset.size)).toEqual(EDITOR_TAB_SIZES.map(String));
    expect(buttons("settings-editor-theme").map((button) => button.dataset.value)).toEqual(["auto", "light", "dark"]);
    expect(buttons("settings-editor-theme").find((button) => button.getAttribute("aria-pressed") === "true")?.dataset.value).toBe("dark");
  });

  it("emits the patch a click asks for", () => {
    const patches: Partial<EditorPreferences>[] = [];
    mount(<SettingsPage {...pageProps({ editor: editorProp({ onChange: (patch) => patches.push(patch) }) })} />);
    expandEditor();

    // The buttons are the only way a preference is set, so this is the contract that matters.
    const size = buttons("settings-editor-font-size").find((button) => button.dataset.size === "18");
    act(() => {
      size!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(patches).toEqual([{ fontSize: 18 }]);

    const tab = buttons("settings-editor-tab-size").find((button) => button.dataset.size === "8");
    act(() => {
      tab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(patches).toEqual([{ fontSize: 18 }, { tabSize: 8 }]);
  });

  it("says so in one sentence when there is no editor to configure", () => {
    mount(<SettingsPage {...pageProps()} />);
    expandEditor();
    expect(container!.querySelector('[data-testid="settings-editor-unavailable"]')).not.toBeNull();
    // No dead controls: a button that writes nowhere would be a lie.
    expect(buttons("settings-editor-font-size")).toHaveLength(0);
  });

  it("gives every switch a real switch role and every theme hint a description", () => {
    mount(<SettingsPage {...pageProps({ editor: editorProp() })} />);
    expandEditor();
    const switches = Array.from(container!.querySelectorAll<HTMLInputElement>('input[role="switch"][data-testid^="settings-editor-"]'));
    expect(switches.map((input) => input.dataset.testid)).toEqual([
      "settings-editor-syntax",
      "settings-editor-line-numbers",
      "settings-editor-active-line",
    ]);
    // Each switch reflects its own preference, so the toggle the user sees is the state stored.
    for (const input of switches) {
      const key = input.id.replace("settings-editor-switch-", "");
      expect(input.checked).toBe(DEFAULT_EDITOR_PREFERENCES[key as keyof EditorPreferences]);
      expect(input.getAttribute("aria-label")?.length).toBeGreaterThan(0);
    }
    for (const button of buttons("settings-editor-theme")) {
      const describedBy = button.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(container!.querySelector(`#${describedBy}`)?.textContent?.trim().length).toBeGreaterThan(0);
    }
  });

  it("draws the sample in the theme it is previewing", () => {
    // The sample is the only evidence a user gets that a theme choice did anything, so it must
    // not show a light panel while "Dark" is pressed, nor a dark one under "Light".
    const sample = (theme: "auto" | "light" | "dark", appTheme: "light" | "dark"): string =>
      (mount(
        <SettingsPage
          {...pageProps({
            theme: appTheme,
            editor: editorProp({ preferences: { ...DEFAULT_EDITOR_PREFERENCES, theme } }),
          })}
        />,
      ),
      expandEditor(),
      container!.querySelector('[data-testid="settings-editor-font-sample"]')!.className);

    expect(sample("dark", "light")).toContain("bg-[#282c34]");
    expect(sample("light", "dark")).not.toContain("bg-[#282c34]");
    // "Follow app" is the whole point of that option: it resolves against the app's own theme.
    expect(sample("auto", "dark")).toContain("bg-[#282c34]");
    expect(sample("auto", "light")).not.toContain("bg-[#282c34]");
  });
});

describe("SettingsPage: the terminal's text size", () => {
  function expandEditor(): void {
    const toggle = container!.querySelector<HTMLButtonElement>(
      '[data-testid="settings-section-toggle"][data-section="settings-section-editor"]',
    );
    if (toggle === null) throw new Error("No Editor section toggle");
    act(() => {
      toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
  }

  function sizeButtons(): HTMLButtonElement[] {
    return Array.from(
      container!.querySelectorAll<HTMLButtonElement>('[data-testid="settings-terminal-font-size"]'),
    );
  }

  it("offers exactly the sizes the terminal draws and stores, with the current one pressed", () => {
    // The buttons map over this list and `setTerminalFontSize` snaps to it, so a value that is
    // offered but not storable would be a control that silently lies.
    mount(<SettingsPage {...pageProps()} />);
    expandEditor();
    expect(sizeButtons().map((button) => button.dataset.size)).toEqual(TERMINAL_FONT_SIZES.map(String));
    const pressed = sizeButtons().filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed.map((button) => button.dataset.size)).toEqual([String(DEFAULT_TERMINAL_FONT_SIZE)]);
  });

  it("stores the size a click asks for, and shows it pressed on the next render", () => {
    mount(<SettingsPage {...pageProps()} />);
    expandEditor();
    const larger = sizeButtons().find((button) => button.dataset.size === "16");
    act(() => {
      larger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    // Stored, not just remembered in React: the terminal reads the store, not this page's state.
    expect(window.localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBe("16");
    expect(sizeButtons().find((button) => button.getAttribute("aria-pressed") === "true")?.dataset.size).toBe("16");
    // The page's own record and the terminal's are next to each other, in the Editor section but
    // never in the same key: choosing a shell size must not resize the code editor.
    expect(EDITOR_PREFERENCES_STORAGE_KEY).not.toBe(TERMINAL_FONT_SIZE_STORAGE_KEY);
  });
});
