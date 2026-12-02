/**
 * Workspace-relative path rules (PRD 06 §10): the one place that decides what a path the UI
 * hands the workspace service may look like.
 *
 * The service speaks workspace-relative paths (`src/App.tsx`, `""` for the root) and only
 * turns them into guest-absolute ones (`/workspace/src/App.tsx`) at the environment
 * boundary. Normalisation is deliberately strict rather than forgiving: `a//b`, `./a/./b`,
 * `a/../b`, an absolute path, a NUL or a control character are refused with `INVALID_PATH`
 * instead of being "fixed", because a path that needs fixing came from somewhere that should
 * be told. The one convenience kept is the one people type: backslashes, a leading `./` and a
 * trailing `/`.
 */

import { joinGuestPath, relativeToWorkspace, resolveWorkspacePath } from "@/env/paths";

import { WorkspaceError } from "./errors";

/** Longest workspace-relative path accepted, in UTF-16 code units. */
export const MAX_PATH_LENGTH = 4_096;
/** Longest single name accepted, in UTF-8 bytes (the usual `NAME_MAX`). */
export const MAX_NAME_BYTES = 255;

// Control characters (including NUL, newline and DEL) break guest command output parsing and
// are never a name a person meant to type.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const encoder = new TextEncoder();

function invalid(input: string, reason: string): WorkspaceError {
  return new WorkspaceError("INVALID_PATH", `${JSON.stringify(input)} is not a valid workspace path: ${reason}.`);
}

/**
 * Normalise a workspace-relative path, or throw `INVALID_PATH`.
 *
 * ```ts
 * normalizePath("./src\\App.tsx/"); // "src/App.tsx"
 * normalizePath("");                 // "" (the root), unless allowRoot is false
 * normalizePath("../etc");           // throws
 * ```
 */
export function normalizePath(input: string, options: { allowRoot?: boolean } = {}): string {
  if (typeof input !== "string") throw invalid(String(input), "not a string");
  if (CONTROL.test(input)) throw invalid(input, "control characters are not allowed");
  const path = input.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (path === "" || path === ".") {
    if (options.allowRoot === false) throw invalid(input, "a name is required");
    return "";
  }
  if (path.startsWith("/")) throw invalid(input, "absolute paths are not allowed");
  if (path.length > MAX_PATH_LENGTH) throw invalid(input, "the path is too long");
  for (const segment of path.split("/")) {
    if (segment === "") throw invalid(input, "empty path segment");
    if (segment === "." || segment === "..") throw invalid(input, "relative segments are not allowed");
    if (encoder.encode(segment).byteLength > MAX_NAME_BYTES) throw invalid(input, "a name is too long");
  }
  return path;
}

/** Validate a single new name (rename, new file): no separators, no `.`/`..`, not blank. */
export function validateName(name: string): string {
  if (typeof name !== "string" || name.trim() === "") throw invalid(String(name), "a name is required");
  if (name.includes("/") || name.includes("\\")) throw invalid(name, "a name cannot contain a slash");
  if (name === "." || name === "..") throw invalid(name, "relative segments are not allowed");
  if (CONTROL.test(name)) throw invalid(name, "control characters are not allowed");
  if (encoder.encode(name).byteLength > MAX_NAME_BYTES) throw invalid(name, "the name is too long");
  return name;
}

/** `src/a/b.ts` → `src/a`; a top-level name → `""`. */
export function parentPath(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

/** `src/a/b.ts` → `b.ts`. */
export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Join two already-normalised relative paths; `""` is the root. */
export function joinPath(directory: string, name: string): string {
  if (directory === "") return name;
  if (name === "") return directory;
  return `${directory}/${name}`;
}

/** True when `path` is `ancestor` itself or inside it. The root contains everything. */
export function isSameOrDescendant(path: string, ancestor: string): boolean {
  return ancestor === "" || path === ancestor || path.startsWith(`${ancestor}/`);
}

/** Every proper ancestor of `path`, outermost first (`a/b/c` → `["a", "a/b"]`). */
export function ancestorsOf(path: string): string[] {
  const parts = path.split("/").filter((part) => part !== "");
  const result: string[] = [];
  for (let index = 1; index < parts.length; index += 1) result.push(parts.slice(0, index).join("/"));
  return result;
}

/** Re-point `path` when `from` moved to `to` (a selection inside a renamed folder). */
export function remapPath(path: string, from: string, to: string): string {
  if (path !== from && !path.startsWith(`${from}/`)) return path;
  return `${to}${path.slice(from.length)}`;
}

/**
 * The guest-absolute path for a normalised relative one. Goes through the environment's own
 * `resolveWorkspacePath` as a second fence, so a bug here still cannot leave the root.
 */
export function toGuestPath(root: string, relative: string): string {
  if (relative === "") return resolveWorkspacePath(root, root);
  try {
    return resolveWorkspacePath(root, joinGuestPath(root, relative));
  } catch (cause) {
    throw new WorkspaceError("INVALID_PATH", `${JSON.stringify(relative)} is outside the workspace.`, { cause });
  }
}

/** The workspace-relative path for a guest path, or null when it is not inside the root. */
export function fromGuestPath(root: string, guest: string): string | null {
  const normalizedRoot = `/${root.split("/").filter((part) => part !== "" && part !== ".").join("/")}`;
  const relative = relativeToWorkspace(normalizedRoot, guest);
  if (relative === "") return guest === normalizedRoot ? "" : null;
  if (relative === guest) return null;
  return relative;
}

/** Convert simple glob ignore patterns (`*.log`, `tmp?`) to a matcher on single names. */
export function createIgnoreMatcher(patterns: readonly string[]): (name: string) => boolean {
  const exact = new Set<string>();
  const globs: RegExp[] = [];
  for (const pattern of patterns) {
    if (pattern === "") continue;
    if (!/[*?]/.test(pattern)) {
      exact.add(pattern);
      continue;
    }
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    globs.push(new RegExp(`^${source}$`));
  }
  return (name) => exact.has(name) || globs.some((glob) => glob.test(name));
}
