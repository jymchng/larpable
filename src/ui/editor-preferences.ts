/**
 * Editor preferences: how the Explorer's CodeMirror editor looks and behaves.
 *
 * The workspace editor is where the user reads and writes code, and until now its appearance
 * was fixed in the component — 12 px, line numbers on, the app's theme, a two-space tab. Those
 * are *preferences about the app*, not facts about a project, so they live in their own
 * localStorage key next to `preferences.ts` rather than in the Explorer's per-project record
 * (`explorer/persistence.ts`): a font size chosen once should not have to be chosen again in
 * every project, and no project-specific value ever lands in this key.
 *
 * Two rules, the same two `preferences.ts` keeps:
 *
 * - **Nothing is trusted.** localStorage is user input. Every field is validated on read
 *   (`parseEditorPreferences`) and anything malformed falls back to that field's default, so a
 *   hand-edited, stale or truncated value can never break the editor.
 * - **Nothing throws.** A refused read is "the defaults"; a refused write is a non-save. The
 *   session keeps working in memory either way.
 *
 * The module is deliberately UI-free — no React, no CodeMirror imports — so both the Settings
 * page and the editor can depend on it without depending on each other.
 */

/** Which CodeMirror theme the editor uses: the app's own, or one pinned by the user. */
export type EditorThemeKind = "auto" | "light" | "dark";

/** The editor's user-owned appearance. */
export interface EditorPreferences {
  /** Text size in CSS pixels, from `EDITOR_FONT_SIZES` (laptops and fine pointers only). */
  fontSize: number;
  /** "auto" follows the app theme (`<html class="dark">`); the others pin the editor. */
  theme: EditorThemeKind;
  /** Whether a language mode is attached at all. Off means plain text, not "no colours". */
  syntaxHighlighting: boolean;
  /** The gutter's line numbers. */
  lineNumbers: boolean;
  /** The faint band behind the cursor's line. */
  highlightActiveLine: boolean;
  /** One of `EDITOR_TAB_SIZES`; what a Tab and a pasted indent measure. */
  tabSize: number;
}

/**
 * The font sizes the Settings page offers, in its segmented row, and the only values
 * `parseEditorPreferences` will return. 10 px is the smallest size that stays readable for a
 * code editor on a laptop; 20 px is the point past which the Explorer's column shows too few
 * characters to be useful. Anything between is snapped to the nearest offer on read, so a
 * hand-edited "14" becomes the closest real choice instead of an invisible fourth state.
 */
export const EDITOR_FONT_SIZES: readonly number[] = Object.freeze([10, 11, 12, 13, 14, 16, 18, 20]);

/** The tab widths offered. Anything else snaps to the nearest of the three. */
export const EDITOR_TAB_SIZES: readonly number[] = Object.freeze([2, 4, 8]);

/**
 * The extremes of the two lists, exported for callers that need to describe the range (the
 * Settings page's summary text) rather than to validate. `parseEditorPreferences` does **not**
 * use them: it derives its bounds from the lists themselves, so these cannot drift out of step
 * with the offers and re-create the bug where a tab width was checked against the font range.
 */
export const MIN_EDITOR_FONT_SIZE = 10;
export const MAX_EDITOR_FONT_SIZE = 20;

export const MIN_EDITOR_TAB_SIZE = 2;
export const MAX_EDITOR_TAB_SIZE = 8;

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = Object.freeze({
  fontSize: 12,
  theme: "auto",
  syntaxHighlighting: true,
  lineNumbers: true,
  highlightActiveLine: true,
  tabSize: 2,
});

/** The one localStorage key. Bump the suffix when the shape breaks its old readers. */
export const EDITOR_PREFERENCES_STORAGE_KEY = "larpable.editor-preferences.v1";

/** The minimal storage the loader needs — `Storage` in the browser, a stub in tests. */
export interface EditorPreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const THEMES: readonly EditorThemeKind[] = ["auto", "light", "dark"];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * A stored number → the nearest allowed size, or the default when it is not a usable number.
 *
 * The offered list, not a range, is the authority: the segmented buttons can only show real
 * choices, so a value that is not on the list would be an editor state the Settings page could
 * neither display nor change back. Snapping is the honest middle ground between "ignore it" and
 * "show a size the row cannot select".
 *
 * **The bounds come from the list, not from a second set of constants.** A previous version took
 * `min`/`max` as parameters and both callers were handed the *font* bounds, so a tab width of 4
 * or 8 was rejected and silently became 2. Deriving `allowed[0]`/`allowed[last]` makes that class
 * of bug impossible rather than merely tested for; the lists are ascending, which the doc
 * comments above state, so the first and last entries really are the extremes.
 *
 * The range check is against the *unrounded* value, so there is no cliff at a half pixel:
 * `20.4` is out of range and falls back, `19.6` is in range and snaps to 20. Out-of-range values
 * fall back rather than snap — a stored "-40" is not a small font, it is a broken record.
 */
