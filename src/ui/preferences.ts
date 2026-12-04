/**
 * Workspace preferences: the UI state a person expects to survive a reload.
 *
 * The redesign introduces real application chrome — a collapsible sidebar, a theme, a
 * workspace layout preset, an inspector with a selected tab — and UI PRD §17.5 asks for
 * that state to be persisted with appropriate storage boundaries. Everything in here is a
 * *preference about the app*, not a fact about a project, so one localStorage key holds
 * all of it and no project-specific value ever lands in it (project preferences would
 * leak between projects, which §17.5 explicitly rules out; there are none on purpose).
 *
 * Two rules this module keeps:
 *
 * - **Nothing is trusted.** localStorage is user input. Every field is validated on read
 *   (`parsePreferences`) and anything malformed falls back to the default, so a hand-edited
 *   or stale value can never break the shell — the same posture `preview-settings.ts`
 *   takes with its stored drafts.
 * - **The dark theme is the default, and the class is applied before paint.** The palette
 *   in `globals.css` is dark-first; `index.html` runs a two-line script that reads this
 *   key and sets `.dark` before React mounts, so a light-theme user never sees a dark
 *   flash. `applyTheme` is the same logic for after a switch.
 */

export type ThemeKind = "dark" | "light";
export type WorkspacePresetKind = "preview" | "balanced" | "developer";
/**
 * The inspector's tabs. The IA remediation removed the Environment and Diagnostics tabs —
 * machine health has one canonical destination (System Status), and a second, third and
 * fourth copy of the status facts was the duplication the remediation exists to delete.
 * Legacy stored values ("environment"/"diagnostics") fall back to "files" on read.
 */
export type InspectorTabKind = "files" | "changes" | "console";

/** The preferences the shell reads, all user-owned, none machine-owned. */
export interface WorkspacePreferences {
  theme: ThemeKind;
  /** Whether the app sidebar is collapsed to its icon rail. */
  sidebarCollapsed: boolean;
  /** Which of the three workspace layouts is in force (`src/ui/workspace-presets.ts`). */
  preset: WorkspacePresetKind;
  /** Which inspector tab is selected. The tab persists within and across sessions. */
  inspectorTab: InspectorTabKind;
  /** Whether the inspector column is open on the workspace surface. */
  inspectorOpen: boolean;
  /** Whether the workspace bottom panel (build + diagnostics) is expanded. */
  bottomPanelOpen: boolean;
}

export const DEFAULT_PREFERENCES: WorkspacePreferences = {
  theme: "dark",
  sidebarCollapsed: false,
  preset: "balanced",
  inspectorTab: "files",
  inspectorOpen: false,
  bottomPanelOpen: false,
};

/** The one localStorage key. Bump the suffix when the shape breaks its old readers. */
export const PREFERENCES_STORAGE_KEY = "larpable.preferences.v1";

/** The minimal storage the loader needs — `Storage` in the browser, a stub in tests. */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const THEMES: readonly ThemeKind[] = ["dark", "light"];
const PRESETS: readonly WorkspacePresetKind[] = ["preview", "balanced", "developer"];
const TABS: readonly InspectorTabKind[] = ["files", "changes", "console"];
/** Tabs the inspector used to have; a stored value of these reads as "files". */
const RETIRED_TABS: readonly string[] = ["environment", "diagnostics"];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * Read stored JSON into preferences, field by field.
 *
 * A value that is missing, the wrong type or simply not one of the known options keeps
 * its default — per-field, not per-record: a bad `preset` must not also wipe a good
 * `theme`. Anything that fails to parse at all returns the defaults.
 */
export function parsePreferences(raw: string | null): WorkspacePreferences {
  if (raw === null || raw.trim().length === 0) return { ...DEFAULT_PREFERENCES };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
  if (typeof data !== "object" || data === null) return { ...DEFAULT_PREFERENCES };
  const record = data as Record<string, unknown>;
  // A stored tab the inspector no longer has reads as "files", not as a broken tab: the
  // removal is a UI decision, and old stored state must not break the new shell.
  const storedTab = typeof record.inspectorTab === "string" ? record.inspectorTab : null;
  const inspectorTab =
    storedTab !== null && RETIRED_TABS.includes(storedTab)
      ? DEFAULT_PREFERENCES.inspectorTab
      : oneOf(record.inspectorTab, TABS, DEFAULT_PREFERENCES.inspectorTab);
  return {
    theme: oneOf(record.theme, THEMES, DEFAULT_PREFERENCES.theme),
    sidebarCollapsed:
      typeof record.sidebarCollapsed === "boolean"
        ? record.sidebarCollapsed
        : DEFAULT_PREFERENCES.sidebarCollapsed,
    preset: oneOf(record.preset, PRESETS, DEFAULT_PREFERENCES.preset),
    inspectorTab,
    inspectorOpen:
      typeof record.inspectorOpen === "boolean"
        ? record.inspectorOpen
        : DEFAULT_PREFERENCES.inspectorOpen,
    bottomPanelOpen:
      typeof record.bottomPanelOpen === "boolean"
        ? record.bottomPanelOpen
        : DEFAULT_PREFERENCES.bottomPanelOpen,
  };
}

/** Serialize preferences for storage. Only known fields are written. */
export function serializePreferences(preferences: WorkspacePreferences): string {
  return JSON.stringify({
    theme: preferences.theme,
    sidebarCollapsed: preferences.sidebarCollapsed,
    preset: preferences.preset,
    inspectorTab: preferences.inspectorTab,
    inspectorOpen: preferences.inspectorOpen,
    bottomPanelOpen: preferences.bottomPanelOpen,
  });
}

/**
 * Load preferences from a storage, or the defaults when there is none (a test, a
 * storage-disabled browser). Never throws: a preference that cannot be read is a
 * preference reset, not a broken app.
 */
export function loadPreferences(storage: PreferenceStorage | null): WorkspacePreferences {
  if (storage === null) return { ...DEFAULT_PREFERENCES };
  try {
    return parsePreferences(storage.getItem(PREFERENCES_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

/** Save preferences. A failed write (quota, private mode) is silently a non-save. */
export function savePreferences(
  storage: PreferenceStorage | null,
  preferences: WorkspacePreferences,
): void {
  if (storage === null) return;
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, serializePreferences(preferences));
  } catch {
    // Storage can be full or refused; the session keeps working with in-memory values.
  }
}

/**
 * Apply a theme to the document: the palette lives on `.dark` (dark-first, `globals.css`),
 * so "dark" adds the class and "light" removes it. Returns the class list's resulting
 * state so a test can assert the effect without a real `document` — though in jsdom it
 * works on `document.documentElement` directly.
 */
export function applyTheme(theme: ThemeKind, doc: Document = document): void {
  doc.documentElement.classList.toggle("dark", theme === "dark");
}

/**
 * The inline script `index.html` runs before React mounts: read the stored theme and set
 * the class in one statement, so the first paint already has the right palette.
 *
 * Exported as a string because the script must live in the HTML file itself (a module
 * import would be too late — the palette would flash), and a string in one place is what
 * keeps the storage key and the class logic from drifting between the two files.
 */
export const THEME_BOOT_SCRIPT = `try{var p=JSON.parse(localStorage.getItem("${PREFERENCES_STORAGE_KEY}")||"{}");document.documentElement.classList.toggle("dark",p.theme!=="light")}catch(e){document.documentElement.classList.add("dark")}`;
