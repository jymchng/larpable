/**
 * The workspace contract (PRD 06 §4): one typed API over the guest filesystem, shared by the
 * Explorer, the Composer and anything else in the UI. **Unkernel owns the filesystem**: every
 * call ends in the `ExecutionEnvironment` (`readFile`, `writeFile`, `listFiles`,
 * `createDirectory`, `removeFile`, and guest commands through `executeArgv` for what the
 * environment has no primitive for — `stat`, `mv`, `cp`, `rg`/`grep`). Nothing here keeps a
 * copy of file contents.
 *
 * Paths are **workspace-relative** (`src/App.tsx`, never `/workspace/src/App.tsx`), use `/`,
 * and are normalized and confined by the service. `""` is the workspace root.
 */

export type WorkspaceEntryKind = "file" | "directory" | "symlink";

export interface WorkspaceEntry {
  /** Workspace-relative path. */
  path: string;
  name: string;
  kind: WorkspaceEntryKind;
  /** Bytes, as the environment reported. 0 for directories. */
  size: number;
  /** Epoch ms, only when the guest reported it (`stat`). Never fabricated. */
  modifiedAt?: number;
}

export interface FileStat extends WorkspaceEntry {
  /** Optimistic-concurrency token for the content: see {@link FileVersion}. Files only. */
  version?: FileVersion;
}

/**
 * What a reader saw. A save passes it back as `expectedVersion`; the service re-reads the file
 * and refuses with `CONFLICT` when the content no longer matches (§6.7).
 */
export interface FileVersion {
  /** Content hash (SHA-256 hex, or a stable fallback where WebCrypto is unavailable). */
  fingerprint: string;
  size: number;
  modifiedAt?: number;
}

export interface ReadResult {
  bytes: Uint8Array;
  version: FileVersion;
}

export interface TextReadResult {
  text: string;
  version: FileVersion;
}

export interface WriteOptions {
  /**
   * `undefined`: overwrite unconditionally (agent-style write — UI saves must not use it).
   * `null`: the file must not exist (create).
   * A version: the file must still have that version, or the write fails with `CONFLICT`.
   */
  expectedVersion?: FileVersion | null;
  /** Create missing parent directories. Default true. */
  createParents?: boolean;
  signal?: AbortSignal;
}

export interface OperationOptions {
  signal?: AbortSignal;
}

export interface CopyOptions extends OperationOptions {
  /** Fail when the destination exists (default) or replace it. */
  overwrite?: boolean;
}

export type SearchMode = "name" | "path" | "content";

export interface SearchOptions {
  mode?: SearchMode;
  caseSensitive?: boolean;
  /** Only honoured where it is safe (bounded pattern length, guest-side engine). */
  regex?: boolean;
  /** Restrict to this directory (workspace-relative). */
  directory?: string;
  /** e.g. `["ts", "tsx"]`, without dots. */
  extensions?: readonly string[];
  /** Default 200. */
  maxResults?: number;
  /** Extra ignore patterns on top of the defaults (node_modules, dist, .git, …). */
  ignore?: readonly string[];
  signal?: AbortSignal;
}

export interface SearchResult {
  path: string;
  /** 1-based, content search only. */
  line?: number;
  /** 1-based. */
  column?: number;
  /** Bounded, single line, plain text. */
  preview?: string;
}

export interface SearchOutcome {
  results: SearchResult[];
  /** False when a limit, a timeout or the engine cut the search short. Say so in the UI. */
  complete: boolean;
  /** Why it is incomplete, or which engine ran ("rg", "grep", "listing"). */
  note?: string;
  engine: "rg" | "grep" | "listing";
}

/** §4.3. Emitted after the mutation succeeded — never before. */
export type WorkspaceEvent =
  | { type: "file.created"; path: string; origin: EventOrigin }
  | { type: "file.updated"; path: string; origin: EventOrigin }
  | { type: "file.deleted"; path: string; origin: EventOrigin }
  | { type: "file.renamed"; from: string; to: string; origin: EventOrigin }
  | { type: "file.moved"; from: string; to: string; origin: EventOrigin }
  | { type: "directory.created"; path: string; origin: EventOrigin }
  | { type: "directory.deleted"; path: string; origin: EventOrigin }
  | { type: "workspace.refreshed"; origin: EventOrigin };

