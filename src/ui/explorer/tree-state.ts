/**
 * The Explorer's tree as pure data (PRD 06 §6.3, §11).
 *
 * The filesystem answers "what is in this directory"; the tree is a cache of those answers keyed
 * by directory, filled lazily as directories are expanded. Nothing here calls the service: the
 * component asks for a listing, records it with `setListing`, and renders `visibleRows`.
 *
 * Workspace events are applied incrementally (`applyEvent`): a deletion removes the entry from
 * its parent's cached listing at once, a rename remaps every cached key and expansion under the
 * old path, and anything whose metadata the event does not carry (a created file's size, an
 * updated file's modified time) marks only its *parent* directory for re-listing — never the
 * whole workspace.
 */

import type { WorkspaceEntry, WorkspaceEvent } from "@/workspace/types";
import { isWithin, nameOf, parentOf, remapPath } from "@/ui/explorer/paths";

export type DirectoryStatus = "loading" | "loaded" | "error";

export interface DirectoryListing {
  status: DirectoryStatus;
  entries: readonly WorkspaceEntry[];
  error?: string;
}

export interface TreeState {
  /** Cached listings by directory path (`""` is the root). */
  listings: ReadonlyMap<string, DirectoryListing>;
  expanded: ReadonlySet<string>;
}

export type SortKey = "name" | "type" | "modified" | "size";
export type SortDirection = "asc" | "desc";
export interface SortOrder {
  key: SortKey;
  direction: SortDirection;
}
export const DEFAULT_SORT: SortOrder = { key: "name", direction: "asc" };

export interface VisibilityOptions {
  showHidden: boolean;
  /** Names hidden wherever they appear (`node_modules`, `.git`, …). */
  ignored: readonly string[];
  sort: SortOrder;
}

export type TreeRow =
  | {
      type: "entry";
      path: string;
      name: string;
      kind: WorkspaceEntry["kind"];
      depth: number;
      size: number;
      modifiedAt?: number;
      /** Directories only. */
      expanded?: boolean;
      /** Directories only: the listing status when expanded. */
      status?: DirectoryStatus;
    }
  | { type: "loading" | "empty"; parent: string; depth: number }
  | { type: "error"; parent: string; depth: number; message: string };

export function createTreeState(expanded: Iterable<string> = []): TreeState {
  return { listings: new Map(), expanded: new Set(expanded) };
}

export function setLoading(state: TreeState, directory: string): TreeState {
  const listings = new Map(state.listings);
  const previous = listings.get(directory);
  // Keep the stale entries visible while a re-list is in flight: a refresh must not blank the tree.
  listings.set(directory, { status: previous?.status === "loaded" ? "loaded" : "loading", entries: previous?.entries ?? [] });
  return { ...state, listings };
}

export function setListing(state: TreeState, directory: string, entries: readonly WorkspaceEntry[]): TreeState {
  const listings = new Map(state.listings);
  listings.set(directory, { status: "loaded", entries });
  // A directory that vanished from its parent's listing takes its cached subtree with it.
  const present = new Set(entries.filter((entry) => entry.kind === "directory").map((entry) => entry.path));
  for (const key of [...listings.keys()]) {
    if (key !== directory && parentOf(key) === directory && !present.has(key)) dropSubtree(listings, key);
  }
  return { ...state, listings };
}

export function setListingError(state: TreeState, directory: string, message: string): TreeState {
  const listings = new Map(state.listings);
  listings.set(directory, { status: "error", entries: state.listings.get(directory)?.entries ?? [], error: message });
  return { ...state, listings };
}

export function isExpanded(state: TreeState, directory: string): boolean {
  return state.expanded.has(directory);
}

export function setExpanded(state: TreeState, directory: string, value: boolean): TreeState {
  if (state.expanded.has(directory) === value) return state;
  const expanded = new Set(state.expanded);
  if (value) expanded.add(directory);
  else expanded.delete(directory);
  return { ...state, expanded };
}

export function toggleExpanded(state: TreeState, directory: string): TreeState {
  return setExpanded(state, directory, !state.expanded.has(directory));
}

