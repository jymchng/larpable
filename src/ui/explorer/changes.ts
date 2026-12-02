/**
 * The Explorer's change log (PRD 06 §6.12), folded from workspace events — never from assistant
 * prose and never from guesses.
 *
 * Attribution is exactly as strong as the event: `agent` events came from the agent's own tool
 * records, `ui` events from this app's calls, and `observed` events from reconciliation, which
 * knows *that* a file changed and not *who* changed it — so those are labelled "source unknown".
 * The latest event decides the label: a file the agent created and something else then modified
 * is no longer presented as the agent's.
 *
 * Renames are shown only where an event says so (the service's own rename/move); reconciliation
 * reports a rename done in a terminal as a deletion plus a creation, and this log does not
 * pretend otherwise.
 *
 * Previous content: the Explorer remembers the text of files it has read (bounded,
 * `SnapshotStore`), so a later modification can be diffed against what it last saw. That is the
 * only "history" there is; nothing here promises git or durable versions.
 */

import type { EventOrigin, WorkspaceEvent } from "@/workspace/types";
import { isWithin, remapPath } from "@/ui/explorer/paths";

export type ChangeKind = "created" | "modified" | "deleted" | "renamed";

export interface ChangeRecord {
  path: string;
  kind: ChangeKind;
  /** For renames and moves: where it was. */
  from?: string;
  isDirectory: boolean;
  origin: EventOrigin;
  /** Sequence number of the last event (ordering, newest first). */
  sequence: number;
}

export interface ChangeLog {
  records: ReadonlyMap<string, ChangeRecord>;
  sequence: number;
}

export const EMPTY_CHANGES: ChangeLog = { records: new Map(), sequence: 0 };

/** Cap on remembered records: a `npm install` observed by reconciliation must not grow without bound. */
export const MAX_CHANGE_RECORDS = 2_000;

export function recordEvent(log: ChangeLog, event: WorkspaceEvent): ChangeLog {
  if (event.type === "workspace.refreshed") return log;
  const records = new Map(log.records);
  const sequence = log.sequence + 1;
  const put = (record: Omit<ChangeRecord, "sequence">) => {
    records.delete(record.path);
    records.set(record.path, { ...record, sequence });
  };

  switch (event.type) {
    case "file.created":
    case "directory.created": {
      const previous = records.get(event.path);
      // Deleted and then created again: the path's content changed, it did not newly appear.
      const kind: ChangeKind = previous?.kind === "deleted" ? "modified" : "created";
      put({ path: event.path, kind, isDirectory: event.type === "directory.created", origin: event.origin });
      break;
    }
    case "file.updated": {
      const previous = records.get(event.path);
      const kind: ChangeKind = previous?.kind === "created" ? "created" : previous?.kind === "renamed" ? "renamed" : "modified";
      put({ path: event.path, kind, ...(previous?.from === undefined ? {} : { from: previous.from }), isDirectory: false, origin: event.origin });
      break;
    }
    case "file.deleted":
    case "directory.deleted": {
      const isDirectory = event.type === "directory.deleted";
      const previous = records.get(event.path);
      // A renamed entry that is then deleted is reported at the path it originally had.
      const originalPath = previous?.kind === "renamed" && previous.from !== undefined ? previous.from : event.path;
      for (const key of [...records.keys()]) if (isWithin(key, event.path)) records.delete(key);
      // Created and deleted inside the session: there is nothing left to show.
      if (previous?.kind !== "created") put({ path: originalPath, kind: "deleted", isDirectory, origin: event.origin });
      break;
    }
    case "file.renamed":
    case "file.moved": {
      const { from, to } = event;
      for (const [key, record] of [...records]) {
        const next = remapPath(key, from, to);
        if (next === null || key === from) continue;
        records.delete(key);
        records.set(next, { ...record, path: next });
      }
      const previous = records.get(from);
      records.delete(from);
      if (previous?.kind === "created") put({ path: to, kind: "created", isDirectory: previous.isDirectory, origin: event.origin });
      else put({ path: to, kind: "renamed", from: previous?.from ?? from, isDirectory: previous?.isDirectory ?? false, origin: event.origin });
      break;
    }
  }

  // Oldest records leave first when the bound is reached.
  while (records.size > MAX_CHANGE_RECORDS) {
    const oldest = records.keys().next().value as string;
    records.delete(oldest);
  }
  return { records, sequence };
}

