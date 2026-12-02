import { describe, expect, it } from "vitest";

import type { WorkspaceEntry } from "@/workspace/types";
import {
  applyEvent,
  applyEventToSelection,
  countListedFiles,
  createTreeState,
  DEFAULT_SORT,
  directoriesToLoad,
  EMPTY_SELECTION,
  entryPaths,
  expandTo,
  findEntry,
  isExpanded,
  knownDirectories,
  selectPath,
  setExpanded,
  setListing,
  setListingError,
  setLoading,
  sortEntries,
  targetDirectory,
  toggleExpanded,
  typeAheadMatch,
  visibleEntries,
  visibleRows,
  type TreeState,
  type VisibilityOptions,
} from "@/ui/explorer/tree-state";

const file = (path: string, size = 1, modifiedAt?: number): WorkspaceEntry => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  kind: "file",
  size,
  ...(modifiedAt === undefined ? {} : { modifiedAt }),
});
const dir = (path: string): WorkspaceEntry => ({ path, name: path.slice(path.lastIndexOf("/") + 1), kind: "directory", size: 0 });

const opts: VisibilityOptions = { showHidden: false, ignored: ["node_modules"], sort: DEFAULT_SORT };

function sample(): TreeState {
  let state = createTreeState(["src", "src/lib"]);
  state = setListing(state, "", [dir("src"), dir("node_modules"), file(".env"), file("package.json")]);
  state = setListing(state, "src", [dir("src/lib"), file("src/App.tsx")]);
  state = setListing(state, "src/lib", [file("src/lib/a.ts")]);
  return state;
}

describe("tree listings and rows", () => {
  it("renders expanded directories, hides ignored and hidden names", () => {
    const rows = visibleRows(sample(), opts);
    expect(entryPaths(rows)).toEqual(["src", "src/lib", "src/lib/a.ts", "src/App.tsx", "package.json"]);
    const src = rows[0];
    expect(src).toMatchObject({ type: "entry", expanded: true, status: "loaded", depth: 0 });
    expect(rows[2]).toMatchObject({ depth: 2 });
    expect(entryPaths(visibleRows(sample(), { ...opts, showHidden: true }))).toContain(".env");
  });

  it("shows loading, empty and error placeholder rows", () => {
    let state = createTreeState();
    expect(visibleRows(state, opts)).toEqual([{ type: "loading", parent: "", depth: 0 }]);
    state = setLoading(state, "");
    expect(visibleRows(state, opts)[0]?.type).toBe("loading");
    state = setListing(state, "", []);
    expect(visibleRows(state, opts)).toEqual([{ type: "empty", parent: "", depth: 0 }]);
    state = setListingError(state, "", "boom");
    expect(visibleRows(state, opts)).toEqual([{ type: "error", parent: "", depth: 0, message: "boom" }]);
    // An expanded child without listing shows a loading row under it.
    state = setListing(createTreeState(["a"]), "", [dir("a")]);
    expect(visibleRows(state, opts)[1]).toEqual({ type: "loading", parent: "a", depth: 1 });
  });

  it("keeps stale entries visible while re-listing", () => {
    const state = setLoading(sample(), "src");
    expect(state.listings.get("src")?.status).toBe("loaded");
    expect(entryPaths(visibleRows(state, opts))).toContain("src/App.tsx");
  });

  it("drops cached subtrees of directories that vanished from a listing", () => {
    const state = setListing(sample(), "src", [file("src/App.tsx")]);
    expect(state.listings.has("src/lib")).toBe(false);
  });

  it("error keeps previous entries", () => {
    const state = setListingError(sample(), "src", "nope");
    expect(state.listings.get("src")).toMatchObject({ status: "error", error: "nope" });
    expect(state.listings.get("src")?.entries).toHaveLength(2);
    expect(setListingError(createTreeState(), "x", "e").listings.get("x")?.entries).toEqual([]);
  });

  it("expands, collapses and expands to a path", () => {
    let state = createTreeState();
    expect(setExpanded(state, "a", false)).toBe(state);
    state = toggleExpanded(state, "a");
    expect(isExpanded(state, "a")).toBe(true);
    state = toggleExpanded(state, "a");
    expect(isExpanded(state, "a")).toBe(false);
    state = expandTo(state, "a/b/c.ts");
    expect([...state.expanded].sort()).toEqual(["a", "a/b"]);
    state = expandTo(createTreeState(), "a/b", true);
    expect([...state.expanded].sort()).toEqual(["a", "a/b"]);
  });

  it("lists only visible unloaded directories to load", () => {
    expect(directoriesToLoad(createTreeState(["a", "b/c"]))).toEqual(["", "a"]);
    let state = setListing(createTreeState(["a", "a/b"]), "", [dir("a")]);
    expect(directoriesToLoad(state)).toEqual(["a", "a/b"]);
    state = setListing(state, "a", []);
    expect(directoriesToLoad(state)).toEqual(["a/b"]);
  });

  it("finds entries, known directories, counts files", () => {
    const state = sample();
    expect(findEntry(state, "src/App.tsx")?.kind).toBe("file");
    expect(findEntry(state, "nope/x")).toBeUndefined();
    expect(knownDirectories(state)).toEqual(["", "node_modules", "src", "src/lib"]);
    expect(countListedFiles(state)).toBe(4);
  });
});

