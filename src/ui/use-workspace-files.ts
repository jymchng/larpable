/**
 * The workspace listing behind the file explorer.
 *
 * The explorer must show the *actual guest filesystem* (UI PRD §9.2), and it must not
 * keep "an independent, potentially inconsistent copy" of it. So this hook does exactly
 * three things and nothing more:
 *
 * - **It walks the workspace** through the environment's own `listFiles`, with the same
 *   ignore list and cap as the tree builder (`files-tree.ts`) — a project, not a
 *   filesystem dump.
 * - **It diffs each poll against the last listing** to know which files changed since the
 *   previous look. That is the "modified-file indication" the explorer shows, computed
 *   from real listings rather than from what an assistant message claimed.
 * - **It re-lists on an interval** so guest-side edits (an `npm install` writing a
   lockfile, the agent editing a file in Linux) appear without a manual refresh, and it
 *   exposes `refresh()` for the person who does not want to wait.
 *
 * Reading a file goes to `readFile` at call time — a viewer that cached contents would
 * show stale code after the very next build.
 *
 * Mutations (create, rename, move, copy, duplicate, delete, upload, save, folder download)
 * are not implemented here: they go through the workspace service (`src/workspace/service.ts`,
 * the one implementation), either the one passed in `service` or one this hook creates for
 * `environment`. Their failures are `WorkspaceError`s with a `code`. The listing below is the
 * same bounded walk the service's reconciliation uses (`walkWorkspace`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ExecutionEnvironment } from "@/env/execution";
import { buildFileTree, FILE_EXPLORER_IGNORED, FILE_TREE_MAX_NODES, type FlatEntry, type FileTreeNode } from "@/ui/files-tree";
import { WorkspaceError } from "@/workspace/errors";
import { normalizePath, toGuestPath } from "@/workspace/paths";
import { walkWorkspace } from "@/workspace/reconcile";
import { createWorkspaceService } from "@/workspace/service";
import type { WorkspaceService } from "@/workspace/types";
import { versionOf } from "@/workspace/version";

/** One observed change between two listings, newest first in the control's list. */
export interface FileChange {
  path: string;
  kind: "write" | "delete";
  at: number;
}

export interface UseWorkspaceFilesOptions {
  environment: ExecutionEnvironment | null;
  /** Poll interval. Default 2 500 ms; 0 disables polling (tests drive refresh() by hand). */
  pollMs?: number;
  /** Injectable clock for change timestamps. */
  now?: () => number;
  /**
   * The app's shared workspace service. Omitted: the hook creates one for `environment`.
   * Events from it (origin `ui`/`agent`) trigger an immediate re-list.
   */
  service?: WorkspaceService | null;
}

export interface WorkspaceFilesControl {
  /** The flat listing the tree is built from. Empty when there is nothing to list. */
  entries: FlatEntry[];
  /** The tree, built here so every consumer agrees on one shape. */
  tree: FileTreeNode[];
  /** Changes observed since the hook first looked, newest first. Capped at 50. */
  changes: FileChange[];
  /** Why nothing can be listed (no machine), or null. */
  unavailable: string | null;
  /** Listing failures; nested failures retain the partial tree, root failures keep last good tree. */
  error: string | null;
  /** Walk again now. */
  refresh: () => void;
  /** Read a file's text at call time. Rejects with the guest's own error on failure. */
  readText: (path: string) => Promise<string>;
  /** Read a file's bytes at call time — the viewer's way to detect binary content. */
  read: (path: string) => Promise<Uint8Array>;
  /** Guest-absolute workspace root, or null before boot. */
  workspaceRoot: string | null;
  createFile(path: string, content?: string): Promise<void>;
  createDirectory(path: string): Promise<void>;
  renamePath(path: string, newName: string): Promise<string>;
  deletePath(path: string): Promise<void>;
  duplicatePath(path: string): Promise<string>;
  copyPath(source: string, destination: string): Promise<void>;
  movePath(source: string, destination: string): Promise<void>;
  uploadFiles(directory: string, files: readonly { path: string; bytes: Uint8Array }[]): Promise<void>;
  saveText(path: string, expectedText: string, content: string): Promise<void>;
  readDirectory(path: string): Promise<{ path: string; bytes: Uint8Array }[]>;
  /** The service the mutations go through, or null before boot. */
  service: WorkspaceService | null;
}

/** How many observed changes the control keeps. The change explorer is a "what changed", not a log. */
const MAX_CHANGES = 50;

/** The reason printed when there is no machine to list. */
export const NO_WORKSPACE_REASON =
  "Files appear here once the Linux environment is ready and the project has been created.";

