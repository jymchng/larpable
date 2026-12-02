/**
 * What the Explorer remembers between visits (PRD 06 §9): UI metadata only — expanded folders,
 * the selected folder, open tab *paths*, the active tab, sort and search preferences — scoped to
 * a project by `storageKey`. File contents are never written here: the workspace is the source
 * of truth and a restored tab re-reads its file.
 *
 * The tree width is a per-user layout preference, so it has its own unscoped key.
 *
 * localStorage is user input: everything is validated on read, and anything malformed falls
 * back to the default rather than crashing the Explorer.
 */

import type { SearchMode } from "@/workspace/types";
import { DEFAULT_SORT, type SortOrder } from "@/ui/explorer/tree-state";

export const EXPLORER_STATE_PREFIX = "larpable.explorer.v1:";
export const EXPLORER_LAYOUT_KEY = "larpable.explorer.layout.v1";

export interface SearchPreferences {
  mode: SearchMode;
  caseSensitive: boolean;
  regex: boolean;
  /** Comma-separated extensions as typed (`ts, tsx`). */
  extensions: string;
}

export const DEFAULT_SEARCH_PREFERENCES: SearchPreferences = { mode: "name", caseSensitive: false, regex: false, extensions: "" };

export interface PersistedExplorerState {
  expanded: string[];
  selectedDirectory: string;
  tabs: string[];
  activeTab: string | null;
  sort: SortOrder;
  showHidden: boolean;
  wordWrap: boolean;
  search: SearchPreferences;
}

export const DEFAULT_EXPLORER_STATE: PersistedExplorerState = {
  expanded: [],
  selectedDirectory: "",
  tabs: [],
  activeTab: null,
  sort: DEFAULT_SORT,
  showHidden: false,
  wordWrap: true,
  search: DEFAULT_SEARCH_PREFERENCES,
};

export const TREE_WIDTH_MIN = 180;
export const TREE_WIDTH_MAX = 640;
export const TREE_WIDTH_DEFAULT = 260;

const MAX_PATHS = 200;
const MAX_TABS = 30;

export function explorerStateKey(storageKey: string): string {
  return `${EXPLORER_STATE_PREFIX}${storageKey}`;
}

function isPath(value: unknown): value is string {
  return typeof value === "string" && value.length < 1024 && !value.startsWith("/") && !value.includes("\0") && !value.split("/").includes("..");
}

function pathList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => isPath(item) && item.length > 0))].slice(0, limit);
}

export function parseSort(value: unknown): SortOrder {
  if (typeof value !== "object" || value === null) return DEFAULT_SORT;
  const { key, direction } = value as { key?: unknown; direction?: unknown };
  const validKey = key === "name" || key === "type" || key === "modified" || key === "size";
  const validDirection = direction === "asc" || direction === "desc";
  return validKey && validDirection ? { key, direction } : DEFAULT_SORT;
}

export function parseSearchPreferences(value: unknown): SearchPreferences {
  if (typeof value !== "object" || value === null) return DEFAULT_SEARCH_PREFERENCES;
  const raw = value as Record<string, unknown>;
  return {
    mode: raw.mode === "name" || raw.mode === "path" || raw.mode === "content" ? raw.mode : DEFAULT_SEARCH_PREFERENCES.mode,
    caseSensitive: raw.caseSensitive === true,
    regex: raw.regex === true,
    extensions: typeof raw.extensions === "string" ? raw.extensions.slice(0, 200) : "",
  };
}

/** Validate a decoded value into a full state; never throws. */
export function parseExplorerState(value: unknown): PersistedExplorerState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULT_EXPLORER_STATE;
  const raw = value as Record<string, unknown>;
  const tabs = pathList(raw.tabs, MAX_TABS);
  return {
    expanded: pathList(raw.expanded, MAX_PATHS),
    selectedDirectory: isPath(raw.selectedDirectory) ? raw.selectedDirectory : "",
    tabs,
    activeTab: typeof raw.activeTab === "string" && tabs.includes(raw.activeTab) ? raw.activeTab : (tabs[0] ?? null),
    sort: parseSort(raw.sort),
    showHidden: raw.showHidden === true,
    wordWrap: raw.wordWrap !== false,
    search: parseSearchPreferences(raw.search),
  };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // storage disabled (privacy mode, sandboxed frame)
  }
}

export function loadExplorerState(storageKey: string, storage: StorageLike | null = defaultStorage()): PersistedExplorerState {
  if (storage === null) return DEFAULT_EXPLORER_STATE;
  try {
    const raw = storage.getItem(explorerStateKey(storageKey));
    return raw === null ? DEFAULT_EXPLORER_STATE : parseExplorerState(JSON.parse(raw));
  } catch {
    return DEFAULT_EXPLORER_STATE;
  }
}

export function saveExplorerState(storageKey: string, state: PersistedExplorerState, storage: StorageLike | null = defaultStorage()): void {
  if (storage === null) return;
  try {
    storage.setItem(explorerStateKey(storageKey), JSON.stringify(parseExplorerState(state)));
  } catch {
    // Quota or disabled storage: the Explorer still works, it just forgets.
  }
}

export function clampTreeWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return TREE_WIDTH_DEFAULT;
  return Math.round(Math.min(TREE_WIDTH_MAX, Math.max(TREE_WIDTH_MIN, value)));
}

export function loadTreeWidth(storage: StorageLike | null = defaultStorage()): number {
  if (storage === null) return TREE_WIDTH_DEFAULT;
  try {
    const raw = storage.getItem(EXPLORER_LAYOUT_KEY);
    if (raw === null) return TREE_WIDTH_DEFAULT;
    return clampTreeWidth((JSON.parse(raw) as { treeWidth?: unknown } | null)?.treeWidth);
  } catch {
    return TREE_WIDTH_DEFAULT;
  }
}

export function saveTreeWidth(width: number, storage: StorageLike | null = defaultStorage()): void {
  if (storage === null) return;
  try {
    storage.setItem(EXPLORER_LAYOUT_KEY, JSON.stringify({ treeWidth: clampTreeWidth(width) }));
  } catch {
    // See saveExplorerState.
  }
}
