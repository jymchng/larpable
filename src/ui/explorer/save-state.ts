/**
 * One open file's editing and save state, as a pure reducer (PRD 06 §6.7).
 *
 * The rules this module exists to make impossible to get wrong:
 *
 * - **No silent overwrite.** A save carries the version the editor read (`expectedVersion`), so
 *   the service refuses with `CONFLICT` when the agent or the terminal changed the file since.
 *   Overwriting a newer change is a separate, explicit action that names the version it replaces.
 * - **No premature "saved".** The status becomes `saved` only on the service's confirmation.
 * - **The draft is not the file.** `base` is what the workspace holds (as last read or written),
 *   `draft` is what the editor holds; dirty means they differ.
 *
 * Statuses: clean, dirty, saving, saved, save-failed, external-modification (the disk changed
 * while the draft is dirty — the next save will conflict), conflict, deleted, unavailable, and
 * loading.
 */

import type { FileVersion } from "@/workspace/types";

export type DocumentStatus =
  | "loading"
  | "clean"
  | "dirty"
  | "saving"
  | "saved"
  | "save-failed"
  | "external-modification"
  | "conflict"
  | "deleted"
  | "unavailable";

/** What the editor pane can do with the content. */
export type ContentKind = "text" | "image" | "binary" | "too-large" | "none";

export interface EditorDocument {
  path: string;
  status: DocumentStatus;
  kind: ContentKind;
  /** The workspace's content, as last read or written. */
  base: string;
  /** The editor's content. */
  draft: string;
  version: FileVersion | null;
  /** Bytes for image previews only (bounded by the reader). */
  bytes: Uint8Array | null;
  size: number | null;
  /** Why editing is off (too large, binary, …), or null when the file is editable. */
  readOnlyReason: string | null;
  /** Last failure, unavailable reason, or conflict explanation. */
  error: string | null;
  /** The newer on-disk content a conflict is about, once read. */
  conflict: { text: string | null; version: FileVersion } | null;
  /** Requested cursor line (search result, intent). Consumed by the editor. */
  line: number | null;
}

export type DocumentAction =
  | { type: "load-start" }
  | { type: "loaded-text"; text: string; version: FileVersion; readOnlyReason?: string | null }
  | { type: "loaded-other"; kind: Exclude<ContentKind, "text" | "none">; bytes?: Uint8Array | null; size: number | null; version?: FileVersion | null; reason: string }
  | { type: "unavailable"; message: string }
  | { type: "edit"; text: string }
  | { type: "revert" }
  | { type: "save-start" }
  | { type: "save-success"; version: FileVersion; text: string }
  | { type: "save-failure"; message: string; conflict?: boolean }
  | { type: "conflict-loaded"; text: string | null; version: FileVersion }
  | { type: "external-change" }
  | { type: "deleted" }
  | { type: "renamed"; path: string }
  | { type: "settle" }
  | { type: "goto"; line: number | null };

export function createDocument(path: string, line: number | null = null): EditorDocument {
  return {
    path,
    status: "loading",
    kind: "none",
    base: "",
    draft: "",
    version: null,
    bytes: null,
    size: null,
    readOnlyReason: null,
    error: null,
    conflict: null,
    line,
  };
}

export function isDirty(doc: EditorDocument): boolean {
  return doc.kind === "text" && doc.draft !== doc.base;
}

const STICKY: ReadonlySet<DocumentStatus> = new Set(["conflict", "external-modification", "deleted"]);