describe("sorting", () => {
  const entries = [file("b.ts", 30, 3), file("a.md", 10), file("c.css", 20, 1), dir("zdir"), dir("adir")];

  it("puts directories first, then name with numeric collation", () => {
    expect(sortEntries(entries).map((e) => e.name)).toEqual(["adir", "zdir", "a.md", "b.ts", "c.css"]);
    expect(sortEntries([file("f10"), file("f2")]).map((e) => e.name)).toEqual(["f2", "f10"]);
    expect(sortEntries(entries, { key: "name", direction: "desc" }).map((e) => e.name)).toEqual(["zdir", "adir", "c.css", "b.ts", "a.md"]);
  });

  it("sorts by type, size and modified", () => {
    expect(sortEntries(entries, { key: "type", direction: "asc" }).map((e) => e.name)).toEqual(["adir", "zdir", "c.css", "a.md", "b.ts"]);
    expect(sortEntries(entries, { key: "size", direction: "desc" }).map((e) => e.name)).toEqual(["adir", "zdir", "b.ts", "c.css", "a.md"]);
    // Unknown modified times go last in both directions.
    expect(sortEntries(entries, { key: "modified", direction: "asc" }).map((e) => e.name)).toEqual(["adir", "zdir", "c.css", "b.ts", "a.md"]);
    expect(sortEntries(entries, { key: "modified", direction: "desc" }).map((e) => e.name)).toEqual(["adir", "zdir", "b.ts", "c.css", "a.md"]);
  });

  it("filters before sorting", () => {
    expect(visibleEntries([file(".x"), dir("node_modules"), file("a")], opts).map((e) => e.name)).toEqual(["a"]);
  });
});

describe("applyEvent", () => {
  it("marks only loaded parents for re-listing", () => {
    const state = sample();
    expect(applyEvent(state, { type: "file.created", path: "src/new.ts", origin: "ui" }).relist).toEqual(["src"]);
    expect(applyEvent(state, { type: "file.updated", path: "other/x.ts", origin: "observed" }).relist).toEqual([]);
    expect(applyEvent(state, { type: "directory.created", path: "newdir", origin: "agent" }).relist).toEqual([""]);
    const refreshed = applyEvent(state, { type: "workspace.refreshed", origin: "observed" });
    expect(refreshed.relist).toEqual([]);
  });

  it("removes deleted files at once", () => {
    const { state, relist } = applyEvent(sample(), { type: "file.deleted", path: "src/App.tsx", origin: "observed" });
    expect(relist).toEqual([]);
    expect(findEntry(state, "src/App.tsx")).toBeUndefined();
  });

  it("drops a deleted directory's cached subtree and expansion", () => {
    const { state } = applyEvent(sample(), { type: "directory.deleted", path: "src", origin: "ui" });
    expect(state.listings.has("src")).toBe(false);
    expect(state.listings.has("src/lib")).toBe(false);
    expect(state.expanded.size).toBe(0);
    expect(findEntry(state, "src")).toBeUndefined();
    expect(state.listings.has("")).toBe(true);
  });

  it("renames a directory: listings, entry paths and expansion follow", () => {
    const { state, relist } = applyEvent(sample(), { type: "file.renamed", from: "src", to: "app", origin: "ui" });
    expect(state.listings.has("src")).toBe(false);
    expect(state.listings.get("app")?.entries.map((e) => e.path)).toEqual(["app/lib", "app/App.tsx"]);
    expect(state.listings.get("app/lib")?.entries.map((e) => e.path)).toEqual(["app/lib/a.ts"]);
    expect([...state.expanded].sort()).toEqual(["app", "app/lib"]);
    expect(findEntry(state, "app")).toMatchObject({ name: "app", kind: "directory" });
    expect(relist).toEqual([""]);
    expect(entryPaths(visibleRows(state, opts))).toEqual(["app", "app/lib", "app/lib/a.ts", "app/App.tsx", "package.json"]);
  });

  it("moves a file between loaded directories", () => {
    const { state, relist } = applyEvent(sample(), { type: "file.moved", from: "src/App.tsx", to: "src/lib/App.tsx", origin: "ui" });
    expect(findEntry(state, "src/App.tsx")).toBeUndefined();
    expect(findEntry(state, "src/lib/App.tsx")?.name).toBe("App.tsx");
    expect(relist).toEqual(["src/lib"]);
  });

  it("moves into an unloaded directory without inventing a listing", () => {
    const { state, relist } = applyEvent(sample(), { type: "file.moved", from: "package.json", to: "other/package.json", origin: "ui" });
    expect(findEntry(state, "package.json")).toBeUndefined();
    expect(state.listings.has("other")).toBe(false);
    expect(relist).toEqual([]);
  });
});