/** Expand every ancestor of `path` (and `path` itself when `includeSelf`). */
export function expandTo(state: TreeState, path: string, includeSelf = false): TreeState {
  const expanded = new Set(state.expanded);
  let current = includeSelf ? path : parentOf(path);
  while (current !== "") {
    expanded.add(current);
    current = parentOf(current);
  }
  return { ...state, expanded };
}

/** Directories that are expanded (or the root) but have no listing yet: what to load next. */
export function directoriesToLoad(state: TreeState): string[] {
  const wanted = ["", ...state.expanded];
  return wanted.filter((directory) => {
    if (state.listings.has(directory)) return false;
    // Only load an expanded directory whose ancestors are all expanded (it is actually visible).
    let current = parentOf(directory);
    while (directory !== "" && current !== "") {
      if (!state.expanded.has(current)) return false;
      current = parentOf(current);
    }
    return true;
  });
}

export function isHiddenName(name: string): boolean {
  return name.startsWith(".");
}

export function isIgnoredName(name: string, ignored: readonly string[]): boolean {
  return ignored.includes(name);
}

/** Directories first, always; then the chosen key; the name breaks every tie. */
export function sortEntries(entries: readonly WorkspaceEntry[], order: SortOrder = DEFAULT_SORT): WorkspaceEntry[] {
  const sign = order.direction === "asc" ? 1 : -1;
  const byName = (a: WorkspaceEntry, b: WorkspaceEntry) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  const typeOf = (entry: WorkspaceEntry) => {
    const dot = entry.name.lastIndexOf(".");
    return dot <= 0 ? "" : entry.name.slice(dot + 1).toLowerCase();
  };
  return [...entries].sort((a, b) => {
    const aDir = a.kind === "directory" ? 0 : 1;
    const bDir = b.kind === "directory" ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    let primary = 0;
    if (order.key === "type") primary = typeOf(a).localeCompare(typeOf(b));
    else if (order.key === "size") primary = a.size - b.size;
    else if (order.key === "modified") {
      // Unknown times sort last whatever the direction: they are not "oldest", they are unknown.
      if (a.modifiedAt === undefined && b.modifiedAt !== undefined) return 1;
      if (b.modifiedAt === undefined && a.modifiedAt !== undefined) return -1;
      primary = (a.modifiedAt ?? 0) - (b.modifiedAt ?? 0);
    }
    if (primary !== 0) return primary * sign;
    return byName(a, b) * (order.key === "name" ? sign : 1);
  });
}

export function visibleEntries(entries: readonly WorkspaceEntry[], options: VisibilityOptions): WorkspaceEntry[] {
  return sortEntries(
    entries.filter((entry) => !isIgnoredName(entry.name, options.ignored) && (options.showHidden || !isHiddenName(entry.name))),
    options.sort,
  );
}

/** The flattened, render-ready rows: what is on screen, in order. */
export function visibleRows(state: TreeState, options: VisibilityOptions): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (directory: string, depth: number) => {
    const listing = state.listings.get(directory);
    if (listing === undefined || (listing.status === "loading" && listing.entries.length === 0)) {
      rows.push({ type: "loading", parent: directory, depth });
      return;
    }
    if (listing.status === "error") {
      rows.push({ type: "error", parent: directory, depth, message: listing.error ?? "Could not list this folder." });
      return;
    }
    const entries = visibleEntries(listing.entries, options);
    if (entries.length === 0) {
      rows.push({ type: "empty", parent: directory, depth });
      return;
    }
    for (const entry of entries) {
      if (entry.kind === "directory") {
        const expanded = state.expanded.has(entry.path);
        const child = state.listings.get(entry.path);
        rows.push({
          type: "entry",
          path: entry.path,
          name: entry.name,
          kind: entry.kind,
          depth,
          size: entry.size,
          ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
          expanded,
          ...(child === undefined ? {} : { status: child.status }),
        });
        if (expanded) walk(entry.path, depth + 1);
      } else {
        rows.push({
          type: "entry",
          path: entry.path,
          name: entry.name,
          kind: entry.kind,
          depth,
          size: entry.size,
          ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
        });
      }
    }
  };
  walk("", 0);
  return rows;
}