export function originLabel(origin: EventOrigin): string {
  if (origin === "agent") return "by the agent";
  if (origin === "ui") return "by you in the Explorer";
  return "changed (source unknown)";
}

export function kindLabel(kind: ChangeKind): string {
  return kind === "created" ? "Created" : kind === "modified" ? "Modified" : kind === "deleted" ? "Deleted" : "Renamed";
}

export interface ChangeFilter {
  kind: ChangeKind | "all";
  origin: EventOrigin | "all";
  text: string;
}

export const DEFAULT_CHANGE_FILTER: ChangeFilter = { kind: "all", origin: "all", text: "" };

/** Newest first, filtered. */
export function filterChanges(log: ChangeLog, filter: ChangeFilter = DEFAULT_CHANGE_FILTER): ChangeRecord[] {
  const needle = filter.text.trim().toLowerCase();
  return [...log.records.values()]
    .filter((record) => filter.kind === "all" || record.kind === filter.kind)
    .filter((record) => filter.origin === "all" || record.origin === filter.origin)
    .filter((record) => needle === "" || record.path.toLowerCase().includes(needle) || (record.from?.toLowerCase().includes(needle) ?? false))
    .sort((a, b) => b.sequence - a.sequence);
}

/** Paths to badge in the tree (files and the folders that hold them). */
export function changedPaths(log: ChangeLog): Set<string> {
  const paths = new Set<string>();
  for (const record of log.records.values()) if (record.kind !== "deleted") paths.add(record.path);
  return paths;
}

/* --------------------------------------------------------------- snapshots */

export interface SnapshotStoreOptions {
  maxFiles?: number;
  maxBytesPerFile?: number;
}

/**
 * The text of files as the Explorer last read them, bounded (LRU by insertion), kept in memory
 * only. `previous` holds the text that was current *before* the latest observed modification,
 * which is what the change view diffs against.
 */
export class SnapshotStore {
  private readonly current = new Map<string, string>();
  private readonly previousText = new Map<string, string>();
  private readonly maxFiles: number;
  private readonly maxBytes: number;

  constructor(options: SnapshotStoreOptions = {}) {
    this.maxFiles = options.maxFiles ?? 64;
    this.maxBytes = options.maxBytesPerFile ?? 256 * 1024;
  }

  /** Remember what was just read or written. */
  remember(path: string, text: string): void {
    if (text.length > this.maxBytes) {
      this.current.delete(path);
      return;
    }
    this.current.delete(path);
    this.current.set(path, text);
    while (this.current.size > this.maxFiles) this.current.delete(this.current.keys().next().value as string);
  }

  /** The file changed outside the editor: what we knew becomes "previous". */
  markModified(path: string): void {
    const known = this.current.get(path);
    if (known === undefined) return;
    this.previousText.delete(path);
    this.previousText.set(path, known);
    while (this.previousText.size > this.maxFiles) this.previousText.delete(this.previousText.keys().next().value as string);
  }

  previous(path: string): string | undefined {
    return this.previousText.get(path);
  }

  known(path: string): string | undefined {
    return this.current.get(path);
  }

  rename(from: string, to: string): void {
    for (const map of [this.current, this.previousText]) {
      for (const [key, value] of [...map]) {
        const next = remapPath(key, from, to);
        if (next === null) continue;
        map.delete(key);
        map.set(next, value);
      }
    }
  }

  forget(path: string): void {
    for (const map of [this.current, this.previousText]) for (const key of [...map.keys()]) if (isWithin(key, path)) map.delete(key);
  }
}
