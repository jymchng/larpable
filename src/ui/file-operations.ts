/**
 * Workspace operations composed from the environment's primitives (list, read, write,
 * mkdir, remove a single entry) — the *fallback algorithms* of the workspace service.
 *
 * The canonical API is `WorkspaceService` (`src/workspace/service.ts`): it validates, prefers
 * guest programs (`mv`, `cp`, `rm`) where they exist, publishes events and returns typed
 * errors. When a guest program is unavailable it calls `copyWorkspacePath`,
 * `moveWorkspacePath` and `deleteWorkspacePath` from here over its own primitive adapter, so
 * there is one implementation of each algorithm. UI code should use the service; the other
 * exports stay for callers that only have a `WorkspaceFileSystem`.
 *
 * Every failure is a `WorkspaceError` with a code (`NOT_FOUND`, `ALREADY_EXISTS`,
 * `INVALID_PATH`, `NOT_A_DIRECTORY`, `CONFLICT`, `IO_ERROR`), still an `Error` with the
 * same human message as before.
 */

import { WorkspaceError, toWorkspaceError } from "@/workspace/errors";
import { normalizePath, remapPath } from "@/workspace/paths";

export interface WorkspaceFileEntry {
  path: string;
  kind: "file" | "directory" | "symlink";
}

export interface WorkspaceFileSystem {
  listFiles(path: string): Promise<WorkspaceFileEntry[]>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, content: Uint8Array): Promise<void>;
  createDirectory(path: string): Promise<void>;
  removeFile(path: string): Promise<void>;
}

/** Validate a relative workspace path and reject traversal, absolute paths and empty names. */
export function normalizeWorkspacePath(input: string): string {
  return normalizePath(input, { allowRoot: false });
}

function parent(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function name(path: string): string { return path.slice(path.lastIndexOf("/") + 1); }

async function descendants(fs: WorkspaceFileSystem, path: string): Promise<WorkspaceFileEntry[]> {
  const entries = await fs.listFiles(path);
  const all: WorkspaceFileEntry[] = [...entries];
  for (const entry of entries) if (entry.kind === "directory") all.push(...await descendants(fs, entry.path));
  return all;
}

async function copyTree(fs: WorkspaceFileSystem, source: string, destination: string, kind: WorkspaceFileEntry["kind"]): Promise<void> {
  if (kind === "symlink") throw new WorkspaceError("IO_ERROR", "Copying symbolic links is not supported.");
  if (kind === "file") {
    await fs.writeFile(destination, await fs.readFile(source));
    return;
  }
  await fs.createDirectory(destination);
  for (const entry of await fs.listFiles(source)) {
    const childName = name(entry.path);
    await copyTree(fs, entry.path, `${destination}/${childName}`, entry.kind);
  }
}

export async function createWorkspaceFile(fs: WorkspaceFileSystem, path: string, content = ""): Promise<void> {
  const target = normalizeWorkspacePath(path);
  await ensureParents(fs, target);
  await assertAbsent(fs, target);
  await fs.writeFile(target, new TextEncoder().encode(content));
}

async function assertAbsent(fs: WorkspaceFileSystem, path: string): Promise<void> {
  if ((await fs.listFiles(parent(path))).some((entry) => entry.path === path)) throw new WorkspaceError("ALREADY_EXISTS", `Path already exists: ${path}`);
}

async function ensureParents(fs: WorkspaceFileSystem, path: string, created: string[] = []): Promise<string[]> {
  const parts = parent(path).split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const existing = (await fs.listFiles(parent(current))).find((entry) => entry.path === current);
    if (existing === undefined) {
      await fs.createDirectory(current);
      created.push(current);
    } else if (existing.kind !== "directory") throw new WorkspaceError("NOT_A_DIRECTORY", `Not a directory: ${current}`);
  }
  return created;
}

export async function createWorkspaceDirectory(fs: WorkspaceFileSystem, path: string): Promise<void> {
  const target = normalizeWorkspacePath(path);
  await ensureParents(fs, target);
  await assertAbsent(fs, target);
  await fs.createDirectory(target);
}