/**
 * Who caused it, as far as the app can *know*. `ui` and `agent` are attributed because the
 * call went through this service or the agent's tool events; `observed` means reconciliation
 * saw the filesystem change and nobody can say who did it (terminal, build, another process).
 */
export type EventOrigin = "ui" | "agent" | "observed";

export type WorkspaceEventListener = (event: WorkspaceEvent) => void;

export type WorkspaceErrorCode =
  | "UNAVAILABLE" // no machine, or it is not ready
  | "INVALID_PATH" // traversal, absolute, empty, NUL, outside the workspace
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "NOT_A_DIRECTORY"
  | "IS_A_DIRECTORY"
  | "CONFLICT" // the file changed since it was read
  | "TOO_LARGE"
  | "BINARY" // text requested, bytes are not UTF-8
  | "CANCELLED"
  | "TIMEOUT"
  | "IO_ERROR";

export interface WorkspaceService {
  /** Workspace root as the guest sees it, e.g. `/workspace`. */
  readonly root: string;
  /** Whether the environment can serve requests now. */
  available(): boolean;

  /** One directory, sorted directories first then by name. `""` is the root. */
  list(path?: string, options?: OperationOptions): Promise<WorkspaceEntry[]>;
  stat(path: string, options?: OperationOptions): Promise<FileStat>;
  exists(path: string, options?: OperationOptions): Promise<boolean>;

  read(path: string, options?: OperationOptions & { maxBytes?: number }): Promise<ReadResult>;
  /** Strict UTF-8; `BINARY` otherwise. */
  readText(path: string, options?: OperationOptions & { maxBytes?: number }): Promise<TextReadResult>;

  /** Returns the new version. */
  write(path: string, content: Uint8Array | string, options?: WriteOptions): Promise<FileVersion>;
  createFile(path: string, content?: Uint8Array | string, options?: OperationOptions): Promise<FileVersion>;
  createDirectory(path: string, options?: OperationOptions): Promise<void>;
  /** Same directory, new name. Returns the new path. */
  rename(path: string, newName: string, options?: OperationOptions): Promise<string>;
  /** `destination` is the full new path. Fails with `ALREADY_EXISTS`. */
  move(path: string, destination: string, options?: OperationOptions): Promise<void>;
  copy(path: string, destination: string, options?: CopyOptions): Promise<void>;
  /** Sibling copy with a free name (`a copy.ts`, `a copy 2.ts`). Returns its path. */
  duplicate(path: string, options?: OperationOptions): Promise<string>;
  /** Files and directories (recursive). */
  delete(path: string, options?: OperationOptions): Promise<void>;
  /** Bounded recursive read for ZIP download: `{ path relative to `path`, bytes }`. */
  readTree(path: string, options?: OperationOptions & { maxBytes?: number; maxFiles?: number }): Promise<{ path: string; bytes: Uint8Array }[]>;
  /** Import files into a directory. Names are validated; nothing outside it is written. */
  upload(directory: string, files: readonly { path: string; bytes: Uint8Array }[], options?: OperationOptions & { overwrite?: boolean }): Promise<string[]>;

  search(query: string, options?: SearchOptions): Promise<SearchOutcome>;

  subscribe(listener: WorkspaceEventListener): () => void;
  /**
   * Re-list and publish what changed since the last reconciliation as `observed` events (plus
   * `workspace.refreshed`). Call it after agent turns, terminal activity, or on a timer.
   */
  reconcile(options?: OperationOptions): Promise<void>;
  /** Attribute changes made by the agent's own tools (from tool events). */
  noteAgentChange(event: Omit<Extract<WorkspaceEvent, { path: string }>, "origin"> | Omit<Extract<WorkspaceEvent, { from: string }>, "origin">): void;
}

/** Defaults shared by listing, search and the Explorer (`files-tree.ts` mirrors them). */
export const DEFAULT_IGNORED: readonly string[] = ["node_modules", "dist", ".git", ".cache", ".larpable", ".worktrees"];
