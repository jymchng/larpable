/**
 * An in-memory {@link WorkspaceService} for UI tests (Explorer, Composer). It follows the
 * contract's semantics — confinement, typed errors, versions and CONFLICT, events after success —
 * so a component test exercises the same rules the real service enforces. `external(...)`
 * simulates a change made outside the UI (agent shell, terminal) that only `reconcile()` sees.
 */

import type {
  FileStat,
  FileVersion,
  SearchOutcome,
  SearchResult,
  WorkspaceEntry,
  WorkspaceErrorCode,
  WorkspaceEvent,
  WorkspaceEventListener,
  WorkspaceService,
} from "@/workspace/types";

export class MemoryWorkspaceError extends Error {
  constructor(readonly code: WorkspaceErrorCode, message: string = code) {
    super(message);
    this.name = "WorkspaceError";
  }
}

function hash(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (const byte of bytes) h = Math.imul(h ^ byte, 0x01000193) >>> 0;
  return `${h.toString(16)}-${String(bytes.byteLength)}`;
}

function normalize(input: string): string {
  const path = input.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (path === "") return "";
  if (path.startsWith("/") || path.includes("\0") || path.split("/").some((part) => part === ".." || part === "." || part === "")) {
    throw new MemoryWorkspaceError("INVALID_PATH", "Choose a valid path inside the workspace.");
  }
  return path;
}

const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export interface MemoryWorkspace extends WorkspaceService {
  files: Map<string, Uint8Array>;
  directories: Set<string>;
  events: WorkspaceEvent[];
  /** Change the filesystem without telling anyone (terminal, agent shell). */
  external(change: { write?: Record<string, string>; remove?: string[] }): void;
  setAvailable(value: boolean): void;
}

