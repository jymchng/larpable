/**
 * The workspace service (PRD 06 §4.2): the one application-level API over the guest
 * filesystem. The Explorer, the Composer and the legacy `useWorkspaceFiles` hook all go
 * through it; nothing here keeps a copy of file contents.
 *
 * Every call ends in the `ExecutionEnvironment`:
 *
 * - **Primitives** (`readFile`, `writeFile`, `listFiles`, `createDirectory`, `removeFile`)
 *   for reads, writes, listings and single-entry removal. In the browser they act on the
 *   host-side `MemoryFs` that is mounted at the workspace root, so they cannot reach outside
 *   it whatever a symlink inside points at.
 * - **Guest commands**, argv only, for what has no primitive or would cost thousands of
 *   primitive calls: `stat -c %Y` (modification time), `mv -n -T` (move/rename), `cp -R -P`
 *   (copy), `rm -rf` (directory delete), `find … -exec stat` (reconciliation), `rg`/`grep`
 *   (content search). Each has a primitive fallback (`src/ui/file-operations.ts` composes
 *   copy/move/delete from primitives), used when the program is missing or fails without
 *   having changed anything. Guest programs *do* follow symlinks, so before running one the
 *   service refuses (`INVALID_PATH`) when an ancestor of a source or destination is a
 *   symlink; a symlink that is itself the source is moved/copied as a link (`-T`, `-P`).
 *   The limit: a symlink swapped in by another process between that check and the command
 *   is not detected.
 *
 * Mutations emit their event (origin `ui`) only after the environment confirmed them, and
 * mark the affected paths so reconciliation does not announce the same change again as
 * `observed`.
 */

import type { ExecutionEnvironment, FileEntry } from "@/env/execution";
import {
  copyWorkspacePath,
  deleteWorkspacePath,
  moveWorkspacePath,
  type WorkspaceFileSystem,
} from "@/ui/file-operations";

import { throwIfAborted, toWorkspaceError, WorkspaceError } from "./errors";
import { createEventHub } from "./events";
import { runGuestCommand } from "./guest";
import {
  ancestorsOf,
  baseName,
  fromGuestPath,
  isSameOrDescendant,
  joinPath,
  normalizePath,
  parentPath,
  toGuestPath,
  validateName,
} from "./paths";
import {
  diffSnapshots,
  RECONCILE_MAX_NODES,
  SelfChangeLedger,
  snapshotWithFind,
  toSnapshot,
  walkWorkspace,
  type Snapshot,
  type WalkResult,
} from "./reconcile";
import { DEFAULT_SEARCH_LIMITS, searchWorkspace, type SearchLimits } from "./search";
import {
  DEFAULT_IGNORED,
  type FileStat,
  type FileVersion,
  type OperationOptions,
  type WorkspaceEntry,
  type WorkspaceEvent,
  type WorkspaceService,
} from "./types";
import { sameVersion, versionOf } from "./version";

export interface WorkspaceServiceOptions {
  /** Largest file `read`/`readText` return without an explicit `maxBytes`. Default 50 MiB. */
  maxReadBytes?: number;
  /** `stat` includes a content version for files up to this size. Default 8 MiB. */
  statVersionMaxBytes?: number;
  /** Budget for `mv`/`cp`/`rm`. Default 60 s. */
  commandTimeoutMs?: number;
  /** Budget for `stat`. Default 5 s. */
  statTimeoutMs?: number;
  /** Use guest programs at all. Default true; false forces the primitive paths. */
  guestCommands?: boolean;
  upload?: { maxFiles?: number; maxTotalBytes?: number };
  readTree?: { maxFiles?: number; maxBytes?: number };
  reconcile?: {
    maxNodes?: number;
    ignore?: readonly string[];
    /** Try the single `find` command first. Default true. */
    useFind?: boolean;
    timeoutMs?: number;
    maxBufferBytes?: number;
  };
  search?: Partial<SearchLimits>;
}

