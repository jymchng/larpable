/**
 * Reconciliation (PRD 06 §4.3, §8.4): converge on what the guest filesystem actually holds.
 *
 * Events only cover changes that went through the workspace service or the agent's tools. A
 * terminal `npm install`, a build writing `dist/`, a `git checkout` — nobody announces those.
 * So the service periodically takes a bounded snapshot of the tree, diffs it against the last
 * one, and publishes the difference as `observed` events.
 *
 * Two ways to take the snapshot, best first:
 *
 * 1. **One guest command**: `find <root> ( -name node_modules -o … ) -prune -o -exec stat -c
 *    "%Y %s %F %n" {} +`. One process, and it reports modification times, so a same-size
 *    edit (one character replaced) is still seen. Argv only, no shell.
 * 2. **The environment's own listing** (`listFiles`, breadth-first): no modification times,
 *    so only creation, deletion, kind and size changes are visible. Used when `find`/`stat`
 *    are missing or fail.
 *
 * Both skip the ignore list (any path segment) and stop at a node cap. A capped or partial
 * snapshot never produces deletions — a path missing from an incomplete listing is not
 * evidence that it is gone.
 *
 * Known limits, stated rather than hidden: guest mtimes have one-second resolution, so a
 * same-size rewrite within the same second as the previous snapshot is invisible until the
 * next change; and paths whose names contain a newline cannot be parsed from `find` output
 * and are dropped from that snapshot.
 */

import type { ExecutionEnvironment, FileKind } from "@/env/execution";
import { relativeToWorkspace } from "@/env/paths";

import { throwIfAborted } from "./errors";
import { createIgnoreMatcher, isSameOrDescendant } from "./paths";
import type { WorkspaceEntryKind, WorkspaceEvent } from "./types";

/** Default node cap for a reconciliation snapshot (matches the Explorer's `FILE_TREE_MAX_NODES`). */
export const RECONCILE_MAX_NODES = 2_000;

export interface WalkEntry {
  /** Workspace-relative. */
  path: string;
  kind: FileKind;
  size: number;
  /** Epoch ms, only from the guest's `stat`. */
  modifiedAt?: number;
}

export interface WalkResult {
  entries: WalkEntry[];
  /** Directories below the start that could not be listed (the walk went on without them). */
  errors: string[];
  /** True when the node cap stopped the walk early. */
  truncated: boolean;
}

export interface WalkOptions {
  /** Workspace-relative directory to start from. Default the root. */
  start?: string;
  /** Names to skip at any depth below `start` (globs `*`/`?` allowed). */
  ignore?: readonly string[];
  maxNodes?: number;
  signal?: AbortSignal;
}

/**
 * Breadth-first walk through `environment.listFiles`, bounded by `maxNodes`.
 *
 * A failure to list the start directory is thrown as-is (the caller decides how to word it);
 * a failure below it is recorded in `errors` and the walk continues — one unreadable folder
 * must not blank the whole tree. Entries whose guest path is outside the workspace are
 * dropped, whatever the environment returned.
 */
export async function walkWorkspace(environment: ExecutionEnvironment, options: WalkOptions = {}): Promise<WalkResult> {
  const root = environment.workspacePath;
  const start = options.start ?? "";
  const ignored = createIgnoreMatcher(options.ignore ?? []);
  const maxNodes = options.maxNodes ?? RECONCILE_MAX_NODES;
  const startGuest = start === "" ? root : `${root.replace(/\/+$/, "")}/${start}`;
  const found: WalkEntry[] = [];
  const errors: string[] = [];
  const queue: string[] = [startGuest];
  let truncated = false;

  while (queue.length > 0) {
    throwIfAborted(options.signal);
    const directory = queue.shift() as string;
    let list;
    try {
      list = await environment.listFiles(directory);
    } catch (cause) {
      if (directory === startGuest) throw cause;
      errors.push(`Could not list ${relativeToWorkspace(root, directory)}: ${cause instanceof Error ? cause.message : String(cause)}`);
      continue;
    }
    for (const entry of list) {
      const relative = relativeToWorkspace(root, entry.path);
      if (relative === "" || relative === entry.path) continue;
      if (start !== "" && !isSameOrDescendant(relative, start)) continue;
      const below = start === "" ? relative : relative.slice(start.length + 1);
      if (below.split("/").some(ignored)) continue;
      if (found.length >= maxNodes) {
        truncated = true;
        break;
      }
      found.push({ path: relative, kind: entry.kind, size: entry.size });
      if (entry.kind === "directory") queue.push(entry.path);
    }
    if (truncated) break;
  }
  return { entries: found, errors, truncated };
}

export interface FindSnapshotOptions {
  ignore: readonly string[];
  maxNodes: number;
  timeoutMs: number;
  maxBufferBytes: number;
  signal?: AbortSignal;
}

const FIND_LINE = /^(\d+) (\d+) ([^/]*?) (\/.*)$/;

function kindFromStat(type: string): WorkspaceEntryKind | null {
  if (type === "directory") return "directory";
  if (type === "symbolic link") return "symlink";
  if (type.startsWith("regular")) return "file";
  return null;
}

/**
 * The single-command snapshot. Resolves null when the guest cannot run it (missing tool,
 * unsupported flags, no output) so the caller falls back to the listing walk. Cancellation and
 * timeouts propagate as thrown errors.
 */
