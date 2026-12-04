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

import { DEFAULT_MAX_CONCURRENT, normaliseMaxConcurrent } from "@/agent/orchestration";

export type ThemeKind = "dark" | "light";
export type WorkspacePresetKind = "preview" | "balanced" | "developer";
/**
 * The inspector's tabs. The IA remediation removed the Environment and Diagnostics tabs —
 * machine health has one canonical destination (System Status), and a second, third and
 * fourth copy of the status facts was the duplication the remediation exists to delete.
 * Legacy stored values ("environment"/"diagnostics") fall back to "files" on read.
 */
export type InspectorTabKind = "files" | "changes" | "console" | "agents";

/**
 * Delegation (PRD 09 §7 and §15): whether the model may spawn subagents at all, and how many
 * may run at once.
 *
 * `maxConcurrent` is stored **normalised** (1..`MAX_CONCURRENT_LIMIT`) rather than raw, so what
 * a caller reads out of `loadPreferences` is always a number a gate accepts.
 */
export interface SubagentPreferences {
  /** §15's "Enable Subagents". False means `spawn_subagent` is not offered to the model at all. */
  enabled: boolean;
  /** §7's limit, workspace-wide. Always in 1..`MAX_CONCURRENT_LIMIT` on read. */
  maxConcurrent: number;
}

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
  /** Delegation to subagents (PRD 09 §7, §15). */
  subagents: SubagentPreferences;
}

/** The delegation defaults, split out so `DEFAULT_PREFERENCES` and the parser share one object. */
export const DEFAULT_SUBAGENT_PREFERENCES: SubagentPreferences = {
  enabled: true,
  // The constant, not the literal 3: if §7's default ever changes, the stored default follows
  // and the two cannot drift apart.
  maxConcurrent: DEFAULT_MAX_CONCURRENT,
};

export const DEFAULT_PREFERENCES: WorkspacePreferences = {
  theme: "dark",
  sidebarCollapsed: false,
  preset: "balanced",
  inspectorTab: "files",
  inspectorOpen: false,
  bottomPanelOpen: false,
  subagents: { ...DEFAULT_SUBAGENT_PREFERENCES },
};

/**
 * A fresh copy of the defaults.
 *
 * Not `{ ...DEFAULT_PREFERENCES }`: `subagents` is a nested object, and a shallow spread hands
 * two callers the *same* one. A caller that patches `preferences.subagents.maxConcurrent` in
 * place would then rewrite the defaults for the rest of the page.
 */
export function defaultPreferences(): WorkspacePreferences {
  return { ...DEFAULT_PREFERENCES, subagents: { ...DEFAULT_SUBAGENT_PREFERENCES } };
}

/** The one localStorage key. Bump the suffix when the shape breaks its old readers. */
export const PREFERENCES_STORAGE_KEY = "larpable.preferences.v1";

/** The minimal storage the loader needs — `Storage` in the browser, a stub in tests. */
export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const THEMES: readonly ThemeKind[] = ["dark", "light"];
const PRESETS: readonly WorkspacePresetKind[] = ["preview", "balanced", "developer"];
const TABS: readonly InspectorTabKind[] = ["files", "changes", "console", "agents"];
/** Tabs the inspector used to have; a stored value of these reads as "files". */
const RETIRED_TABS: readonly string[] = ["environment", "diagnostics"];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * Stored `subagents` → validated delegation preferences.
 *
 * Two decisions worth stating, because both are the kind that looks arbitrary later:
 *
 * - **Clamp, not reject.** A stored `maxConcurrent` goes through `normaliseMaxConcurrent`, the
 *   same function `OrchestrationGate` uses, so a `0`, `-5`, `99`, `"3"`, `null` or `NaN` reads as
 *   a limit the gate accepts instead of a nonsense one. Rejecting (falling back to the default)
 *   was the alternative; clamping wins because it *keeps the user's intent at the edges* — 99
 *   becomes 12, the ceiling §7 says the app enforces, and 0 becomes 1, the smallest limit that
 *   still delegates — and because it means there is exactly one normalisation rule in the
 *   product rather than one here and another in the gate. Note the consequence honestly: a
 *   *string* `"3"` is not a number, so it normalises to the default (3) rather than to 3 by
 *   coincidence of the same digit; `normaliseMaxConcurrent` treats wrong types as absent.
 * - **`enabled` is read with `typeof … === "boolean"`, never a truthiness test.** `enabled: false`
 *   is the whole point of the switch (§15 "Enabling/disabling subagents"), and
 *   `record.enabled || default` — or a `??` on a falsy check — would silently turn delegation
 *   back on for every user who turned it off. There is a test that fails if that guard regresses.
 */
export function parseSubagentPreferences(value: unknown): SubagentPreferences {
  if (typeof value !== "object" || value === null) return { ...DEFAULT_SUBAGENT_PREFERENCES };
  const record = value as Record<string, unknown>;
  return {
    enabled:
      typeof record.enabled === "boolean"
        ? record.enabled
        : DEFAULT_SUBAGENT_PREFERENCES.enabled,
    maxConcurrent: normaliseMaxConcurrent(record.maxConcurrent),
  };
}

/**
 * Read stored JSON into preferences, field by field.
 *
 * A value that is missing, the wrong type or simply not one of the known options keeps
 * its default — per-field, not per-record: a bad `preset` must not also wipe a good
 * `theme`. Anything that fails to parse at all returns the defaults.
 */
export function parsePreferences(raw: string | null): WorkspacePreferences {
  if (raw === null || raw.trim().length === 0) return defaultPreferences();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return defaultPreferences();
  }
  if (typeof data !== "object" || data === null) return defaultPreferences();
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
    // A legacy record written before PRD 09 has no `subagents` key at all: `undefined` is not an
    // object, so the delegation defaults fill in and the rest of the record is untouched.
    subagents: parseSubagentPreferences(record.subagents),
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
    // Normalised on the way out as well as in, so the stored blob is never a value the reader
    // would have to repair: a caller that set 99 stores 12 and reads 12 back.
    subagents: {
      enabled: preferences.subagents.enabled,
      maxConcurrent: normaliseMaxConcurrent(preferences.subagents.maxConcurrent),
    },
  });
}

/**
 * Load preferences from a storage, or the defaults when there is none (a test, a
 * storage-disabled browser). Never throws: a preference that cannot be read is a
 * preference reset, not a broken app.
 */
export function loadPreferences(storage: PreferenceStorage | null): WorkspacePreferences {
  if (storage === null) return defaultPreferences();
  try {
    return parsePreferences(storage.getItem(PREFERENCES_STORAGE_KEY));
  } catch {
    return defaultPreferences();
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