/** The cached entry for a path, if its parent has been listed. */
export function findEntry(state: TreeState, path: string): WorkspaceEntry | undefined {
  return state.listings.get(parentOf(path))?.entries.find((entry) => entry.path === path);
}

/** Every directory the tree knows of (for the move dialog's suggestions). */
export function knownDirectories(state: TreeState): string[] {
  const directories = new Set<string>([""]);
  for (const listing of state.listings.values()) {
    for (const entry of listing.entries) if (entry.kind === "directory") directories.add(entry.path);
  }
  return [...directories].sort((a, b) => a.localeCompare(b));
}

/** Count of files in loaded listings (the status line's honest "files listed"). */
export function countListedFiles(state: TreeState): number {
  let count = 0;
  for (const listing of state.listings.values()) for (const entry of listing.entries) if (entry.kind !== "directory") count += 1;
  return count;
}

function dropSubtree(listings: Map<string, DirectoryListing>, directory: string): void {
  for (const key of [...listings.keys()]) if (isWithin(key, directory) && !(directory === "" && key === "")) listings.delete(key);
}

function removeEntry(listings: Map<string, DirectoryListing>, path: string): void {
  const parent = parentOf(path);
  const listing = listings.get(parent);
  if (listing === undefined) return;
  listings.set(parent, { ...listing, entries: listing.entries.filter((entry) => entry.path !== path) });
}

function remapSet(values: ReadonlySet<string>, from: string, to: string): Set<string> {
  const next = new Set<string>();
  for (const value of values) next.add(remapPath(value, from, to) ?? value);
  return next;
}

export interface EventResult {
  state: TreeState;
  /** Directories whose cached listing is stale and should be re-listed (loaded ones only). */
  relist: string[];
}

/**
 * Apply one workspace event. Pure; the caller re-lists `relist` (batched) afterwards.
 */
export function applyEvent(state: TreeState, event: WorkspaceEvent): EventResult {
  const relist = new Set<string>();
  const listings = new Map(state.listings);
  let expanded: ReadonlySet<string> = state.expanded;
  const markParent = (path: string) => {
    const parent = parentOf(path);
    if (listings.has(parent)) relist.add(parent);
  };

  switch (event.type) {
    case "file.created":
    case "directory.created":
    case "file.updated":
      markParent(event.path);
      break;
    case "file.deleted":
    case "directory.deleted": {
      removeEntry(listings, event.path);
      if (event.type === "directory.deleted") {
        dropSubtree(listings, event.path);
        expanded = new Set([...expanded].filter((path) => !isWithin(path, event.path)));
      }
      break;
    }
    case "file.renamed":
    case "file.moved": {
      const { from, to } = event;
      const moved = listings.get(parentOf(from))?.entries.find((entry) => entry.path === from);
      removeEntry(listings, from);
      // Cached listings under the old path move with it (their entries' paths too).
      for (const [key, listing] of [...listings]) {
        const next = remapPath(key, from, to);
        if (next === null) continue;
        listings.delete(key);
        listings.set(next, {
          ...listing,
          entries: listing.entries.map((entry) => ({ ...entry, path: remapPath(entry.path, from, to) ?? entry.path })),
        });
      }
      const target = listings.get(parentOf(to));
      if (target !== undefined && moved !== undefined && !target.entries.some((entry) => entry.path === to)) {
        // Show it at once under its new name; the re-list below brings the real metadata.
        listings.set(parentOf(to), { ...target, entries: [...target.entries, { ...moved, path: to, name: nameOf(to) }] });
      }
      expanded = remapSet(expanded, from, to);
      markParent(to);
      break;
    }
    case "workspace.refreshed":
      // The workspace answered a full reconciliation, so it is serving files now: a folder
      // that failed to list earlier (typically "the machine is not ready" during boot) is
      // listed again instead of keeping a stale error until the user presses Retry.
      for (const [directory, listing] of listings) if (listing.status === "error") relist.add(directory);
      break;
  }
  return { state: { listings, expanded }, relist: [...relist] };
}