function snapTo(value: unknown, allowed: readonly number[], fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const low = allowed[0] as number;
  const high = allowed[allowed.length - 1] as number;
  if (value < low || value > high) return fallback;
  let best = low;
  for (const candidate of allowed) {
    if (Math.abs(candidate - value) < Math.abs(best - value)) best = candidate;
  }
  return best;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Read one own field, never a value inherited from `Object.prototype`. Stored JSON can only add
 * own properties, but "nothing is trusted" should not quietly depend on nothing else in the page
 * having decorated `Object.prototype`.
 */
function own(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/**
 * Read stored JSON into editor preferences, field by field.
 *
 * A value that is missing, the wrong type or not one of the known options keeps its default —
 * per field, not per record: a broken `theme` must not also wipe a good `fontSize`. Anything
 * that fails to parse at all returns the defaults. Booleans are `=== true` on purpose: a stored
 * `"false"` string, `1` or `null` is not a yes.
 */
export function parseEditorPreferences(raw: string | null): EditorPreferences {
  if (raw === null || raw.trim().length === 0) return { ...DEFAULT_EDITOR_PREFERENCES };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_EDITOR_PREFERENCES };
  }
  if (typeof data !== "object" || data === null) return { ...DEFAULT_EDITOR_PREFERENCES };
  const record = data as Record<string, unknown>;
  return {
    fontSize: snapTo(own(record, "fontSize"), EDITOR_FONT_SIZES, DEFAULT_EDITOR_PREFERENCES.fontSize),
    theme: oneOf(own(record, "theme"), THEMES, DEFAULT_EDITOR_PREFERENCES.theme),
    syntaxHighlighting: booleanOr(own(record, "syntaxHighlighting"), DEFAULT_EDITOR_PREFERENCES.syntaxHighlighting),
    lineNumbers: booleanOr(own(record, "lineNumbers"), DEFAULT_EDITOR_PREFERENCES.lineNumbers),
    highlightActiveLine: booleanOr(own(record, "highlightActiveLine"), DEFAULT_EDITOR_PREFERENCES.highlightActiveLine),
    tabSize: snapTo(own(record, "tabSize"), EDITOR_TAB_SIZES, DEFAULT_EDITOR_PREFERENCES.tabSize),
  };
}

/** Serialize editor preferences for storage. Only known fields are written. */
export function serializeEditorPreferences(preferences: EditorPreferences): string {
  return JSON.stringify({
    fontSize: preferences.fontSize,
    theme: preferences.theme,
    syntaxHighlighting: preferences.syntaxHighlighting,
    lineNumbers: preferences.lineNumbers,
    highlightActiveLine: preferences.highlightActiveLine,
    tabSize: preferences.tabSize,
  });
}

/**
 * The new preferences after a control changes one field.
 *
 * A patch, not a whole record, so a control can only ever change what it draws: the Settings
 * page never has to know the current values to change one of them, and a control cannot
 * accidentally reset a field it does not render. Unknown keys are dropped rather than merged,
 * so a stale caller cannot smuggle a field into the stored record.
 */
export function applyEditorPatch(
  current: EditorPreferences,
  patch: Partial<EditorPreferences>,
): EditorPreferences {
  const next: EditorPreferences = { ...current };
  for (const key of Object.keys(DEFAULT_EDITOR_PREFERENCES) as (keyof EditorPreferences)[]) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue;
    const value = patch[key];
    if (value !== undefined) Object.assign(next, { [key]: value });
  }
  return next;
}

/** The preferences a reset asks for — a new object, so callers see a changed identity. */
export function resetEditorPreferencesValue(): EditorPreferences {
  return { ...DEFAULT_EDITOR_PREFERENCES };
}

/**
 * Load editor preferences from a storage, or the defaults when there is none (a test, a
 * storage-disabled browser). Never throws: a preference that cannot be read is a preference
 * reset, not a broken editor.
 */
export function loadEditorPreferences(storage: EditorPreferenceStorage | null): EditorPreferences {
  if (storage === null) return { ...DEFAULT_EDITOR_PREFERENCES };
  try {
    return parseEditorPreferences(storage.getItem(EDITOR_PREFERENCES_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_EDITOR_PREFERENCES };
  }
}

/** Save editor preferences. A failed write (quota, private mode) is silently a non-save. */export function saveEditorPreferences(
  storage: EditorPreferenceStorage | null,
  preferences: EditorPreferences,
): void {
  if (storage === null) return;
  try {
    storage.setItem(EDITOR_PREFERENCES_STORAGE_KEY, serializeEditorPreferences(preferences));
  } catch {
    // Storage can be full or refused; the session keeps working with in-memory values.
  }
}