export function useWorkspaceFiles(options: UseWorkspaceFilesOptions): WorkspaceFilesControl {
  const { environment, pollMs = 2_500, now = Date.now } = options;
  const provided = options.service;
  const service = useMemo<WorkspaceService | null>(
    () => (provided !== undefined ? provided : environment === null ? null : createWorkspaceService(environment)),
    [environment, provided],
  );
  const [entries, setEntries] = useState<FlatEntry[]>([]);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // The injectable clock is read through a ref: it must not re-arm the scan effect (an
  // inline arrow at the call site would re-run this effect on every render). Same for
  // the walk, which is stable but costs nothing to keep out of the dependency list.
  const nowRef = useRef(now);
  nowRef.current = now;

  const refresh = useCallback(() => setTick((value) => value + 1), []);

  // The listing the last diff was computed against. Kept in a ref: it is state the next
  // poll needs, but nothing renders it directly.
  const previous = useRef<Map<string, FlatEntry> | null>(null);

  // A subdirectory that will not open is skipped and reported; the workspace root failing is
  // thrown, so the caller hears it rather than silently showing the last good tree.
  const walk = useCallback(async (machine: ExecutionEnvironment): Promise<{ entries: FlatEntry[]; errors: string[] }> => {
    const result = await walkWorkspace(machine, { ignore: FILE_EXPLORER_IGNORED, maxNodes: FILE_TREE_MAX_NODES });
    return { entries: result.entries.map(({ path, kind, size }) => ({ path, kind, size })), errors: result.errors };
  }, []);

  useEffect(() => {
    if (environment === null) {
      previous.current = null;
      // Same-value bail-outs, not fresh arrays: the effect re-runs whenever its caller's
      // callbacks change identity, and a fresh `[]` here would be a re-render feeding
      // itself — an infinite loop the browser only survives because it crashes first.
      setEntries((current) => (current.length === 0 ? current : []));
      setChanges((current) => (current.length === 0 ? current : []));
      setError((current) => (current === null ? current : null));
      return;
    }

    let cancelled = false;

    const scan = async () => {
      try {
        const result = await walk(environment);
        if (cancelled) return;
        const next = result.entries;
        // Diff against the previous listing: writes are adds, size changes and kind
        // changes; deletes are paths that vanished. Sizes are from the listing, so this
        // is cheap — and it is an indication, not a diff viewer's word-for-word truth.
        const before = previous.current;
        const after = new Map(next.map((entry) => [entry.path, entry]));
        const observed: FileChange[] = [];
        if (before !== null) {
          for (const [path, entry] of after) {
            const old = before.get(path);
            if (old === undefined || old.size !== entry.size || old.kind !== entry.kind) {
              observed.push({ path, kind: "write", at: nowRef.current() });
            }
          }
          for (const path of before.keys()) {
            if (!after.has(path)) observed.push({ path, kind: "delete", at: nowRef.current() });
          }
        }
        previous.current = after;
        setError(result.errors.length ? result.errors.join("\n") : null);
        setEntries(next);
        if (observed.length > 0) {
          setChanges((current) =>
            [...observed.reverse(), ...current].slice(0, MAX_CHANGES),
          );
        }
      } catch (cause) {
        if (cancelled) return;
        // A failed poll keeps the last good listing (a build in flight must not blank the
        // explorer) and says so, rather than quietly showing stale files.
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    };

    void scan();
    if (pollMs <= 0) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => void scan(), pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [environment, pollMs, tick, walk]);

  // Re-list as soon as the app (or the agent's tools) changed something through the service.
  useEffect(() => {
    if (service === null) return;
    return service.subscribe((event) => {
      if (event.origin !== "observed") refresh();
    });
  }, [service, refresh]);

  // Plain reads stay direct (confined by the same path rules): they need no version and must
  // keep working on environments that only offer `readFile`.
  const read = useCallback(
    async (path: string): Promise<Uint8Array> => {
      if (environment === null) throw new WorkspaceError("UNAVAILABLE", NO_WORKSPACE_REASON);
      return environment.readFile(toGuestPath(environment.workspacePath, normalizePath(path)));
    },
    [environment],
  );

  const readText = useCallback(async (path: string): Promise<string> => new TextDecoder().decode(await read(path)), [read]);

  const requireService = useCallback((): WorkspaceService => {
    if (service === null) throw new WorkspaceError("UNAVAILABLE", NO_WORKSPACE_REASON);
    return service;
  }, [service]);

  /** Run a mutation through the service, then re-list whatever happened. */
  const run = useCallback(async <T,>(action: (workspace: WorkspaceService) => Promise<T>): Promise<T> => {
    try {
      return await action(requireService());
    } finally {
      refresh();
    }
  }, [requireService, refresh]);

  return {
    entries,
    tree: buildFileTree(entries),
    changes,
    unavailable: environment === null ? NO_WORKSPACE_REASON : null,
    error,
    refresh,
    readText,
    read,
    workspaceRoot: environment?.workspacePath ?? null,
    createFile: (path, content) => run(async (workspace) => { await workspace.createFile(path, content ?? ""); }),
    createDirectory: (path) => run((workspace) => workspace.createDirectory(path)),
    renamePath: (path, newName) => run((workspace) => workspace.rename(path, newName)),
    deletePath: (path) => run((workspace) => workspace.delete(path)),
    duplicatePath: (path) => run((workspace) => workspace.duplicate(path)),
    copyPath: (source, destination) => run((workspace) => workspace.copy(source, destination)),
    movePath: (source, destination) => run((workspace) => workspace.move(source, destination)),
    uploadFiles: (directory, upload) => run(async (workspace) => { await workspace.upload(directory, upload); }),
    // The text the editor loaded *is* its version: the service refuses with CONFLICT when the
    // file no longer holds exactly those bytes.
    saveText: (path, expectedText, content) =>
      run(async (workspace) => { await workspace.write(path, content, { expectedVersion: await versionOf(expectedText) }); }),
    readDirectory: async (path) => await requireService().readTree(path),
    service,
  };
}
