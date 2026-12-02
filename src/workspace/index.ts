/** The workspace layer (PRD 06 §4): one typed service over the guest filesystem. */

export * from "./types";
export { WorkspaceError, isWorkspaceError, toWorkspaceError, throwIfAborted, defaultMessage } from "./errors";
export type { WorkspaceErrorOptions } from "./errors";
export { createEventHub } from "./events";
export type { EventHub } from "./events";
export { fingerprint, sha256Hex, sameVersion, versionOf } from "./version";
export {
  MAX_NAME_BYTES,
  MAX_PATH_LENGTH,
  ancestorsOf,
  baseName,
  createIgnoreMatcher,
  fromGuestPath,
  isSameOrDescendant,
  joinPath,
  normalizePath,
  parentPath,
  remapPath,
  toGuestPath,
  validateName,
} from "./paths";
export { RECONCILE_MAX_NODES, SelfChangeLedger, diffSnapshots, snapshotWithFind, toSnapshot, walkWorkspace } from "./reconcile";
export type { Snapshot, SnapshotEntry, WalkEntry, WalkOptions, WalkResult } from "./reconcile";
export { DEFAULT_SEARCH_LIMITS, MAX_QUERY_LENGTH, MAX_REGEX_LENGTH, searchWorkspace } from "./search";
export type { SearchLimits } from "./search";
export { runGuestCommand } from "./guest";
export type { GuestOutcome } from "./guest";
export {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_TREE_MAX_BYTES,
  DEFAULT_TREE_MAX_FILES,
  DEFAULT_UPLOAD_MAX_BYTES,
  DEFAULT_UPLOAD_MAX_FILES,
  createWorkspaceService,
} from "./service";
export type { WorkspaceServiceOptions } from "./service";
export { WorkspaceServiceContext, useReconciliation, useWorkspaceEvents, useWorkspaceService } from "./react";
export type { ReconciliationControl, ReconciliationOptions } from "./react";
