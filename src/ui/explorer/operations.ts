/**
 * Small pure helpers behind the Explorer's file operations (PRD 06 §6.4, §10): error wording,
 * upload validation, delete-confirmation wording, and the context menu's item list. The
 * component performs the calls; these decide what is allowed and what is said.
 */

import type { WorkspaceEntryKind, WorkspaceErrorCode } from "@/workspace/types";
import { joinPath, nameOf, normalizeDirectoryInput, validateName } from "@/ui/explorer/paths";

/** The error's workspace code, read defensively (any thrown value may arrive here). */
export function errorCode(error: unknown): WorkspaceErrorCode | null {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? (code as WorkspaceErrorCode) : null;
}

export function errorMessage(error: unknown): string {
  switch (errorCode(error)) {
    case "UNAVAILABLE":
      return "the Linux machine is not ready";
    case "INVALID_PATH":
      return "that path is not inside the workspace";
    case "NOT_FOUND":
      return "it no longer exists";
    case "ALREADY_EXISTS":
      return "something with that name already exists";
    case "NOT_A_DIRECTORY":
      return "the destination is not a folder";
    case "IS_A_DIRECTORY":
      return "that is a folder";
    case "CONFLICT":
      return "the file changed on disk since it was opened";
    case "TOO_LARGE":
      return "it is too large";
    case "BINARY":
      return "it is not UTF-8 text";
    case "CANCELLED":
      return "it was cancelled";
    case "TIMEOUT":
      return "the machine did not answer in time";
    case "IO_ERROR":
      return "the filesystem reported an error";
    default:
      break;
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return String(error);
}

/* ----------------------------------------------------------------- uploads */

export const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 500;

export interface UploadCandidate {
  /** Relative path as the browser gave it (`webkitRelativePath` or the file's name). */
  path: string;
  size: number;
}

/** Why an upload batch is refused, or null when every file may be read and sent. */
export function validateUpload(files: readonly UploadCandidate[]): string | null {
  if (files.length === 0) return "No files were chosen.";
  if (files.length > MAX_UPLOAD_FILES) return `Upload at most ${String(MAX_UPLOAD_FILES)} files at once.`;
  let total = 0;
  for (const file of files) {
    const parts = file.path.replace(/\\/g, "/").split("/").filter((part) => part.length > 0);
    if (parts.length === 0 || parts.some((part) => validateName(part) !== null)) return `"${file.path}" is not a valid file name.`;
    if (file.size > MAX_UPLOAD_FILE_BYTES) return `"${nameOf(file.path)}" is larger than ${String(MAX_UPLOAD_FILE_BYTES / (1024 * 1024))} MB.`;
    total += file.size;
  }
  if (total > MAX_UPLOAD_TOTAL_BYTES) return `The files add up to more than ${String(MAX_UPLOAD_TOTAL_BYTES / (1024 * 1024))} MB.`;
  return null;
}

/* ---------------------------------------------------------------- download */

export const ZIP_MAX_BYTES = 64 * 1024 * 1024;
export const ZIP_MAX_FILES = 5_000;

export function zipNameFor(path: string): string {
  return `${path === "" ? "workspace" : nameOf(path)}.zip`;
}

/* ------------------------------------------------------------------ delete */

export interface DeleteTarget {
  path: string;
  kind: WorkspaceEntryKind;
}

/** The confirmation sentence: it says plainly when a folder's contents go with it. */
export function deleteDescription(targets: readonly DeleteTarget[]): string {
  const directories = targets.filter((target) => target.kind === "directory");
  if (targets.length === 1) {
    const [target] = targets as [DeleteTarget];
    return target.kind === "directory"
      ? `The folder "${target.path}" and everything inside it will be deleted from the workspace. This cannot be undone.`
      : `"${target.path}" will be deleted from the workspace. This cannot be undone.`;
  }
  const folders = directories.length === 0 ? "" : ` ${String(directories.length)} of them ${directories.length === 1 ? "is a folder" : "are folders"}, and everything inside ${directories.length === 1 ? "it" : "them"} will be deleted too.`;
  return `${String(targets.length)} items will be deleted from the workspace.${folders} This cannot be undone.`;
}

/* ------------------------------------------------------------ move / copy */

/** Resolve the move/copy dialog's answer into a destination path, or why it is unusable. */
export function resolveDestination(source: string, directoryInput: string, nameInput: string, kind: WorkspaceEntryKind): { path: string } | { error: string } {
  const directory = normalizeDirectoryInput(directoryInput);
  if ("error" in directory) return directory;
  const nameError = validateName(nameInput);
  if (nameError !== null) return { error: nameError };
  const destination = joinPath(directory.path, nameInput.trim());
  if (destination === source) return { error: "Choose a different folder or name." };
  if (kind === "directory" && (directory.path === source || directory.path.startsWith(`${source}/`))) {
    return { error: "A folder cannot be moved or copied into itself." };
  }
  return { path: destination };
}

/* ------------------------------------------------------------ menu items */

export type MenuAction =
  | "open"
  | "open-new-tab"
  | "toggle"
  | "add-to-composer"
  | "ask-ai"
  | "copy-path"
  | "insert-in-terminal"
  | "new-file"
  | "new-folder"
  | "upload"
  | "rename"
  | "duplicate"
  | "move"
  | "copy"
  | "download"
  | "download-zip"
  | "delete";

export interface MenuItem {
  action: MenuAction;
  label: string;
  destructive?: boolean;
  /** Visual separator before this item. */
  separated?: boolean;
}

export function menuItemsFor(kind: WorkspaceEntryKind | "multiple", options: { expanded?: boolean; composer?: boolean } = {}): MenuItem[] {
  const composer = options.composer !== false;
  if (kind === "multiple") {
    return [
      ...(composer ? [{ action: "add-to-composer", label: "Add to Composer" } as const, { action: "ask-ai", label: "Ask AI about these" } as const] : []),
      { action: "copy-path", label: "Copy paths" },
      { action: "insert-in-terminal", label: "Insert paths in terminal" },
      { action: "delete", label: "Delete…", destructive: true, separated: true },
    ];
  }
  if (kind === "directory") {
    return [
      { action: "toggle", label: options.expanded === true ? "Collapse" : "Expand" },
      { action: "open", label: "Open" },
      ...(composer ? [{ action: "add-to-composer", label: "Add to Composer", separated: true } as const, { action: "ask-ai", label: "Ask AI" } as const] : []),
      { action: "copy-path", label: "Copy path" },
      { action: "insert-in-terminal", label: "Insert path in terminal" },
      { action: "new-file", label: "New file…", separated: true },
      { action: "new-folder", label: "New folder…" },
      { action: "upload", label: "Upload files…" },
      { action: "rename", label: "Rename…", separated: true },
      { action: "duplicate", label: "Duplicate" },
      { action: "move", label: "Move…" },
      { action: "copy", label: "Copy to…" },
      { action: "download-zip", label: "Download as ZIP" },
      { action: "delete", label: "Delete…", destructive: true, separated: true },
    ];
  }
  return [
    { action: "open", label: "Open" },
    { action: "open-new-tab", label: "Open in new tab" },
    ...(composer ? [{ action: "add-to-composer", label: "Add to Composer", separated: true } as const, { action: "ask-ai", label: "Ask AI" } as const] : []),
    { action: "copy-path", label: "Copy path" },
    { action: "insert-in-terminal", label: "Insert path in terminal" },
    { action: "rename", label: "Rename…", separated: true },
    { action: "duplicate", label: "Duplicate" },
    { action: "move", label: "Move…" },
    { action: "copy", label: "Copy to…" },
    { action: "download", label: "Download" },
    { action: "delete", label: "Delete…", destructive: true, separated: true },
  ];
}