export function createMemoryWorkspace(tree: Record<string, string> = {}, options: { now?: () => number } = {}): MemoryWorkspace {
  const encoder = new TextEncoder();
  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();
  const modified = new Map<string, number>();
  const listeners = new Set<WorkspaceEventListener>();
  const events: WorkspaceEvent[] = [];
  const now = options.now ?? (() => 1_700_000_000_000);
  let isAvailable = true;
  let lastSeen = new Map<string, string>();

  const addParents = (path: string) => {
    let current = parentOf(path);
    while (current !== "") {
      directories.add(current);
      current = parentOf(current);
    }
  };
  for (const [path, text] of Object.entries(tree)) {
    if (path.endsWith("/")) {
      directories.add(path.slice(0, -1));
      addParents(path.slice(0, -1));
    } else {
      files.set(path, encoder.encode(text));
      modified.set(path, now());
      addParents(path);
    }
  }

  const emit = (event: WorkspaceEvent) => {
    events.push(event);
    for (const listener of [...listeners]) listener(event);
  };
  const guard = (signal?: AbortSignal) => {
    if (!isAvailable) throw new MemoryWorkspaceError("UNAVAILABLE", "The Linux machine is not ready.");
    if (signal?.aborted === true) throw new MemoryWorkspaceError("CANCELLED");
  };
  const versionOf = (path: string): FileVersion => {
    const bytes = files.get(path) as Uint8Array;
    return { fingerprint: hash(bytes), size: bytes.byteLength, modifiedAt: modified.get(path) as number };
  };
  const kindOf = (path: string): "file" | "directory" | null => (files.has(path) ? "file" : path === "" || directories.has(path) ? "directory" : null);
  const entry = (path: string): WorkspaceEntry => {
    const kind = kindOf(path);
    if (kind === null) throw new MemoryWorkspaceError("NOT_FOUND", `${path} does not exist.`);
    return kind === "file"
      ? { path, name: nameOf(path), kind, size: (files.get(path) as Uint8Array).byteLength, modifiedAt: modified.get(path) as number }
      : { path, name: nameOf(path), kind, size: 0 };
  };
  const children = (path: string) => [
    ...[...directories].filter((candidate) => parentOf(candidate) === path && candidate !== path),
    ...[...files.keys()].filter((candidate) => parentOf(candidate) === path),
  ];
  const descendants = (path: string) => [
    ...[...files.keys()].filter((candidate) => candidate.startsWith(`${path}/`)),
    ...[...directories].filter((candidate) => candidate.startsWith(`${path}/`)),
  ];
  const snapshot = () => {
    const map = new Map<string, string>();
    for (const [path, bytes] of files) map.set(path, hash(bytes));
    for (const directory of directories) map.set(`${directory}/`, "dir");
    return map;
  };
  lastSeen = snapshot();

  const writeRaw = (path: string, bytes: Uint8Array) => {
    files.set(path, bytes);
    modified.set(path, now());
    addParents(path);
  };

  const service: MemoryWorkspace = {
    root: "/workspace",
    files,
    directories,
    events,
    available: () => isAvailable,
    setAvailable(value) {
      isAvailable = value;
    },

    async list(path = "", options) {
      guard(options?.signal);
      const target = normalize(path);
      if (kindOf(target) === null) throw new MemoryWorkspaceError("NOT_FOUND", `${target} does not exist.`);
      if (kindOf(target) === "file") throw new MemoryWorkspaceError("NOT_A_DIRECTORY");
      return children(target)
        .map(entry)
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
    },
    async stat(path, options): Promise<FileStat> {
      guard(options?.signal);
      const target = normalize(path);
      const base = entry(target);
      return base.kind === "file" ? { ...base, version: versionOf(target) } : base;
    },
    async exists(path, options) {
      guard(options?.signal);
      return kindOf(normalize(path)) !== null;
    },
    async read(path, options) {
      guard(options?.signal);
      const target = normalize(path);
      if (kindOf(target) === "directory") throw new MemoryWorkspaceError("IS_A_DIRECTORY");
      const bytes = files.get(target);
      if (bytes === undefined) throw new MemoryWorkspaceError("NOT_FOUND", `${target} does not exist.`);
      if (options?.maxBytes !== undefined && bytes.byteLength > options.maxBytes) throw new MemoryWorkspaceError("TOO_LARGE");
      return { bytes: bytes.slice(), version: versionOf(target) };
    },
    async readText(path, options) {
      const { bytes, version } = await service.read(path, options);
      try {
        return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), version };
      } catch {
        throw new MemoryWorkspaceError("BINARY", "This file is not UTF-8 text.");
      }
    },
    async write(path, content, options = {}) {
      guard(options.signal);
      const target = normalize(path);
      if (target === "" || kindOf(target) === "directory") throw new MemoryWorkspaceError("IS_A_DIRECTORY");
      const existed = files.has(target);
      if (options.expectedVersion === null && existed) throw new MemoryWorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      if (options.expectedVersion !== undefined && options.expectedVersion !== null) {
        if (!existed || versionOf(target).fingerprint !== options.expectedVersion.fingerprint) {
          throw new MemoryWorkspaceError("CONFLICT", "The file changed since it was opened.");
        }
      }
      if (options.createParents === false && parentOf(target) !== "" && !directories.has(parentOf(target))) {
        throw new MemoryWorkspaceError("NOT_FOUND", "The folder does not exist.");
      }
      writeRaw(target, typeof content === "string" ? encoder.encode(content) : content.slice());
      emit({ type: existed ? "file.updated" : "file.created", path: target, origin: "ui" });
      lastSeen = snapshot();
      return versionOf(target);
    },
    async createFile(path, content = "", options) {
      return await service.write(path, content, { expectedVersion: null, ...(options?.signal === undefined ? {} : { signal: options.signal }) });
    },
    async createDirectory(path, options) {
      guard(options?.signal);
      const target = normalize(path);
      if (kindOf(target) !== null) throw new MemoryWorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      directories.add(target);
      addParents(target);
      emit({ type: "directory.created", path: target, origin: "ui" });
      lastSeen = snapshot();
    },
    async rename(path, newName, options) {
      if (newName.includes("/") || newName.trim() === "") throw new MemoryWorkspaceError("INVALID_PATH");
      const target = normalize(path);
      const destination = parentOf(target) === "" ? newName : `${parentOf(target)}/${newName}`;
      await service.move(target, destination, options);
      return destination;
    },
    async move(path, destination, options) {
      guard(options?.signal);
      const source = normalize(path);
      const target = normalize(destination);
      const kind = kindOf(source);
      if (kind === null) throw new MemoryWorkspaceError("NOT_FOUND");
      if (kindOf(target) !== null) throw new MemoryWorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      if (target === source || target.startsWith(`${source}/`)) throw new MemoryWorkspaceError("INVALID_PATH", "Cannot move a folder into itself.");
      if (kind === "file") {
        writeRaw(target, files.get(source) as Uint8Array);
        files.delete(source);
      } else {
        for (const child of descendants(source)) {
          const moved = `${target}${child.slice(source.length)}`;
          if (files.has(child)) {
            writeRaw(moved, files.get(child) as Uint8Array);
            files.delete(child);
          } else {
            directories.delete(child);
            directories.add(moved);
          }
        }
        directories.delete(source);
        directories.add(target);
        addParents(target);
      }
      emit({ type: parentOf(source) === parentOf(target) ? "file.renamed" : "file.moved", from: source, to: target, origin: "ui" });
      lastSeen = snapshot();
    },
    async copy(path, destination, options = {}) {
      guard(options.signal);
      const source = normalize(path);
      const target = normalize(destination);
      const kind = kindOf(source);
      if (kind === null) throw new MemoryWorkspaceError("NOT_FOUND");
      if (kindOf(target) !== null && options.overwrite !== true) throw new MemoryWorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
      if (kind === "file") {
        writeRaw(target, (files.get(source) as Uint8Array).slice());
        emit({ type: "file.created", path: target, origin: "ui" });
      } else {
        directories.add(target);
        addParents(target);
        for (const child of descendants(source)) {
          const copied = `${target}${child.slice(source.length)}`;
          if (files.has(child)) writeRaw(copied, (files.get(child) as Uint8Array).slice());
          else directories.add(copied);
        }
        emit({ type: "directory.created", path: target, origin: "ui" });
      }
      lastSeen = snapshot();
    },
    async duplicate(path, options) {
      const source = normalize(path);
      const name = nameOf(source);
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 && kindOf(source) === "file" ? name.slice(0, dot) : name;
      const extension = dot > 0 && kindOf(source) === "file" ? name.slice(dot) : "";
      const base = parentOf(source) === "" ? "" : `${parentOf(source)}/`;
      let candidate = `${base}${stem} copy${extension}`;
      for (let index = 2; kindOf(candidate) !== null; index += 1) candidate = `${base}${stem} copy ${String(index)}${extension}`;
      await service.copy(source, candidate, options);
      return candidate;
    },
    async delete(path, options) {
      guard(options?.signal);
      const target = normalize(path);
      if (target === "") throw new MemoryWorkspaceError("INVALID_PATH", "Cannot delete the workspace root.");
      const kind = kindOf(target);
      if (kind === null) throw new MemoryWorkspaceError("NOT_FOUND");
      if (kind === "file") {
        files.delete(target);
        emit({ type: "file.deleted", path: target, origin: "ui" });
      } else {
        for (const child of descendants(target)) {
          files.delete(child);
          directories.delete(child);
        }
        directories.delete(target);
        emit({ type: "directory.deleted", path: target, origin: "ui" });
      }
      lastSeen = snapshot();
    },
    async readTree(path, options) {
      guard(options?.signal);
      const target = normalize(path);
      return [...files.entries()]
        .filter(([candidate]) => candidate.startsWith(`${target}/`) || target === "")
        .slice(0, options?.maxFiles ?? 10_000)
        .map(([candidate, bytes]) => ({ path: target === "" ? candidate : candidate.slice(target.length + 1), bytes: bytes.slice() }));
    },
    async upload(directory, uploads, options = {}) {
      guard(options.signal);
      const base = normalize(directory);
      const written: string[] = [];
      for (const upload of uploads) {
        const relative = normalize(upload.path);
        const target = base === "" ? relative : `${base}/${relative}`;
        if (files.has(target) && options.overwrite !== true) throw new MemoryWorkspaceError("ALREADY_EXISTS", `${target} already exists.`);
        const existed = files.has(target);
        writeRaw(target, upload.bytes.slice());
        emit({ type: existed ? "file.updated" : "file.created", path: target, origin: "ui" });
        written.push(target);
      }
      lastSeen = snapshot();
      return written;
    },
    async search(query, options = {}): Promise<SearchOutcome> {
      guard(options.signal);
      const mode = options.mode ?? "name";
      const max = options.maxResults ?? 200;
      const scope = options.directory === undefined ? "" : normalize(options.directory);
      const needle = options.caseSensitive === true ? query : query.toLowerCase();
      const fold = (value: string) => (options.caseSensitive === true ? value : value.toLowerCase());
      const results: SearchResult[] = [];
      for (const [path, bytes] of [...files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        if (scope !== "" && !path.startsWith(`${scope}/`)) continue;
        if (options.extensions !== undefined && options.extensions.length > 0 && !options.extensions.some((extension) => path.endsWith(`.${extension}`))) continue;
        if (mode === "content") {
          const lines = new TextDecoder().decode(bytes).split("\n");
          lines.forEach((line, index) => {
            const column = fold(line).indexOf(needle);
            if (column >= 0) results.push({ path, line: index + 1, column: column + 1, preview: line.trim().slice(0, 200) });
          });
        } else if (fold(mode === "name" ? nameOf(path) : path).includes(needle)) {
          results.push({ path });
        }
      }
      return { results: results.slice(0, max), complete: results.length <= max, engine: mode === "content" ? "grep" : "listing" };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async reconcile(options) {
      guard(options?.signal);
      const next = snapshot();
      for (const [key, value] of next) {
        const previous = lastSeen.get(key);
        const path = key.endsWith("/") ? key.slice(0, -1) : key;
        if (previous === undefined) emit(key.endsWith("/") ? { type: "directory.created", path, origin: "observed" } : { type: "file.created", path, origin: "observed" });
        else if (previous !== value) emit({ type: "file.updated", path, origin: "observed" });
      }
      for (const key of lastSeen.keys()) {
        if (next.has(key)) continue;
        const path = key.endsWith("/") ? key.slice(0, -1) : key;
        emit(key.endsWith("/") ? { type: "directory.deleted", path, origin: "observed" } : { type: "file.deleted", path, origin: "observed" });
      }
      lastSeen = next;
      emit({ type: "workspace.refreshed", origin: "observed" });
    },
    noteAgentChange(event) {
      emit({ ...event, origin: "agent" } as WorkspaceEvent);
    },
    external(change) {
      for (const [path, text] of Object.entries(change.write ?? {})) writeRaw(path, encoder.encode(text));
      for (const path of change.remove ?? []) files.delete(path);
    },
  };
  return service;
}
