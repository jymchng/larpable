/**
 * Workspace-relative path helpers for the Explorer (PRD 06 §6.4). Pure: the service confines and
 * normalizes paths for real; these helpers only keep the UI's own bookkeeping (tabs, selection,
 * expansion) correct when entries move, and validate what a person types before a call is made.
 */

export function parentOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at === -1 ? "" : path.slice(0, at);
}

export function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function joinPath(directory: string, name: string): string {
  return directory === "" ? name : `${directory}/${name}`;
}

/** `src` contains `src/a.ts` and `src` itself; `""` (the root) contains everything. */
export function isWithin(path: string, ancestor: string): boolean {
  return ancestor === "" || path === ancestor || path.startsWith(`${ancestor}/`);
}

/** Where `path` lives after `from` became `to`; `null` when the move does not concern it. */
export function remapPath(path: string, from: string, to: string): string | null {
  if (path === from) return to;
  if (path.startsWith(`${from}/`)) return `${to}${path.slice(from.length)}`;
  return null;
}

/** Every ancestor directory, outermost first: `a/b/c.ts` → `["a", "a/b"]`. */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/").filter((part) => part.length > 0);
  const result: string[] = [];
  for (let index = 1; index < parts.length; index += 1) result.push(parts.slice(0, index).join("/"));
  return result;
}

/** Lower-case extension without the dot, `""` when there is none (dotfiles have none). */
export function extensionOf(path: string): string {
  const name = nameOf(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Why a typed file or folder name is unusable, or `null` when it is fine. */
export function validateName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0) return "Enter a name.";
  if (name === "." || name === "..") return "That name is reserved.";
  if (name.includes("/") || name.includes("\\")) return "A name cannot contain a slash.";
  if (name.includes("\0")) return "A name cannot contain a NUL character.";
  if (name.length > 255) return "That name is too long (255 characters at most).";
  return null;
}

/**
 * Normalize a typed workspace-relative directory (`./src/`, `src//lib`) or explain why it is
 * outside the workspace. Returns `{ path }` or `{ error }`.
 */
export function normalizeDirectoryInput(input: string): { path: string } | { error: string } {
  const trimmed = input.trim().replace(/\\/g, "/");
  if (trimmed.startsWith("/")) return { error: "Use a path inside the workspace (no leading slash)." };
  const parts = trimmed.split("/").filter((part) => part.length > 0 && part !== ".");
  if (parts.some((part) => part === "..")) return { error: "A path cannot leave the workspace (`..`)." };
  if (parts.some((part) => part.includes("\0"))) return { error: "A path cannot contain a NUL character." };
  return { path: parts.join("/") };
}

/** Drop paths whose ancestor is also in the list (deleting `src` already deletes `src/a.ts`). */
export function topLevelPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)];
  return unique.filter((path) => !unique.some((other) => other !== path && isWithin(path, other) && other !== ""));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
