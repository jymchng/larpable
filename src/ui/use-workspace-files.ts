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
 */

import { useCallback, useEffect, useRef, useState } from "react";

import type { ExecutionEnvironment } from "@/env/execution";
import { joinGuestPath, relativeToWorkspace } from "@/env/paths";
import { buildFileTree, FILE_EXPLORER_IGNORED, FILE_TREE_MAX_NODES, type FlatEntry, type FileTreeNode } from "@/ui/files-tree";
import { copyWorkspacePath, createWorkspaceDirectory, createWorkspaceFile, deleteWorkspacePath, duplicateWorkspacePath, moveWorkspacePath, renameWorkspacePath, uploadWorkspaceFiles, readWorkspaceDirectory, saveWorkspaceText, type WorkspaceFileSystem } from "@/ui/file-operations";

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
}

/** How many observed changes the control keeps. The change explorer is a "what changed", not a log. */
const MAX_CHANGES = 50;

/** The reason printed when there is no machine to list. */
export const NO_WORKSPACE_REASON =
  "Files appear here once the Linux environment is ready and the project has been created.";

export function useWorkspaceFiles(options: UseWorkspaceFilesOptions): WorkspaceFilesControl {
  const { environment, pollMs = 2_500, now = Date.now } = options;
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

  const walk = useCallback(async (machine: ExecutionEnvironment): Promise<{ entries: FlatEntry[]; errors: string[] }> => {
    const root = machine.workspacePath;
    const ignore = new Set<string>(FILE_EXPLORER_IGNORED);
    const found: FlatEntry[] = [];
    const errors: string[] = [];
    const queue: string[] = [root];
    while (queue.length > 0 && found.length < FILE_TREE_MAX_NODES) {
      const directory = queue.shift() ?? "";
      let list;
      try {
        list = await machine.listFiles(directory);
      } catch (cause) {
        // A subdirectory that will not open is skipped, not fatal. The workspace root
        // failing is fatal: the whole listing is gone, and the caller must hear it
        // rather than silently showing the last good tree as if it were current.
        if (directory === root) throw cause;
        errors.push(`Could not list ${relativeToWorkspace(root, directory)}: ${cause instanceof Error ? cause.message : String(cause)}`);
        continue;
      }
      for (const entry of list) {
        const relative = relativeToWorkspace(root, entry.path);
        if (relative === "") continue;
        const segments = relative.split("/");
        if (segments.some((segment) => ignore.has(segment))) continue;
        found.push({ path: relative, kind: entry.kind, size: entry.size });
        if (entry.kind === "directory") queue.push(entry.path);
        if (found.length >= FILE_TREE_MAX_NODES) break;
      }
    }
    return { entries: found, errors };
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

  const readText = useCallback(
    async (path: string): Promise<string> => {
      if (environment === null) throw new Error(NO_WORKSPACE_REASON);
      const root = environment.workspacePath;
      const guest = path === "" ? root : joinGuestPath(root, path);
      const bytes = await environment.readFile(guest);
      return new TextDecoder().decode(bytes);
    },
    [environment],
  );

  const read = useCallback(
    async (path: string): Promise<Uint8Array> => {
      if (environment === null) throw new Error(NO_WORKSPACE_REASON);
      const root = environment.workspacePath;
      const guest = path === "" ? root : joinGuestPath(root, path);
      return environment.readFile(guest);
    },
    [environment],
  );

  const operationFs = useCallback((): WorkspaceFileSystem => {
    if (environment === null) throw new Error(NO_WORKSPACE_REASON);
    const guest = (path: string) => path === "" ? environment.workspacePath : joinGuestPath(environment.workspacePath, path);
    return {
      async listFiles(path) {
        return (await environment.listFiles(guest(path))).map((entry) => {
          const relative = relativeToWorkspace(environment.workspacePath, entry.path);
          if (relative === entry.path && entry.path !== environment.workspacePath) throw new Error(`Environment returned a path outside the workspace: ${entry.path}`);
          return { path: relative, kind: entry.kind === "symlink" ? "symlink" : entry.kind };
        });
      },
      readFile: (path) => environment.readFile(guest(path)),
      writeFile: (path, bytes) => environment.writeFile(guest(path), bytes),
      createDirectory: (path) => environment.createDirectory(guest(path)),
      removeFile: (path) => environment.removeFile(guest(path)),
    };
  }, [environment]);

  const runOperation = useCallback(async (action: (fs: WorkspaceFileSystem) => Promise<void>) => {
    try { await action(operationFs()); }
    finally { refresh(); }
  }, [operationFs, refresh]);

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
    createFile: (path, content) => runOperation((fs) => createWorkspaceFile(fs, path, content)),
    createDirectory: (path) => runOperation((fs) => createWorkspaceDirectory(fs, path)),
    renamePath: async (path, newName) => { const fs = operationFs(); const renamed = await renameWorkspacePath(fs, path, newName); refresh(); return renamed; },
    deletePath: (path) => runOperation((fs) => deleteWorkspacePath(fs, path)),
    duplicatePath: async (path) => { const fs = operationFs(); const copy = await duplicateWorkspacePath(fs, path); refresh(); return copy; },
    copyPath: (source, destination) => runOperation((fs) => copyWorkspacePath(fs, source, destination)),
    movePath: (source, destination) => runOperation((fs) => moveWorkspacePath(fs, source, destination)),
    uploadFiles: (directory, upload) => runOperation((fs) => uploadWorkspaceFiles(fs, directory, upload)),
    saveText: (path, expectedText, content) => runOperation((fs) => saveWorkspaceText(fs, path, expectedText, content)),
    readDirectory: (path) => readWorkspaceDirectory(operationFs(), path),
  };
}
