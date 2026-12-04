// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  applyTheme,
  DEFAULT_PREFERENCES,
  DEFAULT_SUBAGENT_PREFERENCES,
  loadPreferences,
  PREFERENCES_STORAGE_KEY,
  parsePreferences,
  savePreferences,
  serializePreferences,
  THEME_BOOT_SCRIPT,
  type PreferenceStorage,
} from "../src/ui/preferences";
import { readFileSync } from "node:fs";

import { DEFAULT_MAX_CONCURRENT, MAX_CONCURRENT_LIMIT, normaliseMaxConcurrent, OrchestrationGate } from "../src/agent/orchestration";

describe("preferences", () => {
  it("defaults to the dark theme, an open sidebar, the balanced layout and closed panels", () => {
    expect(DEFAULT_PREFERENCES).toEqual({
      theme: "dark",
      sidebarCollapsed: false,
      preset: "balanced",
      inspectorTab: "files",
      inspectorOpen: false,
      bottomPanelOpen: false,
      // Delegation defaults live in the same record: on, at §7's default (imported, not 3).
      subagents: { enabled: true, maxConcurrent: DEFAULT_MAX_CONCURRENT },
    });
  });

  it("round-trips through serialize and parse", () => {
    const preferences = {
      theme: "light" as const,
      sidebarCollapsed: true,
      preset: "developer" as const,
      inspectorTab: "changes" as const,
      inspectorOpen: true,
      bottomPanelOpen: true,
      subagents: { enabled: false, maxConcurrent: 5 },
    };
    expect(parsePreferences(serializePreferences(preferences))).toEqual(preferences);
  });

  it("reads a retired inspector tab as the files tab instead of breaking the shell", () => {
    // The IA remediation removed the inspector's Environment and Diagnostics tabs; a
    // browser that stored "diagnostics" before the change must open on "files", not on a
    // tab that no longer exists.
    const stored = JSON.stringify({
      theme: "light",
      sidebarCollapsed: true,
      preset: "developer",
      inspectorTab: "diagnostics",
      inspectorOpen: true,
      bottomPanelOpen: true,
    });
    const parsed = parsePreferences(stored);
    expect(parsed.inspectorTab).toBe("files");
    // The other stored fields survive the migration untouched.
    expect(parsed.theme).toBe("light");
    expect(parsed.preset).toBe("developer");
  });

  it("falls back per field: a bad preset must not wipe a good theme", () => {
    const parsed = parsePreferences(
      JSON.stringify({ theme: "light", preset: "nonsense", sidebarCollapsed: true }),
    );
    expect(parsed.theme).toBe("light");
    expect(parsed.sidebarCollapsed).toBe(true);
    expect(parsed.preset).toBe(DEFAULT_PREFERENCES.preset);
  });

  it("treats junk, wrong shapes and garbage as the defaults", () => {
    expect(parsePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences("")).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences("not json at all")).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences("[1,2,3]")).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences(JSON.stringify(null))).toEqual(DEFAULT_PREFERENCES);
  });

  it("loads from a storage and survives a read failure", () => {
    const store: PreferenceStorage = {
      getItem: () => serializePreferences({ ...DEFAULT_PREFERENCES, theme: "light" }),
      setItem: () => undefined,
    };
    expect(loadPreferences(store).theme).toBe("light");
    const broken: PreferenceStorage = {
      getItem: () => {
        throw new Error("refused");
      },
      setItem: () => undefined,
    };
    expect(loadPreferences(broken)).toEqual(DEFAULT_PREFERENCES);
    expect(loadPreferences(null)).toEqual(DEFAULT_PREFERENCES);
  });

  it("saves, and a failed save is a non-save rather than an exception", () => {
    let written: string | null = null;
    const store: PreferenceStorage = {
      getItem: () => null,
      setItem: (_key, value) => {
        written = value;
      },
    };
    savePreferences(store, { ...DEFAULT_PREFERENCES, preset: "developer" });
    expect(written).not.toBeNull();
    const refusing: PreferenceStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(() => savePreferences(refusing, DEFAULT_PREFERENCES)).not.toThrow();
  });

  it("applies the theme as the document's dark class", () => {
    const element = document.createElement("html");
    const doc = { documentElement: element } as unknown as Document;
    applyTheme("dark", doc);
    expect(element.classList.contains("dark")).toBe(true);
    applyTheme("light", doc);
    expect(element.classList.contains("dark")).toBe(false);
  });

  it("keeps the pre-paint boot script and the storage key in step", () => {
    // The script must read the same key the app writes, or a reload forgets the theme.
    expect(THEME_BOOT_SCRIPT).toContain(PREFERENCES_STORAGE_KEY);
    // And index.html must actually run it, before React mounts.
    const html = readFileSync("index.html", "utf8");
    expect(html).toContain(PREFERENCES_STORAGE_KEY);
    expect(html).toContain("classList.toggle");
  });
});
