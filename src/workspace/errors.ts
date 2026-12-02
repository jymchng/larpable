/**
 * Typed failures for the workspace service (PRD 06 §4.2: "Return typed errors").
 *
 * The UI decides what to say from `code`, never from a message: a `CONFLICT` offers reload /
 * compare / overwrite, an `UNAVAILABLE` says the machine is not ready, an `INVALID_PATH`
 * points at the name field. Messages stay human-readable and keep the underlying cause's
 * wording where it is useful (the guest's own `stderr`, the environment's message).
 */

import type { WorkspaceErrorCode } from "./types";

export interface WorkspaceErrorOptions extends ErrorOptions {
  /** Workspace-relative paths the failure is about, e.g. what an upload wrote before failing. */
  paths?: readonly string[];
}

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;
  readonly paths: readonly string[];

  constructor(code: WorkspaceErrorCode, message: string = defaultMessage(code), options: WorkspaceErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "WorkspaceError";
    this.code = code;
    this.paths = options.paths ?? [];
  }
}

const CODES: ReadonlySet<string> = new Set<WorkspaceErrorCode>([
  "UNAVAILABLE",
  "INVALID_PATH",
  "NOT_FOUND",
  "ALREADY_EXISTS",
  "NOT_A_DIRECTORY",
  "IS_A_DIRECTORY",
  "CONFLICT",
  "TOO_LARGE",
  "BINARY",
  "CANCELLED",
  "TIMEOUT",
  "IO_ERROR",
]);

/**
 * True for a {@link WorkspaceError} — or anything shaped like one (an error with a known
 * workspace `code`), so the in-memory test service's errors and errors that crossed a module
 * boundary (two bundled copies) are recognised too.
 */
export function isWorkspaceError(value: unknown, code?: WorkspaceErrorCode): value is WorkspaceError {
  if (!(value instanceof Error)) return false;
  const candidate = (value as { code?: unknown }).code;
  if (typeof candidate !== "string" || !CODES.has(candidate)) return false;
  return code === undefined || candidate === code;
}

export function defaultMessage(code: WorkspaceErrorCode): string {
  switch (code) {
    case "UNAVAILABLE":
      return "The Linux machine is not ready.";
    case "INVALID_PATH":
      return "Choose a valid path inside the workspace.";
    case "NOT_FOUND":
      return "That path does not exist.";
    case "ALREADY_EXISTS":
      return "That path already exists.";
    case "NOT_A_DIRECTORY":
      return "That path is not a folder.";
    case "IS_A_DIRECTORY":
      return "That path is a folder.";
    case "CONFLICT":
      return "This file changed outside the editor. Your draft is preserved; reload before saving.";
    case "TOO_LARGE":
      return "That is too large.";
    case "BINARY":
      return "This file is not UTF-8 text.";
    case "CANCELLED":
      return "The operation was cancelled.";
    case "TIMEOUT":
      return "The operation timed out.";
    case "IO_ERROR":
      return "The filesystem operation failed.";
  }
}

/** Environment error codes (`src/env/environment-errors.ts`), matched structurally. */
const ENVIRONMENT_CODES: Record<string, WorkspaceErrorCode> = {
  "not-ready": "UNAVAILABLE",
  busy: "UNAVAILABLE",
  boot: "UNAVAILABLE",
  shutdown: "UNAVAILABLE",
  "outside-workspace": "INVALID_PATH",
  timeout: "TIMEOUT",
  cancelled: "CANCELLED",
  spawn: "IO_ERROR",
};

/** POSIX errno names, as unkernel's `FsError` (and Node's fs) carry them in `code`. */
const ERRNO_CODES: Record<string, WorkspaceErrorCode> = {
  ENOENT: "NOT_FOUND",
  EEXIST: "ALREADY_EXISTS",
  ENOTEMPTY: "IO_ERROR",
  ENOTDIR: "NOT_A_DIRECTORY",
  EISDIR: "IS_A_DIRECTORY",
  EFBIG: "TOO_LARGE",
  ENAMETOOLONG: "INVALID_PATH",
  EINVAL: "INVALID_PATH",
  ELOOP: "INVALID_PATH",
};

/**
 * Normalise anything thrown below the service into a {@link WorkspaceError}, keeping the
 * original message and the original error as `cause`.
 *
 * `file-not-found` deserves a closer look: the environment's in-memory filesystem reports
 * "is a directory", "is not a directory" and "is not empty" through the same class, so the
 * message decides between them.
 */
export function toWorkspaceError(error: unknown, fallback: WorkspaceErrorCode = "IO_ERROR"): WorkspaceError {
  if (error instanceof WorkspaceError) return error;
  if (isWorkspaceError(error)) return new WorkspaceError(error.code, error.message, { cause: error });

  const message = error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  const text = message === "" ? undefined : message;
  if (error instanceof Error && error.name === "AbortError") return new WorkspaceError("CANCELLED", text, { cause: error });

  const raw = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof raw === "string") {
    if (raw === "file-not-found") {
      if (/is not a directory/.test(message)) return new WorkspaceError("NOT_A_DIRECTORY", text, { cause: error });
      if (/is a directory/.test(message)) return new WorkspaceError("IS_A_DIRECTORY", text, { cause: error });
      if (/is not empty/.test(message)) return new WorkspaceError("IO_ERROR", text, { cause: error });
      return new WorkspaceError("NOT_FOUND", text, { cause: error });
    }
    const mapped = ENVIRONMENT_CODES[raw] ?? ERRNO_CODES[raw];
    if (mapped !== undefined) return new WorkspaceError(mapped, text, { cause: error });
  }
  return new WorkspaceError(fallback, text, { cause: error });
}

/** Throw `CANCELLED` when the signal already fired. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new WorkspaceError("CANCELLED");
}