describe("selection", () => {
  const rows = visibleRows(sample(), opts);

  it("selects single, toggles and ranges", () => {
    let selection = selectPath(EMPTY_SELECTION, rows, "src");
    expect([...selection.selected]).toEqual(["src"]);
    selection = selectPath(selection, rows, "src/App.tsx", { range: true });
    expect([...selection.selected]).toEqual(["src", "src/lib", "src/lib/a.ts", "src/App.tsx"]);
    expect(selection.anchor).toBe("src");
    expect(selection.focused).toBe("src/App.tsx");
    // Reverse range from the same anchor.
    selection = selectPath(selectPath(EMPTY_SELECTION, rows, "src/App.tsx"), rows, "src/lib", { range: true });
    expect([...selection.selected]).toEqual(["src/lib", "src/lib/a.ts", "src/App.tsx"]);
    // Toggle add/remove.
    selection = selectPath(selection, rows, "package.json", { toggle: true });
    expect(selection.selected.has("package.json")).toBe(true);
    selection = selectPath(selection, rows, "package.json", { toggle: true });
    expect(selection.selected.has("package.json")).toBe(false);
    // Ctrl+Shift adds the range to the existing selection.
    const added = selectPath({ selected: new Set(["package.json"]), anchor: "src", focused: "src" }, rows, "src/lib", { range: true, toggle: true });
    expect([...added.selected].sort()).toEqual(["package.json", "src", "src/lib"]);
  });

  it("falls back to single selection when the range anchor is unknown", () => {
    const selection = selectPath({ selected: new Set(), anchor: "gone", focused: null }, rows, "src", { range: true });
    expect([...selection.selected]).toEqual(["src"]);
  });

  it("follows renames and deletions", () => {
    const base = { selected: new Set(["src/App.tsx", "package.json"]), anchor: "src/App.tsx", focused: "src/lib/a.ts" };
    const renamed = applyEventToSelection(base, { type: "file.renamed", from: "src", to: "app", origin: "ui" });
    expect([...renamed.selected].sort()).toEqual(["app/App.tsx", "package.json"]);
    expect(renamed.anchor).toBe("app/App.tsx");
    expect(renamed.focused).toBe("app/lib/a.ts");
    const noAnchor = applyEventToSelection({ selected: new Set(), anchor: null, focused: null }, { type: "file.moved", from: "a", to: "b", origin: "ui" });
    expect(noAnchor.anchor).toBeNull();
    const deleted = applyEventToSelection(base, { type: "directory.deleted", path: "src/lib", origin: "observed" });
    expect([...deleted.selected].sort()).toEqual(["package.json", "src/App.tsx"]);
    expect(deleted.focused).toBe("src");
    expect(deleted.anchor).toBe("src/App.tsx");
    const top = applyEventToSelection({ selected: new Set(["a"]), anchor: "a", focused: "a" }, { type: "file.deleted", path: "a", origin: "ui" });
    expect(top).toEqual({ selected: new Set(), anchor: null, focused: null });
    expect(applyEventToSelection(base, { type: "file.updated", path: "x", origin: "ui" })).toBe(base);
  });

  it("chooses the target directory", () => {
    const state = sample();
    expect(targetDirectory(state, null)).toBe("");
    expect(targetDirectory(state, "")).toBe("");
    expect(targetDirectory(state, "src")).toBe("src");
    expect(targetDirectory(state, "src/App.tsx")).toBe("src");
    expect(targetDirectory(state, "node_modules")).toBe("node_modules");
    expect(targetDirectory(state, "package.json")).toBe("");
  });

  it("type-ahead cycles and refines", () => {
    const all = visibleRows(sample(), { ...opts, showHidden: true });
    expect(typeAheadMatch(all, null, "s")).toBe("src");
    expect(typeAheadMatch(all, "src", "s")).toBe("src");
    expect(typeAheadMatch(all, null, "a")).toBe("src/lib/a.ts");
    expect(typeAheadMatch(all, "src/lib/a.ts", "a")).toBe("src/App.tsx");
    expect(typeAheadMatch(all, "src/App.tsx", "a")).toBe("src/lib/a.ts");
    expect(typeAheadMatch(all, "src", "sr")).toBe("src");
    expect(typeAheadMatch(all, "src", "pa")).toBe("package.json");
    expect(typeAheadMatch(all, "src", "zz")).toBeNull();
    expect(typeAheadMatch(all, "src", "")).toBeNull();
    expect(typeAheadMatch([], null, "a")).toBeNull();
  });
});

describe("applyEvent: workspace.refreshed after a failed listing", () => {
  it("re-lists every folder whose listing failed (e.g. machine not ready during boot)", () => {
    const failed = setListingError(setListingError(sample(), "", "Could not list this folder: not ready."), "src", "nope");
    const result = applyEvent(failed, { type: "workspace.refreshed", origin: "observed" });
    expect(new Set(result.relist)).toEqual(new Set(["", "src"]));
  });

  it("re-lists nothing when every listing is healthy", () => {
    expect(applyEvent(sample(), { type: "workspace.refreshed", origin: "observed" }).relist).toEqual([]);
  });
});