export async function copyWorkspacePath(fs: WorkspaceFileSystem, sourcePath: string, destinationPath: string): Promise<void> {
  const source = normalizeWorkspacePath(sourcePath);
  const destination = normalizeWorkspacePath(destinationPath);
  if (source === destination || destination.startsWith(`${source}/`)) throw new WorkspaceError("INVALID_PATH", "Cannot copy a path into itself.");
  const sourceEntry = (await fs.listFiles(parent(source))).find((entry) => entry.path === source);
  if (!sourceEntry) throw new WorkspaceError("NOT_FOUND", `Path not found: ${source}`);
  const destinationEntry = (await fs.listFiles(parent(destination))).find((entry) => entry.path === destination);
  if (destinationEntry) throw new WorkspaceError("ALREADY_EXISTS", `Path already exists: ${destination}`);
  await ensureParents(fs, destination);
  try {
    await copyTree(fs, source, destination, sourceEntry.kind);
  } catch (error) {
    try { await deleteWorkspacePath(fs, destination); }
    catch (cleanupError) {
      throw new WorkspaceError("IO_ERROR", `Copy failed: ${error instanceof Error ? error.message : String(error)}. Partial destination ${destination} could not be fully removed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
    }
    throw error;
  }
}

export async function deleteWorkspacePath(fs: WorkspaceFileSystem, input: string): Promise<void> {
  const path = normalizeWorkspacePath(input);
  const entry = (await fs.listFiles(parent(path))).find((item) => item.path === path);
  if (!entry) throw new WorkspaceError("NOT_FOUND", `Path not found: ${path}`);
  if (entry.kind === "directory") {
    for (const child of await fs.listFiles(path)) await deleteWorkspacePath(fs, child.path);
  }
  await fs.removeFile(path);
}

export async function moveWorkspacePath(fs: WorkspaceFileSystem, sourceInput: string, destinationInput: string): Promise<void> {
  const source = normalizeWorkspacePath(sourceInput);
  const destination = normalizeWorkspacePath(destinationInput);
  if (source === destination || destination.startsWith(`${source}/`)) throw new WorkspaceError("INVALID_PATH", "Cannot move a path into itself.");
  const sourceEntry = (await fs.listFiles(parent(source))).find((entry) => entry.path === source);
  if (!sourceEntry) throw new WorkspaceError("NOT_FOUND", `Path not found: ${source}`);
  if ((await fs.listFiles(parent(destination))).some((entry) => entry.path === destination)) throw new WorkspaceError("ALREADY_EXISTS", `Path already exists: ${destination}`);
  const createdDirectories = await ensureParents(fs, destination);
  try {
    await copyTree(fs, source, destination, sourceEntry.kind);
  } catch (error) {
    try { await deleteWorkspacePath(fs, destination); }
    catch (cleanupError) {
      throw new WorkspaceError("IO_ERROR", `Move failed: ${error instanceof Error ? error.message : String(error)}. Partial destination ${destination} could not be fully removed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
    }
    for (const directory of [...createdDirectories].reverse()) {
      try { await fs.removeFile(directory); }
      catch (cleanupError) {
        throw new WorkspaceError("IO_ERROR", `Move failed and could not remove created directory ${directory}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
      }
    }
    throw error;
  }
  // Retain the complete destination if deleting the original fails.
  try {
    await deleteWorkspacePath(fs, source);
  } catch (error) {
    throw new WorkspaceError("IO_ERROR", `Copied to ${destination}, but could not remove the original ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function renameWorkspacePath(fs: WorkspaceFileSystem, source: string, newName: string): Promise<string> {
  if (!newName || newName === "." || newName === ".." || newName.includes("/") || newName.includes("\\") || newName.includes("\0")) throw new WorkspaceError("INVALID_PATH", "Enter a valid single path name.");
  const from = normalizeWorkspacePath(source);
  const to = parent(from) ? `${parent(from)}/${newName}` : newName;
  await moveWorkspacePath(fs, from, to);
  return to;
}

export function remapWorkspacePath(path: string | null, sourceInput: string, destinationInput: string): string | null {
  if (path === null) return null;
  const source = normalizeWorkspacePath(sourceInput);
  const destination = normalizeWorkspacePath(destinationInput);
  return remapPath(path, source, destination);
}
export function duplicatePath(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  const extensionIndex = name(normalized).lastIndexOf(".");
  const base = extensionIndex > 0 ? name(normalized).slice(0, extensionIndex) : name(normalized);
  const extension = extensionIndex > 0 ? name(normalized).slice(extensionIndex) : "";
  return `${parent(normalized) ? `${parent(normalized)}/` : ""}${base} copy${extension}`;
}

export async function duplicateWorkspacePath(fs: WorkspaceFileSystem, path: string): Promise<string> {
  const destination = duplicatePath(path);
  await copyWorkspacePath(fs, path, destination);
  return destination;
}

export async function uploadWorkspaceFiles(fs: WorkspaceFileSystem, directory: string, files: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
  const root = directory ? normalizeWorkspacePath(directory) : "";
  const destinations = files.map((file) => {
    const relative = normalizeWorkspacePath(file.path);
    return { destination: root ? `${root}/${relative}` : relative, bytes: file.bytes };
  });
  if (new Set(destinations.map(({ destination }) => destination)).size !== destinations.length) throw new WorkspaceError("INVALID_PATH", "Upload contains duplicate paths.");
  const created: string[] = [];
  const createdDirectories: string[] = [];
  try {
    for (const { destination } of destinations) {
      await ensureParents(fs, destination, createdDirectories);
      await assertAbsent(fs, destination);
    }
    for (const { destination, bytes } of destinations) {
      // Include the in-flight destination: a failing write may have partially created it.
      created.push(destination);
      await fs.writeFile(destination, bytes);
    }
  } catch (error) {
    const incomplete: string[] = [];
    for (const path of created.reverse()) {
      try { await fs.removeFile(path); }
      catch (cleanupError) { incomplete.push(path); }
    }
    for (const path of [...createdDirectories].reverse()) {
      try { await fs.removeFile(path); }
      catch { incomplete.push(path); }
    }
    if (incomplete.length > 0) {
      throw new WorkspaceError(toWorkspaceError(error).code, `Upload failed: ${error instanceof Error ? error.message : String(error)}. Partial upload could not be rolled back; retained paths: ${incomplete.join(", ")}`);
    }
    throw error;
  }
}

export async function saveWorkspaceText(fs: WorkspaceFileSystem, path: string, expectedText: string, content: string): Promise<void> {
  const current = new TextDecoder("utf-8", { fatal: true }).decode(await fs.readFile(path));
  if (current !== expectedText) throw new WorkspaceError("CONFLICT", "This file changed outside the editor. Your draft is preserved; reload before saving.");
  await fs.writeFile(path, new TextEncoder().encode(content));
}

export async function readWorkspaceDirectory(fs: WorkspaceFileSystem, path: string): Promise<{ path: string; bytes: Uint8Array }[]> {
  const root = normalizeWorkspacePath(path);
  const result: { path: string; bytes: Uint8Array }[] = [];
  for (const entry of await descendants(fs, root)) {
    if (entry.kind === "file") result.push({ path: entry.path.slice(root.length + 1), bytes: await fs.readFile(entry.path) });
  }
  return result;
}
