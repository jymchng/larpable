/**
 * Editor preferences (`src/ui/editor-preferences.ts`): the store behind Settings → Editor.
 *
 * The rules under test are the module's two promises — nothing is trusted and nothing throws —
 * plus the one that is easy to get wrong in a list of numbers: **each field snaps against its
 * own list and its own bounds.** A tab width of 8 is a real choice; a font size of 8 is not.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_EDITOR_PREFERENCES,
  EDITOR_FONT_SIZES,
  EDITOR_PREFERENCES_STORAGE_KEY,
  EDITOR_TAB_SIZES,
  applyEditorPatch,
  loadEditorPreferences,
  parseEditorPreferences,
  resetEditorPreferencesValue,
  saveEditorPreferences,
  serializeEditorPreferences,
  type EditorPreferenceStorage,
  type EditorPreferences,
} from "../src/ui/editor-preferences";

function memoryStorage(initial: Record<string, string> = {}): EditorPreferenceStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

const BROKEN_INPUTS: readonly (string | null)[] = [
  null,
  "",
  "   ",
  "not json",
  "{",
  "null",
  "true",
  "42",
  '"a string"',
  "[]",
];

describe("editor preferences: defaults", () => {
  it("starts at the sizes the old fixed editor used", () => {
    expect(DEFAULT_EDITOR_PREFERENCES).toEqual({
      fontSize: 12,
      theme: "auto",
      syntaxHighlighting: true,
      lineNumbers: true,
      highlightActiveLine: true,
      tabSize: 2,
    });
  });

  it("offers only sizes it can also display", () => {
    expect(EDITOR_FONT_SIZES).toEqual([10, 11, 12, 13, 14, 16, 18, 20]);
    expect(EDITOR_TAB_SIZES).toEqual([2, 4, 8]);
    expect(EDITOR_FONT_SIZES).toContain(DEFAULT_EDITOR_PREFERENCES.fontSize);
    expect(EDITOR_TAB_SIZES).toContain(DEFAULT_EDITOR_PREFERENCES.tabSize);
  });

  it.each(BROKEN_INPUTS)("reads %j as the defaults", (raw) => {
    expect(parseEditorPreferences(raw)).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

  it("returns a fresh object, so a caller cannot edit the defaults in place", () => {
    const first = parseEditorPreferences(null);
    expect(first).not.toBe(DEFAULT_EDITOR_PREFERENCES);
    first.fontSize = 20;
    expect(parseEditorPreferences(null)).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });
});

describe("editor preferences: per-field validation", () => {
  it("keeps a good field when a neighbour is broken", () => {
    const parsed = parseEditorPreferences(JSON.stringify({ fontSize: 18, theme: "neon", lineNumbers: "yes" }));
    expect(parsed.fontSize).toBe(18);
    expect(parsed.theme).toBe(DEFAULT_EDITOR_PREFERENCES.theme);
    expect(parsed.lineNumbers).toBe(DEFAULT_EDITOR_PREFERENCES.lineNumbers);
  });

  it.each([
    [10, 10],
    [12, 12],
    [20, 20],
    [15, 14],
    [17, 16],
    [9, 12],
    [24, 12],
    [-4, 12],
    // The range check is against the unrounded value, so there is no cliff at a half pixel:
    // 19.6 is inside the range and snaps up to 20; 20.4 is outside it and falls back.
    [19.6, 20],
    [20.4, 12],
    [10.4, 10],
    [9.6, 12],
  ])("snaps a stored font size %s to %s", (stored, expected) => {
    expect(parseEditorPreferences(JSON.stringify({ fontSize: stored })).fontSize).toBe(expected);
  });

  it.each([
    [2, 2],
    [4, 4],
    [8, 8],
    [3, 2],
    [6, 4],
    [40, 2],
    [1, 2],
    [7.6, 8],
    [8.6, 2],
  ])("snaps a stored tab size %s to %s", (stored, expected) => {
    expect(parseEditorPreferences(JSON.stringify({ tabSize: stored })).tabSize).toBe(expected);
  });

  it.each([
    ["a string numeric", { fontSize: "14" }, 12],
    ["an array", { fontSize: [14] }, 12],
    ["a number too large for JSON to hold finitely", { fontSize: 1e400 }, 12],
    ["__proto__, which JSON.parse makes an own property", { __proto__: { fontSize: 20 } }, 12],
  ])("ignores %s", (_label, stored, expected) => {
    expect(parseEditorPreferences(JSON.stringify(stored)).fontSize).toBe(expected);
  });

  it("does not let the font bounds reject a wide tab", () => {
    // The regression this guards: one shared bound made every tab size above 20 — and, with the
    // font floor, anything but the smallest — fall back to the default.
    const parsed = parseEditorPreferences(JSON.stringify({ tabSize: 8, fontSize: 10 }));
    expect(parsed.tabSize).toBe(8);
    expect(parsed.fontSize).toBe(10);
  });

  it("treats only a real boolean as a switch", () => {
    const parsed = parseEditorPreferences(
      JSON.stringify({ syntaxHighlighting: "false", highlightActiveLine: 1, lineNumbers: null }),
    );
    expect(parsed).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

  it("honours an explicit false, which is the whole point of the switch", () => {
    const parsed = parseEditorPreferences(JSON.stringify({ lineNumbers: false, highlightActiveLine: false }));
    expect(parsed.lineNumbers).toBe(false);
    expect(parsed.highlightActiveLine).toBe(false);
    expect(parsed.fontSize).toBe(DEFAULT_EDITOR_PREFERENCES.fontSize);
  });

  it.each(["auto", "light", "dark"] as const)("accepts the theme %s", (theme) => {
    expect(parseEditorPreferences(JSON.stringify({ theme })).theme).toBe(theme);
  });

  it("ignores fields it does not own", () => {
    const parsed = parseEditorPreferences(JSON.stringify({ ...DEFAULT_EDITOR_PREFERENCES, wordWrap: true, junk: 1 }));
    expect(parsed).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

});

describe("editor preferences: round trip and storage", () => {
  const custom: EditorPreferences = {
    fontSize: 18,
    theme: "dark",
    syntaxHighlighting: false,
    lineNumbers: false,
    highlightActiveLine: true,
    tabSize: 8,
  };

  it("round-trips every field through JSON", () => {
    expect(parseEditorPreferences(serializeEditorPreferences(custom))).toEqual(custom);
  });

  it("writes only known fields", () => {
    expect(JSON.parse(serializeEditorPreferences(custom))).toEqual(custom);
  });

  it("writes exactly its own fields, and never an unknown one", () => {
    // Serializing a record carrying extra keys must not carry them to storage.
    const withExtra = { ...custom, wordWrap: true } as unknown as EditorPreferences;
    expect(Object.keys(JSON.parse(serializeEditorPreferences(withExtra))).sort()).toEqual([
      "fontSize",
      "highlightActiveLine",
      "lineNumbers",
      "syntaxHighlighting",
      "tabSize",
      "theme",
    ]);
  });

  it("loads what was saved, under the editor's own key", () => {
    const storage = memoryStorage();
    saveEditorPreferences(storage, custom);
    expect(storage.data[EDITOR_PREFERENCES_STORAGE_KEY]).toBeDefined();
    expect(loadEditorPreferences(storage)).toEqual(custom);
  });

  it("defaults when the key has never been written", () => {
    expect(loadEditorPreferences(memoryStorage())).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

  it("defaults without a storage at all", () => {
    expect(loadEditorPreferences(null)).toEqual(DEFAULT_EDITOR_PREFERENCES);
    expect(() => saveEditorPreferences(null, custom)).not.toThrow();
  });

  it("survives a storage that refuses to read or write", () => {
    const refusing: EditorPreferenceStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadEditorPreferences(refusing)).toEqual(DEFAULT_EDITOR_PREFERENCES);
    expect(() => saveEditorPreferences(refusing, custom)).not.toThrow();
  });

  it("keeps the editor and app preferences in separate keys", async () => {
    // The literal is asserted on purpose: renaming the key silently wipes every saved setting,
    // so the one change that could do that must fail a test rather than pass an inequality.
    expect(EDITOR_PREFERENCES_STORAGE_KEY).toBe("larpable.editor-preferences.v1");
    const { PREFERENCES_STORAGE_KEY } = await import("../src/ui/preferences");
    expect(EDITOR_PREFERENCES_STORAGE_KEY).not.toBe(PREFERENCES_STORAGE_KEY);
  });

  it("round-trips every value the Settings page can offer", () => {
    // The Settings buttons map over these very lists, so if a parser ever rejected or snapped one
    // of them, the UI would show a choice it could not store — a control that silently lies.
    for (const fontSize of EDITOR_FONT_SIZES) {
      const parsed = parseEditorPreferences(JSON.stringify({ fontSize }));
      expect(parsed.fontSize).toBe(fontSize);
    }
    for (const tabSize of EDITOR_TAB_SIZES) {
      const parsed = parseEditorPreferences(JSON.stringify({ tabSize }));
      expect(parsed.tabSize).toBe(tabSize);
    }
    for (const theme of ["auto", "light", "dark"] as const) {
      expect(parseEditorPreferences(JSON.stringify({ theme })).theme).toBe(theme);
    }
  });

  it("cannot be reordered or mutated by a consumer", () => {
    expect(Object.isFrozen(EDITOR_FONT_SIZES)).toBe(true);
    expect(Object.isFrozen(EDITOR_TAB_SIZES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_EDITOR_PREFERENCES)).toBe(true);
  });
});

describe("editor preferences: the transitions App applies", () => {
  const edited: EditorPreferences = {
    fontSize: 18,
    theme: "light",
    syntaxHighlighting: false,
    lineNumbers: false,
    highlightActiveLine: false,
    tabSize: 8,
  };

  it("changes only the field a control names", () => {
    // The Settings page sends one field per click; everything else must survive, or moving the
    // font size would quietly reset the theme the user chose a moment before.
    const next = applyEditorPatch(edited, { fontSize: 10 });
    expect(next).toEqual({ ...edited, fontSize: 10 });
    expect(next.theme).toBe("light");
    expect(next.tabSize).toBe(8);
  });

  it("survives several patches in a row", () => {
    let current = DEFAULT_EDITOR_PREFERENCES;
    current = applyEditorPatch(current, { theme: "dark" });
    current = applyEditorPatch(current, { tabSize: 4 });
    current = applyEditorPatch(current, { lineNumbers: false });
    expect(current).toEqual({ ...DEFAULT_EDITOR_PREFERENCES, theme: "dark", tabSize: 4, lineNumbers: false });
  });

  it("does not mutate the record it was given", () => {
    const before = { ...edited };
    applyEditorPatch(edited, { theme: "dark", tabSize: 2 });
    expect(edited).toEqual(before);
  });

  it("drops a key it does not own rather than smuggling it into the record", () => {
    const next = applyEditorPatch(edited, { wordWrap: true } as unknown as Partial<EditorPreferences>);
    expect(next).toEqual(edited);
    expect(Object.keys(next).sort()).toEqual([
      "fontSize",
      "highlightActiveLine",
      "lineNumbers",
      "syntaxHighlighting",
      "tabSize",
      "theme",
    ]);
  });

  it("ignores an explicit undefined, so a missing field is not a reset", () => {
    expect(applyEditorPatch(edited, { fontSize: undefined })).toEqual(edited);
  });

  it("resets to a fresh defaults object, so the change is visible to a caller comparing identity", () => {
    const reset = resetEditorPreferencesValue();
    expect(reset).toEqual(DEFAULT_EDITOR_PREFERENCES);
    // A new object every time: an effect keyed on the state must see the reset as a change.
    expect(reset).not.toBe(DEFAULT_EDITOR_PREFERENCES);
    expect(resetEditorPreferencesValue()).not.toBe(reset);
    // ...and a reset from a fully edited record really does go back to the defaults.
    expect(applyEditorPatch(edited, reset)).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });

  it("persists a reset, so it survives a reload", () => {
    // The full round trip the App effect performs: patch, save, load.
    const storage = memoryStorage();
    const patched = applyEditorPatch(DEFAULT_EDITOR_PREFERENCES, { fontSize: 20, theme: "dark" });
    saveEditorPreferences(storage, patched);
    expect(loadEditorPreferences(storage)).toEqual(patched);

    saveEditorPreferences(storage, resetEditorPreferencesValue());
    expect(loadEditorPreferences(storage)).toEqual(DEFAULT_EDITOR_PREFERENCES);
  });
});