export async function snapshotWithFind(environment: ExecutionEnvironment, options: FindSnapshotOptions): Promise<WalkResult | null> {
  const root = environment.workspacePath;
  const prune: string[] = [];
  for (const name of options.ignore) {
    if (name === "") continue;
    if (prune.length > 0) prune.push("-o");
    prune.push("-name", name);
  }
  const args = [root, "-mindepth", "1", ...(prune.length > 0 ? ["(", ...prune, ")", "-prune", "-o"] : []), "-exec", "stat", "-c", "%Y %s %F %n", "{}", "+"];
  const result = await environment.executeArgv("find", args, {
    timeoutMs: options.timeoutMs,
    maxBufferBytes: options.maxBufferBytes,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  if (result.exitCode === 127 || result.exitCode === 126) return null;
  const lines = result.stdout.split("\n");
  // The last piece is either "" (output ended with a newline) or a line cut by the buffer cap.
  lines.pop();
  const entries: WalkEntry[] = [];
  let truncated = result.truncated;
  for (const line of lines) {
    const match = FIND_LINE.exec(line);
    if (match === null) continue;
    const kind = kindFromStat(match[3] as string);
    if (kind === null) continue;
    const relative = relativeToWorkspace(root, match[4] as string);
    if (relative === "" || relative === match[4]) continue;
    if (entries.length >= options.maxNodes) {
      truncated = true;
      break;
    }
    entries.push({ path: relative, kind, size: kind === "directory" ? 0 : Number(match[2]), modifiedAt: Number(match[1]) * 1000 });
  }
  if (entries.length === 0 && result.exitCode !== 0) return null;
  // A non-zero exit with output means some directory could not be read: usable, not complete.
  return { entries, errors: result.exitCode === 0 ? [] : [result.stderr.trim() || `find exited ${String(result.exitCode)}`], truncated };
}

/** One snapshot entry: what reconciliation compares. */
export interface SnapshotEntry {
  kind: WorkspaceEntryKind;
  size: number;
  modifiedAt?: number;
}

export interface Snapshot {
  entries: Map<string, SnapshotEntry>;
  /** False when capped or partially listed: deletions are not inferred from it. */
  complete: boolean;
}

export function toSnapshot(result: WalkResult): Snapshot {
  const entries = new Map<string, SnapshotEntry>();
  for (const entry of result.entries) {
    const value: SnapshotEntry = { kind: entry.kind, size: entry.kind === "directory" ? 0 : entry.size };
    if (entry.modifiedAt !== undefined) value.modifiedAt = entry.modifiedAt;
    entries.set(entry.path, value);
  }
  return { entries, complete: !result.truncated && result.errors.length === 0 };
}

function changed(before: SnapshotEntry, after: SnapshotEntry): boolean {
  if (before.kind === "directory") return false;
  if (before.size !== after.size) return true;
  return before.modifiedAt !== undefined && after.modifiedAt !== undefined && before.modifiedAt !== after.modifiedAt;
}

/**
 * The `observed` events between two snapshots, creations and updates first (parents before
 * children), deletions last (children before parents). `suppress(path)` skips paths whose
 * change the app already announced.
 */
export function diffSnapshots(before: Snapshot, after: Snapshot, suppress: (path: string) => boolean = () => false): WorkspaceEvent[] {
  const created: WorkspaceEvent[] = [];
  const deleted: WorkspaceEvent[] = [];
  const removal = (path: string, kind: WorkspaceEntryKind): WorkspaceEvent =>
    kind === "directory" ? { type: "directory.deleted", path, origin: "observed" } : { type: "file.deleted", path, origin: "observed" };
  const creation = (path: string, kind: WorkspaceEntryKind): WorkspaceEvent =>
    kind === "directory" ? { type: "directory.created", path, origin: "observed" } : { type: "file.created", path, origin: "observed" };

  for (const path of [...after.entries.keys()].sort()) {
    if (suppress(path)) continue;
    const next = after.entries.get(path) as SnapshotEntry;
    const previous = before.entries.get(path);
    if (previous === undefined) created.push(creation(path, next.kind));
    else if ((previous.kind === "directory") !== (next.kind === "directory")) {
      deleted.push(removal(path, previous.kind));
      created.push(creation(path, next.kind));
    } else if (changed(previous, next)) created.push({ type: "file.updated", path, origin: "observed" });
  }
  if (before.complete && after.complete) {
    for (const path of [...before.entries.keys()].sort().reverse()) {
      if (after.entries.has(path) || suppress(path)) continue;
      deleted.push(removal(path, (before.entries.get(path) as SnapshotEntry).kind));
    }
  }
  return [...deleted, ...created];
}

/**
 * Paths the app itself changed since a snapshot. A mark carries the generation it was made
 * in; a reconciliation started at generation G suppresses every mark and then clears only the
 * marks older than G, so a change made *while* it was walking (which the walk may or may not
 * have seen) is still suppressed by the next one.
 */
export class SelfChangeLedger {
  #generation = 0;
  readonly #exact = new Map<string, number>();
  readonly #subtree = new Map<string, number>();

  /** `subtree`: the path and everything below it (a moved, copied or deleted folder). */
  mark(path: string, subtree = false): void {
    (subtree ? this.#subtree : this.#exact).set(path, this.#generation);
  }

  /** Start a reconciliation: returns its generation. */
  begin(): number {
    this.#generation += 1;
    return this.#generation;
  }

  suppresses(path: string): boolean {
    if (this.#exact.has(path)) return true;
    for (const prefix of this.#subtree.keys()) if (isSameOrDescendant(path, prefix)) return true;
    return false;
  }

  /** Drop the marks made before `generation` began. */
  settle(generation: number): void {
    for (const map of [this.#exact, this.#subtree]) {
      for (const [path, made] of map) if (made < generation) map.delete(path);
    }
  }

  get size(): number {
    return this.#exact.size + this.#subtree.size;
  }
}