/* -------------------------------------------------------------- selection */

export interface SelectionState {
  selected: ReadonlySet<string>;
  /** Where a Shift range starts. */
  anchor: string | null;
  /** The row that holds the roving tab stop. */
  focused: string | null;
}

export const EMPTY_SELECTION: SelectionState = { selected: new Set(), anchor: null, focused: null };

export interface SelectModifiers {
  /** Ctrl or Cmd: toggle this one. */
  toggle?: boolean;
  /** Shift: extend from the anchor. */
  range?: boolean;
}

export function entryPaths(rows: readonly TreeRow[]): string[] {
  return rows.flatMap((row) => (row.type === "entry" ? [row.path] : []));
}

export function selectPath(selection: SelectionState, rows: readonly TreeRow[], path: string, modifiers: SelectModifiers = {}): SelectionState {
  if (modifiers.range === true && selection.anchor !== null) {
    const order = entryPaths(rows);
    const from = order.indexOf(selection.anchor);
    const to = order.indexOf(path);
    if (from !== -1 && to !== -1) {
      const [start, end] = from <= to ? [from, to] : [to, from];
      const range = order.slice(start, end + 1);
      const selected = modifiers.toggle === true ? new Set([...selection.selected, ...range]) : new Set(range);
      return { selected, anchor: selection.anchor, focused: path };
    }
  }
  if (modifiers.toggle === true) {
    const selected = new Set(selection.selected);
    if (selected.has(path)) selected.delete(path);
    else selected.add(path);
    return { selected, anchor: path, focused: path };
  }
  return { selected: new Set([path]), anchor: path, focused: path };
}

/** Keep selection, anchor and focus correct after an event moved or removed entries. */
export function applyEventToSelection(selection: SelectionState, event: WorkspaceEvent): SelectionState {
  if (event.type === "file.renamed" || event.type === "file.moved") {
    const map = (path: string | null) => (path === null ? null : (remapPath(path, event.from, event.to) ?? path));
    return { selected: remapSet(selection.selected, event.from, event.to), anchor: map(selection.anchor), focused: map(selection.focused) };
  }
  if (event.type === "file.deleted" || event.type === "directory.deleted") {
    const gone = (path: string | null) => path !== null && isWithin(path, event.path);
    return {
      selected: new Set([...selection.selected].filter((path) => !isWithin(path, event.path))),
      anchor: gone(selection.anchor) ? null : selection.anchor,
      focused: gone(selection.focused) ? parentOf(event.path) || null : selection.focused,
    };
  }
  return selection;
}

/** The directory new files and uploads go to: the focused directory, a file's parent, or root. */
export function targetDirectory(state: TreeState, path: string | null): string {
  if (path === null || path === "") return "";
  if (state.expanded.has(path) || state.listings.has(path)) return path;
  const entry = findEntry(state, path);
  if (entry?.kind === "directory") return path;
  return parentOf(path);
}

/** Type-ahead: the next entry row after `from` whose name starts with `prefix`. */
export function typeAheadMatch(rows: readonly TreeRow[], from: string | null, prefix: string): string | null {
  const entries = rows.filter((row): row is Extract<TreeRow, { type: "entry" }> => row.type === "entry");
  if (entries.length === 0 || prefix.length === 0) return null;
  const start = from === null ? -1 : entries.findIndex((row) => row.path === from);
  const needle = prefix.toLowerCase();
  // A single key moves on to the next match; a longer prefix keeps refining the current one.
  const base = start === -1 ? 0 : start;
  const first = start === -1 || prefix.length > 1 ? 0 : 1;
  for (let offset = first; offset < first + entries.length; offset += 1) {
    const row = entries[(base + offset) % entries.length] as Extract<TreeRow, { type: "entry" }>;
    if (row.name.toLowerCase().startsWith(needle)) return row.path;
  }
  return null;
}
