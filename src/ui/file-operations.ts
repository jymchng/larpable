/** Workspace-scoped file operations composed from the execution environment's safe primitives. */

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
  const path = input.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!path || path.includes("\0") || path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "." || part === "")) {
    throw new Error("Choose a valid path inside the workspace.");
  }
  return path;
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
  if (kind === "symlink") throw new Error("Copying symbolic links is not supported.");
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
  if ((await fs.listFiles(parent(path))).some((entry) => entry.path === path)) throw new Error(`Path already exists: ${path}`);
}

async function ensureParents(fs: WorkspaceFileSystem, path: string): Promise<void> {
  const parts = parent(path).split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const existing = (await fs.listFiles(parent(current))).find((entry) => entry.path === current);
    if (existing === undefined) await fs.createDirectory(current);
    else if (existing.kind !== "directory") throw new Error(`Not a directory: ${current}`);
  }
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
  if (source === destination || destination.startsWith(`${source}/`)) throw new Error("Cannot copy a path into itself.");
  const sourceEntry = (await fs.listFiles(parent(source))).find((entry) => entry.path === source);
  if (!sourceEntry) throw new Error(`Path not found: ${source}`);
  const destinationEntry = (await fs.listFiles(parent(destination))).find((entry) => entry.path === destination);
  if (destinationEntry) throw new Error(`Path already exists: ${destination}`);
  await ensureParents(fs, destination);
  try {
    await copyTree(fs, source, destination, sourceEntry.kind);
  } catch (error) {
    try { await deleteWorkspacePath(fs, destination); } catch { /* Destination may not yet exist or cleanup can fail. */ }
    throw error;
  }
}

export async function deleteWorkspacePath(fs: WorkspaceFileSystem, input: string): Promise<void> {
  const path = normalizeWorkspacePath(input);
  const entry = (await fs.listFiles(parent(path))).find((item) => item.path === path);
  if (!entry) throw new Error(`Path not found: ${path}`);
  if (entry.kind === "directory") {
    for (const child of await fs.listFiles(path)) await deleteWorkspacePath(fs, child.path);
  }
  await fs.removeFile(path);
}

export async function moveWorkspacePath(fs: WorkspaceFileSystem, sourceInput: string, destinationInput: string): Promise<void> {
  const source = normalizeWorkspacePath(sourceInput);
  const destination = normalizeWorkspacePath(destinationInput);
  if (source === destination || destination.startsWith(`${source}/`)) throw new Error("Cannot move a path into itself.");
  const sourceEntry = (await fs.listFiles(parent(source))).find((entry) => entry.path === source);
  if (!sourceEntry) throw new Error(`Path not found: ${source}`);
  if ((await fs.listFiles(parent(destination))).some((entry) => entry.path === destination)) throw new Error(`Path already exists: ${destination}`);
  await ensureParents(fs, destination);
  try {
    await copyTree(fs, source, destination, sourceEntry.kind);
  } catch (error) {
    try { await deleteWorkspacePath(fs, destination); } catch { /* Best-effort cleanup of a partial destination. */ }
    throw error;
  }
  // Retain the complete destination if deleting the original fails.
  try {
    await deleteWorkspacePath(fs, source);
  } catch (error) {
    throw new Error(`Copied to ${destination}, but could not remove the original ${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function renameWorkspacePath(fs: WorkspaceFileSystem, source: string, newName: string): Promise<string> {
  if (!newName || newName === "." || newName === ".." || newName.includes("/") || newName.includes("\\") || newName.includes("\0")) throw new Error("Enter a valid single path name.");
  const from = normalizeWorkspacePath(source);
  const to = parent(from) ? `${parent(from)}/${newName}` : newName;
  await moveWorkspacePath(fs, from, to);
  return to;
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
  if (new Set(destinations.map(({ destination }) => destination)).size !== destinations.length) throw new Error("Upload contains duplicate paths.");
  for (const { destination } of destinations) {
    await ensureParents(fs, destination);
    await assertAbsent(fs, destination);
  }
  const created: string[] = [];
  try {
    for (const { destination, bytes } of destinations) {
      await fs.writeFile(destination, bytes);
      created.push(destination);
    }
  } catch (error) {
    for (const path of created.reverse()) {
      try { await fs.removeFile(path); } catch { /* Best-effort rollback. */ }
    }
    throw error;
  }
}

export async function saveWorkspaceText(fs: WorkspaceFileSystem, path: string, expectedText: string, content: string): Promise<void> {
  const current = new TextDecoder("utf-8", { fatal: true }).decode(await fs.readFile(path));
  if (current !== expectedText) throw new Error("This file changed outside the editor. Your draft is preserved; reload before saving.");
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