export function documentReducer(doc: EditorDocument, action: DocumentAction): EditorDocument {
  switch (action.type) {
    case "load-start":
      return { ...doc, status: "loading", error: null };
    case "loaded-text":
      return {
        ...doc,
        status: "clean",
        kind: "text",
        base: action.text,
        draft: action.text,
        version: action.version,
        bytes: null,
        size: action.version.size,
        readOnlyReason: action.readOnlyReason ?? null,
        error: null,
        conflict: null,
      };
    case "loaded-other":
      return {
        ...doc,
        status: "clean",
        kind: action.kind,
        base: "",
        draft: "",
        version: action.version ?? null,
        bytes: action.bytes ?? null,
        size: action.size,
        readOnlyReason: action.reason,
        error: null,
        conflict: null,
      };
    case "unavailable":
      return { ...doc, status: "unavailable", error: action.message, conflict: null };
    case "edit": {
      if (doc.kind !== "text" || doc.readOnlyReason !== null) return doc;
      const draft = action.text;
      if (STICKY.has(doc.status)) return { ...doc, draft };
      return { ...doc, draft, status: draft === doc.base ? "clean" : "dirty", error: doc.status === "save-failed" ? null : doc.error };
    }
    case "revert":
      return { ...doc, draft: doc.base, status: doc.status === "deleted" ? "deleted" : "clean", error: null, conflict: null };
    case "save-start":
      return { ...doc, status: "saving", error: null };
    case "save-success":
      return {
        ...doc,
        base: action.text,
        version: action.version,
        size: action.version.size,
        status: doc.draft === action.text ? "saved" : "dirty",
        error: null,
        conflict: null,
      };
    case "save-failure":
      return { ...doc, status: action.conflict === true ? "conflict" : "save-failed", error: action.message };
    case "conflict-loaded":
      return { ...doc, status: "conflict", conflict: { text: action.text, version: action.version } };
    case "external-change":
      // Only a dirty draft has something to protect; a clean one is reloaded by the caller.
      return isDirty(doc) && doc.status !== "conflict" ? { ...doc, status: "external-modification" } : doc;
    case "deleted":
      return { ...doc, status: "deleted", version: null, error: null, conflict: null };
    case "renamed":
      return { ...doc, path: action.path };
    case "settle":
      return doc.status === "saved" ? { ...doc, status: "clean" } : doc;
    case "goto":
      return { ...doc, line: action.line };
  }
}

/** Whether a Save button does anything right now. */
export function canSave(doc: EditorDocument): boolean {
  if (doc.kind !== "text" || doc.readOnlyReason !== null || doc.status === "saving" || doc.status === "loading" || doc.status === "unavailable") return false;
  return isDirty(doc) || doc.status === "deleted";
}

/**
 * The write a Save performs: the draft, guarded by the version the editor read. A deleted file
 * is re-created only if nothing has appeared at its path since (`expectedVersion: null`).
 */
export function saveRequest(doc: EditorDocument): { content: string; expectedVersion: FileVersion | null } {
  return { content: doc.draft, expectedVersion: doc.status === "deleted" ? null : doc.version };
}

/** The explicit overwrite: replaces exactly the newer version the conflict showed, nothing later. */
export function overwriteRequest(doc: EditorDocument): { content: string; expectedVersion: FileVersion } | null {
  return doc.conflict === null ? null : { content: doc.draft, expectedVersion: doc.conflict.version };
}

export function statusLabel(doc: EditorDocument): string {
  switch (doc.status) {
    case "loading":
      return "Reading…";
    case "clean":
      return doc.readOnlyReason === null ? "No unsaved changes" : "Read-only";
    case "dirty":
      return "Unsaved changes";
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "save-failed":
      return `Save failed${doc.error === null ? "" : `: ${doc.error}`}`;
    case "external-modification":
      return "Changed on disk — your edits are not saved";
    case "conflict":
      return "Conflict: the file changed on disk";
    case "deleted":
      return "Deleted on disk";
    case "unavailable":
      return doc.error ?? "Unavailable";
  }
}

export type StatusTone = "neutral" | "warning" | "danger" | "success" | "info";

export function statusTone(doc: EditorDocument): StatusTone {
  switch (doc.status) {
    case "dirty":
    case "external-modification":
      return "warning";
    case "conflict":
    case "save-failed":
    case "deleted":
    case "unavailable":
      return "danger";
    case "saved":
      return "success";
    case "saving":
    case "loading":
      return "info";
    case "clean":
      return "neutral";
  }
}
