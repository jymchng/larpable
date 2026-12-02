import { describe, expect, it } from "vitest";

import {
  clampTreeWidth,
  DEFAULT_EXPLORER_STATE,
  DEFAULT_SEARCH_PREFERENCES,
  EXPLORER_LAYOUT_KEY,
  explorerStateKey,
  loadExplorerState,
  loadTreeWidth,
  parseExplorerState,
  parseSearchPreferences,
  parseSort,
  saveExplorerState,
  saveTreeWidth,
  TREE_WIDTH_DEFAULT,
  TREE_WIDTH_MAX,
  TREE_WIDTH_MIN,
} from "@/ui/explorer/persistence";
import { DEFAULT_SORT } from "@/ui/explorer/tree-state";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const throwing = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("quota");
  },
};

describe("explorer persistence", () => {
  it("round-trips a project's state under its own key, without contents", () => {
    const storage = memoryStorage();
    const state = {
      ...DEFAULT_EXPLORER_STATE,
      expanded: ["src"],
      selectedDirectory: "src",
      tabs: ["src/a.ts", "b.md"],
      activeTab: "b.md",
      sort: { key: "size", direction: "desc" } as const,
      showHidden: true,
      wordWrap: false,
      search: { mode: "content" as const, caseSensitive: true, regex: true, extensions: "ts" },
    };
    saveExplorerState("project-1", state, storage);
    expect([...storage.map.keys()]).toEqual([explorerStateKey("project-1")]);
    expect(explorerStateKey("project-1")).toBe("larpable.explorer.v1:project-1");
    expect(loadExplorerState("project-1", storage)).toEqual(state);
    expect(loadExplorerState("project-2", storage)).toEqual(DEFAULT_EXPLORER_STATE);
  });

  it("falls back on garbage, missing or failing storage", () => {
    expect(loadExplorerState("p", memoryStorage({ [explorerStateKey("p")]: "{not json" }))).toEqual(DEFAULT_EXPLORER_STATE);
    expect(loadExplorerState("p", null)).toEqual(DEFAULT_EXPLORER_STATE);
    expect(loadExplorerState("p", throwing)).toEqual(DEFAULT_EXPLORER_STATE);
    expect(() => saveExplorerState("p", DEFAULT_EXPLORER_STATE, throwing)).not.toThrow();
    expect(() => saveExplorerState("p", DEFAULT_EXPLORER_STATE, null)).not.toThrow();
    expect(parseExplorerState(null)).toEqual(DEFAULT_EXPLORER_STATE);
    expect(parseExplorerState([1, 2])).toEqual(DEFAULT_EXPLORER_STATE);
    expect(parseExplorerState("x")).toEqual(DEFAULT_EXPLORER_STATE);
  });

  it("drops traversal, absolute and malformed paths", () => {
    const parsed = parseExplorerState({
      expanded: ["src", "/etc", "../up", "a/../b", "", 7, "src", "ok\0bad"],
      selectedDirectory: "../x",
      tabs: ["a.ts", "/abs.ts", "x".repeat(2000), "a.ts"],
      activeTab: "/abs.ts",
    });
    expect(parsed.expanded).toEqual(["src"]);
    expect(parsed.selectedDirectory).toBe("");
    expect(parsed.tabs).toEqual(["a.ts"]);
    expect(parsed.activeTab).toBe("a.ts");
    expect(parseExplorerState({ tabs: "nope" }).tabs).toEqual([]);
    expect(parseExplorerState({ tabs: [], activeTab: "a" }).activeTab).toBeNull();
    expect(parseExplorerState({ tabs: Array.from({ length: 40 }, (_, i) => `f${String(i)}`) }).tabs).toHaveLength(30);
  });

  it("validates sort and search preferences", () => {
    expect(parseSort({ key: "size", direction: "asc" })).toEqual({ key: "size", direction: "asc" });
    expect(parseSort({ key: "colour", direction: "asc" })).toEqual(DEFAULT_SORT);
    expect(parseSort({ key: "name", direction: "sideways" })).toEqual(DEFAULT_SORT);
    expect(parseSort(null)).toEqual(DEFAULT_SORT);
    expect(parseSearchPreferences(undefined)).toEqual(DEFAULT_SEARCH_PREFERENCES);
    expect(parseSearchPreferences({ mode: "regexy", caseSensitive: "yes", regex: 1, extensions: 5 })).toEqual(DEFAULT_SEARCH_PREFERENCES);
    expect(parseSearchPreferences({ mode: "path", extensions: "x".repeat(500) }).extensions).toHaveLength(200);
    expect(parseExplorerState({ wordWrap: "no" }).wordWrap).toBe(true);
    expect(parseExplorerState({ showHidden: "yes" }).showHidden).toBe(false);
  });

  it("stores the tree width per user, clamped", () => {
    const storage = memoryStorage();
    expect(loadTreeWidth(storage)).toBe(TREE_WIDTH_DEFAULT);
    saveTreeWidth(9999, storage);
    expect(JSON.parse(storage.map.get(EXPLORER_LAYOUT_KEY)!)).toEqual({ treeWidth: TREE_WIDTH_MAX });
    expect(loadTreeWidth(storage)).toBe(TREE_WIDTH_MAX);
    saveTreeWidth(300.4, storage);
    expect(loadTreeWidth(storage)).toBe(300);
    expect(clampTreeWidth(1)).toBe(TREE_WIDTH_MIN);
    expect(clampTreeWidth("wide")).toBe(TREE_WIDTH_DEFAULT);
    expect(clampTreeWidth(Number.POSITIVE_INFINITY)).toBe(TREE_WIDTH_DEFAULT);
    expect(loadTreeWidth(memoryStorage({ [EXPLORER_LAYOUT_KEY]: "null" }))).toBe(TREE_WIDTH_DEFAULT);
    expect(loadTreeWidth(memoryStorage({ [EXPLORER_LAYOUT_KEY]: "{bad" }))).toBe(TREE_WIDTH_DEFAULT);
    expect(loadTreeWidth(null)).toBe(TREE_WIDTH_DEFAULT);
    expect(loadTreeWidth(throwing)).toBe(TREE_WIDTH_DEFAULT);
    expect(() => saveTreeWidth(300, throwing)).not.toThrow();
    expect(() => saveTreeWidth(300, null)).not.toThrow();
  });

  it("uses window.localStorage by default when present", () => {
    // Node environment: no window, so the default storage is null and nothing throws.
    expect(loadExplorerState("p")).toEqual(DEFAULT_EXPLORER_STATE);
    expect(loadTreeWidth()).toBe(TREE_WIDTH_DEFAULT);
    expect(() => saveExplorerState("p", DEFAULT_EXPLORER_STATE)).not.toThrow();
    expect(() => saveTreeWidth(200)).not.toThrow();
  });
});