export const DEFAULT_MAX_READ_BYTES = 50 * 1024 * 1024;
export const DEFAULT_UPLOAD_MAX_FILES = 1_000;
export const DEFAULT_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const DEFAULT_TREE_MAX_FILES = 5_000;
export const DEFAULT_TREE_MAX_BYTES = 64 * 1024 * 1024;
const MAX_DUPLICATE_ATTEMPTS = 1_000;

type AgentChange = Parameters<WorkspaceService["noteAgentChange"]>[0];

const encoder = new TextEncoder();

function sortEntries(entries: WorkspaceEntry[]): WorkspaceEntry[] {
  return entries.sort((a, b) => (a.kind === "directory") === (b.kind === "directory") ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1);
}

export function createWorkspaceService(environment: ExecutionEnvironment | null, options: WorkspaceServiceOptions = {}): WorkspaceService {
  const hub = createEventHub<WorkspaceEvent>();
  const ledger = new SelfChangeLedger();
  const root = environment?.workspacePath ?? "/workspace";
  const maxReadBytes = options.maxReadBytes ?? DEFAULT_MAX_READ_BYTES;
  const statVersionMaxBytes = options.statVersionMaxBytes ?? 8 * 1024 * 1024;
  const commandTimeoutMs = options.commandTimeoutMs ?? 60_000;
  const statTimeoutMs = options.statTimeoutMs ?? 5_000;
  const guestCommands = options.guestCommands !== false;
  const reconcileIgnore = options.reconcile?.ignore ?? DEFAULT_IGNORED;
  const reconcileMaxNodes = options.reconcile?.maxNodes ?? RECONCILE_MAX_NODES;
  const searchLimits: SearchLimits = { ...DEFAULT_SEARCH_LIMITS, ...options.search };

  let statUsable = guestCommands;
  let findUsable = guestCommands && options.reconcile?.useFind !== false;
  let previous: Snapshot | null = null;
  let inflight: Promise<void> | null = null;

  const available = (): boolean => environment !== null && environment.status() === "ready";

  /** The environment, ready, or `UNAVAILABLE`; and `CANCELLED` if the signal already fired. */
  const ready = (signal?: AbortSignal): ExecutionEnvironment => {
    if (environment === null || !available()) throw new WorkspaceError("UNAVAILABLE", "The Linux machine is not ready.");
    throwIfAborted(signal);
    return environment;
  };

  const guest = (relative: string) => toGuestPath(root, relative);

  async function call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw toWorkspaceError(error);
    }
  }

  const emit = (event: WorkspaceEvent) => hub.emit(event);

  const toEntry = (entry: FileEntry): WorkspaceEntry | null => {
    const path = fromGuestPath(root, entry.path);
    if (path === null || path === "") return null;
    return { path, name: baseName(path), kind: entry.kind, size: entry.kind === "directory" ? 0 : entry.size };
  };

  const rootEntry = (): WorkspaceEntry => ({ path: "", name: "", kind: "directory", size: 0 });

  /** The entry at `relative`, or null when it (or a parent) does not exist. */
  async function lookup(env: ExecutionEnvironment, relative: string, signal?: AbortSignal): Promise<WorkspaceEntry | null> {
    throwIfAborted(signal);
    if (relative === "") return rootEntry();
    let listing: FileEntry[];
    try {
      listing = await env.listFiles(guest(parentPath(relative)));
    } catch (error) {
      const mapped = toWorkspaceError(error);
      if (mapped.code === "NOT_FOUND" || mapped.code === "NOT_A_DIRECTORY") return null;
      throw mapped;
    }
    const name = baseName(relative);
    const found = listing.find((entry) => entry.name === name);
    return found === undefined ? null : toEntry(found);
  }

  /**
   * Check the ancestors of `relative`, outermost first: a file in the way is
   * `NOT_A_DIRECTORY`; a symlink is `INVALID_PATH` when a guest program will touch the path.
   * Returns the ancestors that do not exist yet.
   */
  async function inspectAncestors(env: ExecutionEnvironment, relative: string, rejectSymlinks: boolean, signal?: AbortSignal): Promise<string[]> {
    const missing: string[] = [];
    for (const ancestor of ancestorsOf(relative)) {
      if (missing.length > 0) {
        missing.push(ancestor);
        continue;
      }
      const entry = await lookup(env, ancestor, signal);
      if (entry === null) missing.push(ancestor);
      else if (entry.kind === "file") throw new WorkspaceError("NOT_A_DIRECTORY", `${ancestor} is a file, not a folder.`);
      else if (entry.kind === "symlink" && rejectSymlinks) throw new WorkspaceError("INVALID_PATH", `${ancestor} is a symbolic link; the operation would leave the workspace.`);
    }
    return missing;
  }

  /** Create `relative`'s parent (and its parents) when missing; marks what it created. */
  async function ensureParent(env: ExecutionEnvironment, relative: string, missing: readonly string[]): Promise<void> {
    if (missing.length === 0) return;
    await call(() => env.createDirectory(guest(parentPath(relative))));
    for (const directory of missing) ledger.mark(directory);
  }

  /** `file-operations.ts`'s primitive interface over the environment, honouring `signal`. */
  const primitives = (env: ExecutionEnvironment, signal?: AbortSignal): WorkspaceFileSystem => ({
    listFiles: (path) =>
      call(async () => {
        throwIfAborted(signal);
        const entries = await env.listFiles(guest(path));
        return entries.flatMap((entry) => {
          const mapped = toEntry(entry);
          return mapped === null ? [] : [{ path: mapped.path, kind: mapped.kind }];
        });
      }),
    readFile: (path) =>
      call(async () => {
        throwIfAborted(signal);
        return await env.readFile(guest(path));
      }),
    writeFile: (path, bytes) =>
      call(async () => {
        throwIfAborted(signal);
        await env.writeFile(guest(path), bytes);
      }),
    createDirectory: (path) =>
      call(async () => {
        throwIfAborted(signal);
        await env.createDirectory(guest(path));
      }),
    removeFile: (path) =>
      call(async () => {
        throwIfAborted(signal);
        await env.removeFile(guest(path));
      }),
  });

  async function guestModifiedAt(env: ExecutionEnvironment, relative: string, signal?: AbortSignal): Promise<number | undefined> {
    if (!statUsable) return undefined;
    const outcome = await runGuestCommand(env, "stat", ["-c", "%Y", "--", guest(relative)], { timeoutMs: statTimeoutMs, ...(signal === undefined ? {} : { signal }) });
    if (outcome.kind === "missing") {
      statUsable = false;
      return undefined;
    }
    if (outcome.kind !== "ran" || outcome.result.exitCode !== 0) return undefined;
    const text = outcome.result.stdout.trim();
    return /^\d+$/.test(text) ? Number(text) * 1000 : undefined;
  }

  async function readChecked(env: ExecutionEnvironment, relative: string, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (relative === "") throw new WorkspaceError("IS_A_DIRECTORY", "The workspace root is a folder.");
    const entry = await lookup(env, relative, signal);
    if (entry === null) throw new WorkspaceError("NOT_FOUND", `${relative} does not exist.`);
    if (entry.kind === "directory") throw new WorkspaceError("IS_A_DIRECTORY", `${relative} is a folder.`);
    if (entry.size > limit) throw new WorkspaceError("TOO_LARGE", `${relative} is ${String(entry.size)} bytes; the limit is ${String(limit)}.`);
    throwIfAborted(signal);
    const bytes = await call(() => env.readFile(guest(relative)));
    if (bytes.byteLength > limit) throw new WorkspaceError("TOO_LARGE", `${relative} is ${String(bytes.byteLength)} bytes; the limit is ${String(limit)}.`);
    return bytes;
  }

  /** Delete without an event (used by `delete` and by `copy` with `overwrite`). */
  async function remove(env: ExecutionEnvironment, relative: string, entry: WorkspaceEntry, signal?: AbortSignal): Promise<void> {
    if (entry.kind !== "directory") {
      throwIfAborted(signal);
      await call(() => env.removeFile(guest(relative)));
      return;
    }
    if (guestCommands) {
      await inspectAncestors(env, relative, true, signal);
      const outcome = await runGuestCommand(env, "rm", ["-rf", "--", guest(relative)], { timeoutMs: commandTimeoutMs, ...(signal === undefined ? {} : { signal }) });
      if (outcome.kind === "timeout") throw new WorkspaceError("TIMEOUT", `Deleting ${relative} timed out; part of it may remain.`);
      if (outcome.kind === "ran" && (await lookup(env, relative, signal)) === null) return;
    }
    // Missing `rm`, or it left something behind: finish through the primitives.
    await call(() => deleteWorkspacePath(primitives(env, signal), relative));
  }

  async function moveImpl(source: string, target: string, signal?: AbortSignal): Promise<void> {
    const env = ready(signal);
    if (target === source || isSameOrDescendant(target, source)) throw new WorkspaceError("INVALID_PATH", "Cannot move a folder into itself.");
    const entry = await lookup(env, source, signal);
    if (entry === null) throw new WorkspaceError("NOT_FOUND", `${source} does not exist.`);
    if ((await lookup(env, target, signal)) !== null) throw new WorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
    await inspectAncestors(env, source, guestCommands, signal);
    const missing = await inspectAncestors(env, target, guestCommands, signal);
    await ensureParent(env, target, missing);

    let moved = false;
    if (guestCommands) {
      const outcome = await runGuestCommand(env, "mv", ["-n", "-T", "--", guest(source), guest(target)], { timeoutMs: commandTimeoutMs, ...(signal === undefined ? {} : { signal }) });
      if (outcome.kind === "timeout") {
        ledger.mark(source, true);
        ledger.mark(target, true);
        throw new WorkspaceError("TIMEOUT", `Moving ${source} timed out.`);
      }
      if (outcome.kind === "ran") {
        const arrived = (await lookup(env, target, signal)) !== null;
        const left = (await lookup(env, source, signal)) !== null;
        if (arrived && !left) moved = true;
        else if (arrived || !left) {
          throw new WorkspaceError("IO_ERROR", `Could not move ${source} to ${target}: ${outcome.result.stderr.trim() || `mv exited ${String(outcome.result.exitCode)}`}`);
        }
        // Otherwise nothing changed (unsupported flag, refused): fall back below.
      }
    }
    if (!moved) await call(() => moveWorkspacePath(primitives(env, signal), source, target));
    ledger.mark(source, true);
    ledger.mark(target, true);
    emit({ type: parentPath(source) === parentPath(target) ? "file.renamed" : "file.moved", from: source, to: target, origin: "ui" });
  }

  async function reconcileOnce(signal?: AbortSignal): Promise<void> {
    const env = ready(signal);
    const generation = ledger.begin();
    let result: WalkResult | null = null;
    if (findUsable) {
      try {
        result = await snapshotWithFind(env, {
          ignore: reconcileIgnore,
          maxNodes: reconcileMaxNodes,
          timeoutMs: options.reconcile?.timeoutMs ?? 15_000,
          maxBufferBytes: options.reconcile?.maxBufferBytes ?? 4 * 1024 * 1024,
          ...(signal === undefined ? {} : { signal }),
        });
        if (result === null) findUsable = false;
      } catch (error) {
        const mapped = toWorkspaceError(error);
        if (mapped.code === "UNAVAILABLE") throw mapped;
        if (mapped.code === "CANCELLED" || signal?.aborted === true) throw new WorkspaceError("CANCELLED", undefined, { cause: error });
        // A timeout or a spawn failure: this round uses the listing instead.
        result = null;
      }
    }
    if (result === null) {
      result = await call(() => walkWorkspace(env, { ignore: reconcileIgnore, maxNodes: reconcileMaxNodes, ...(signal === undefined ? {} : { signal }) }));
    }
    throwIfAborted(signal);
    let next = toSnapshot(result);
    if (previous !== null) {
      for (const event of diffSnapshots(previous, next, (path) => ledger.suppresses(path))) emit(event);
      if (!next.complete) {
        // A partial look adds what it saw but forgets nothing.
        const merged = new Map(previous.entries);
        for (const [path, entry] of next.entries) merged.set(path, entry);
        next = { entries: merged, complete: previous.complete && next.complete };
      }
    }
    previous = next;
    ledger.settle(generation);
    emit({ type: "workspace.refreshed", origin: "observed" });
  }

  /** Workspace-relative form of a path the agent's tools reported, or null when it is not one. */
  const agentPath = (input: string): string | null => {
    try {
      if (input.startsWith("/")) return fromGuestPath(root, input.replace(/\/+$/, "") || "/");
      return normalizePath(input);
    } catch {
      return null;
    }
  };

  const service: WorkspaceService = {
    root,
    available,

    async list(path = "", opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path);
      const entries = await call(() => env.listFiles(guest(target)));
      throwIfAborted(opts?.signal);
      return sortEntries(entries.flatMap((entry) => {
        const mapped = toEntry(entry);
        return mapped === null ? [] : [mapped];
      }));
    },

    async stat(path, opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path);
      const entry = await lookup(env, target, opts?.signal);
      if (entry === null) throw new WorkspaceError("NOT_FOUND", `${target} does not exist.`);
      const result: FileStat = { ...entry };
      const modifiedAt = await guestModifiedAt(env, target, opts?.signal);
      if (modifiedAt !== undefined) result.modifiedAt = modifiedAt;
      if (entry.kind === "file" && entry.size <= statVersionMaxBytes) {
        const bytes = await readChecked(env, target, statVersionMaxBytes, opts?.signal);
        result.version = await versionOf(bytes, modifiedAt);
        result.size = bytes.byteLength;
      }
      return result;
    },

    async exists(path, opts) {
      const env = ready(opts?.signal);
      return (await lookup(env, normalizePath(path), opts?.signal)) !== null;
    },

    async read(path, opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path);
      const bytes = await readChecked(env, target, Math.min(opts?.maxBytes ?? maxReadBytes, maxReadBytes), opts?.signal);
      return { bytes, version: await versionOf(bytes) };
    },

    async readText(path, opts) {
      const { bytes, version } = await service.read(path, opts);
      try {
        // `ignoreBOM` keeps a byte-order mark in the text, so saving it back is lossless.
        return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), version };
      } catch {
        throw new WorkspaceError("BINARY", `${normalizePath(path)} is not UTF-8 text.`);
      }
    },

    async write(path, content, opts = {}) {
      const env = ready(opts.signal);
      const target = normalizePath(path, { allowRoot: false });
      const bytes = typeof content === "string" ? encoder.encode(content) : content;
      const missing = await inspectAncestors(env, target, false, opts.signal);
      if (missing.length > 0 && opts.createParents === false) throw new WorkspaceError("NOT_FOUND", `The folder ${parentPath(target)} does not exist.`);

      const existing = await lookup(env, target, opts.signal);
      if (existing?.kind === "directory") throw new WorkspaceError("IS_A_DIRECTORY", `${target} is a folder.`);
      if (opts.expectedVersion === null && existing !== null) throw new WorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      if (opts.expectedVersion !== undefined && opts.expectedVersion !== null) {
        if (existing === null) throw new WorkspaceError("CONFLICT", `${target} was deleted since it was opened.`);
        // Re-read immediately before writing: content, not timestamps, decides.
        const current = await call(() => env.readFile(guest(target)));
        if (!sameVersion(await versionOf(current), opts.expectedVersion)) {
          throw new WorkspaceError("CONFLICT", "This file changed outside the editor. Your draft is preserved; reload before saving.");
        }
      }
      throwIfAborted(opts.signal);
      await ensureParent(env, target, missing);
      await call(() => env.writeFile(guest(target), bytes));
      const version: FileVersion = await versionOf(bytes);
      ledger.mark(target);
      emit({ type: existing === null ? "file.created" : "file.updated", path: target, origin: "ui" });
      return version;
    },

    async createFile(path, content = "", opts) {
      return await service.write(path, content, { expectedVersion: null, ...(opts?.signal === undefined ? {} : { signal: opts.signal }) });
    },

    async createDirectory(path, opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path, { allowRoot: false });
      if ((await lookup(env, target, opts?.signal)) !== null) throw new WorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      const missing = await inspectAncestors(env, target, false, opts?.signal);
      throwIfAborted(opts?.signal);
      await call(() => env.createDirectory(guest(target)));
      for (const directory of missing) ledger.mark(directory);
      ledger.mark(target);
      emit({ type: "directory.created", path: target, origin: "ui" });
    },

    async rename(path, newName, opts) {
      const name = validateName(newName);
      const source = normalizePath(path, { allowRoot: false });
      const target = joinPath(parentPath(source), name);
      await moveImpl(source, target, opts?.signal);
      return target;
    },

    async move(path, destination, opts) {
      await moveImpl(normalizePath(path, { allowRoot: false }), normalizePath(destination, { allowRoot: false }), opts?.signal);
    },

    async copy(path, destination, opts = {}) {
      const env = ready(opts.signal);
      const source = normalizePath(path, { allowRoot: false });
      const target = normalizePath(destination, { allowRoot: false });
      const signal = opts.signal;
      if (target === source || isSameOrDescendant(target, source)) throw new WorkspaceError("INVALID_PATH", "Cannot copy a folder into itself.");
      const entry = await lookup(env, source, signal);
      if (entry === null) throw new WorkspaceError("NOT_FOUND", `${source} does not exist.`);
      const existing = await lookup(env, target, signal);
      if (existing !== null && opts.overwrite !== true) throw new WorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      await inspectAncestors(env, source, guestCommands, signal);
      const missing = await inspectAncestors(env, target, guestCommands, signal);
      if (existing !== null) {
        await remove(env, target, existing, signal);
        ledger.mark(target, true);
      }
      await ensureParent(env, target, missing);

      let copied = false;
      if (guestCommands) {
        const outcome = await runGuestCommand(env, "cp", ["-R", "-P", "--", guest(source), guest(target)], { timeoutMs: commandTimeoutMs, ...(signal === undefined ? {} : { signal }) });
        if (outcome.kind === "timeout") {
          ledger.mark(target, true);
          throw new WorkspaceError("TIMEOUT", `Copying ${source} timed out; a partial copy may remain at ${target}.`);
        }
        if (outcome.kind === "ran") {
          const landed = await lookup(env, target, signal);
          if (outcome.result.exitCode === 0 && landed !== null) copied = true;
          else if (landed !== null) {
            // A partial copy: take it away rather than leave half a tree behind.
            await remove(env, target, landed, signal).catch(() => undefined);
            ledger.mark(target, true);
            throw new WorkspaceError("IO_ERROR", `Could not copy ${source}: ${outcome.result.stderr.trim() || `cp exited ${String(outcome.result.exitCode)}`}`);
          }
        }
      }
      if (!copied) await call(() => copyWorkspacePath(primitives(env, signal), source, target));
      ledger.mark(target, true);
      if (entry.kind === "directory") emit({ type: "directory.created", path: target, origin: "ui" });
      else emit({ type: existing === null ? "file.created" : "file.updated", path: target, origin: "ui" });
    },

    async duplicate(path, opts) {
      const env = ready(opts?.signal);
      const source = normalizePath(path, { allowRoot: false });
      const entry = await lookup(env, source, opts?.signal);
      if (entry === null) throw new WorkspaceError("NOT_FOUND", `${source} does not exist.`);
      const name = baseName(source);
      const dot = name.lastIndexOf(".");
      const split = dot > 0 && entry.kind !== "directory";
      const stem = split ? name.slice(0, dot) : name;
      const extension = split ? name.slice(dot) : "";
      const directory = parentPath(source);
      for (let attempt = 1; attempt <= MAX_DUPLICATE_ATTEMPTS; attempt += 1) {
        const candidate = joinPath(directory, `${stem} copy${attempt === 1 ? "" : ` ${String(attempt)}`}${extension}`);
        if ((await lookup(env, candidate, opts?.signal)) !== null) continue;
        await service.copy(source, candidate, opts?.signal === undefined ? {} : { signal: opts.signal });
        return candidate;
      }
      throw new WorkspaceError("ALREADY_EXISTS", `Too many copies of ${source} already exist.`);
    },

    async delete(path, opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path);
      if (target === "") throw new WorkspaceError("INVALID_PATH", "Cannot delete the workspace root.");
      const entry = await lookup(env, target, opts?.signal);
      if (entry === null) throw new WorkspaceError("NOT_FOUND", `${target} does not exist.`);
      try {
        await remove(env, target, entry, opts?.signal);
      } finally {
        ledger.mark(target, true);
      }
      emit(entry.kind === "directory" ? { type: "directory.deleted", path: target, origin: "ui" } : { type: "file.deleted", path: target, origin: "ui" });
    },

    async readTree(path, opts) {
      const env = ready(opts?.signal);
      const target = normalizePath(path);
      const maxFiles = Math.min(opts?.maxFiles ?? options.readTree?.maxFiles ?? DEFAULT_TREE_MAX_FILES, options.readTree?.maxFiles ?? DEFAULT_TREE_MAX_FILES);
      const maxBytes = Math.min(opts?.maxBytes ?? options.readTree?.maxBytes ?? DEFAULT_TREE_MAX_BYTES, options.readTree?.maxBytes ?? DEFAULT_TREE_MAX_BYTES);
      const entry = await lookup(env, target, opts?.signal);
      if (entry === null) throw new WorkspaceError("NOT_FOUND", `${target} does not exist.`);
      if (entry.kind !== "directory") throw new WorkspaceError("NOT_A_DIRECTORY", `${target} is not a folder.`);
      const walk = await call(() => walkWorkspace(env, { start: target, ignore: DEFAULT_IGNORED, maxNodes: maxFiles * 4 + 100, ...(opts?.signal === undefined ? {} : { signal: opts.signal }) }));
      if (walk.errors.length > 0) throw new WorkspaceError("IO_ERROR", walk.errors.join("\n"));
      const files = walk.entries.filter((candidate) => candidate.kind === "file").sort((a, b) => a.path.localeCompare(b.path));
      if (walk.truncated || files.length > maxFiles) throw new WorkspaceError("TOO_LARGE", `${target || "The workspace"} has more than ${String(maxFiles)} files.`);
      const listed = files.reduce((sum, file) => sum + file.size, 0);
      if (listed > maxBytes) throw new WorkspaceError("TOO_LARGE", `${target || "The workspace"} is larger than ${String(maxBytes)} bytes.`);
      const out: { path: string; bytes: Uint8Array }[] = [];
      let total = 0;
      for (const file of files) {
        throwIfAborted(opts?.signal);
        const bytes = await call(() => env.readFile(guest(file.path)));
        total += bytes.byteLength;
        if (total > maxBytes) throw new WorkspaceError("TOO_LARGE", `${target || "The workspace"} is larger than ${String(maxBytes)} bytes.`);
        out.push({ path: target === "" ? file.path : file.path.slice(target.length + 1), bytes });
      }
      return out;
    },

    async upload(directory, files, opts = {}) {
      const env = ready(opts.signal);
      const base = normalizePath(directory);
      const maxFiles = options.upload?.maxFiles ?? DEFAULT_UPLOAD_MAX_FILES;
      const maxTotal = options.upload?.maxTotalBytes ?? DEFAULT_UPLOAD_MAX_BYTES;
      if (files.length > maxFiles) throw new WorkspaceError("TOO_LARGE", `Upload at most ${String(maxFiles)} files at a time.`);
      const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
      if (total > maxTotal) throw new WorkspaceError("TOO_LARGE", `Uploads are limited to ${String(maxTotal)} bytes.`);

      const targets = files.map((file) => ({ path: joinPath(base, normalizePath(file.path, { allowRoot: false })), bytes: file.bytes }));
      const seen = new Set<string>();
      for (const { path } of targets) {
        if (seen.has(path)) throw new WorkspaceError("INVALID_PATH", `The upload contains ${path} twice.`);
        seen.add(path);
      }
      for (const { path } of targets) {
        for (const ancestor of ancestorsOf(path)) {
          if (seen.has(ancestor)) throw new WorkspaceError("INVALID_PATH", `The upload uses ${ancestor} as both a file and a folder.`);
        }
      }

      // Validate everything before writing anything.
      const parents = new Map<string, string[]>();
      const existed = new Set<string>();
      for (const { path } of targets) {
        const parent = parentPath(path);
        if (!parents.has(parent)) parents.set(parent, parent === "" ? [] : await inspectAncestors(env, path, false, opts.signal));
        const existing = await lookup(env, path, opts.signal);
        if (existing?.kind === "directory") throw new WorkspaceError("IS_A_DIRECTORY", `${path} is a folder.`);
        if (existing !== null && opts.overwrite !== true) throw new WorkspaceError("ALREADY_EXISTS", `${path} already exists.`, { paths: [path] });
        if (existing !== null) existed.add(path);
      }

      const written: string[] = [];
      try {
        for (const { path, bytes } of targets) {
          throwIfAborted(opts.signal);
          await ensureParent(env, path, parents.get(parentPath(path)) ?? []);
          parents.set(parentPath(path), []);
          await call(() => env.writeFile(guest(path), bytes));
          ledger.mark(path);
          written.push(path);
          emit({ type: existed.has(path) ? "file.updated" : "file.created", path, origin: "ui" });
        }
      } catch (error) {
        const mapped = toWorkspaceError(error);
        throw new WorkspaceError(mapped.code, `Uploaded ${String(written.length)} of ${String(targets.length)} files before failing: ${mapped.message}`, { cause: error, paths: written });
      }
      return written;
    },

    async search(query, opts = {}) {
      const env = ready(opts.signal);
      try {
        return await searchWorkspace(env, query, opts, searchLimits);
      } catch (error) {
        throw toWorkspaceError(error);
      }
    },

    subscribe(listener) {
      return hub.subscribe(listener);
    },

    reconcile(opts) {
      if (inflight !== null) return inflight;
      const run = reconcileOnce(opts?.signal).finally(() => {
        inflight = null;
      });
      inflight = run;
      return run;
    },

    noteAgentChange(change: AgentChange) {
      if ("from" in change) {
        const from = agentPath(change.from);
        const to = agentPath(change.to);
        if (from === null || to === null || from === "" || to === "") return;
        ledger.mark(from, true);
        ledger.mark(to, true);
        emit({ ...change, from, to, origin: "agent" } as WorkspaceEvent);
        return;
      }
      const path = agentPath(change.path);
      if (path === null || path === "") return;
      ledger.mark(path, change.type.startsWith("directory."));
      emit({ ...change, path, origin: "agent" } as WorkspaceEvent);
    },
  };
  return service;
}
