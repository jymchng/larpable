/**
 * Running a guest program for the workspace service: argv only (never a shell string, so a
 * file name or a search query is never re-parsed), bounded in time and output, and with the
 * three outcomes the callers actually branch on:
 *
 * - `ran`: the program ran; inspect `exitCode`.
 * - `missing`: the program is not there or could not be spawned (exit 126/127, spawn error)
 *   — the caller uses its primitive fallback.
 * - `timeout`: the budget expired; `result` holds the partial output.
 *
 * Cancellation (the caller's signal) and "machine not ready" are thrown as `CANCELLED` and
 * `UNAVAILABLE`, because no fallback can help with either.
 */

import type { ExecutionEnvironment, ExecutionResult } from "@/env/execution";

import { throwIfAborted, toWorkspaceError, WorkspaceError } from "./errors";

export type GuestOutcome =
  | { kind: "ran"; result: ExecutionResult }
  | { kind: "missing"; reason: string }
  | { kind: "timeout"; result: ExecutionResult | null };

export interface GuestCommandOptions {
  timeoutMs: number;
  maxBufferBytes?: number;
  signal?: AbortSignal;
}

export async function runGuestCommand(
  environment: ExecutionEnvironment,
  file: string,
  args: readonly string[],
  options: GuestCommandOptions,
): Promise<GuestOutcome> {
  throwIfAborted(options.signal);
  let result: ExecutionResult;
  try {
    result = await environment.executeArgv(file, args, {
      timeoutMs: options.timeoutMs,
      ...(options.maxBufferBytes === undefined ? {} : { maxBufferBytes: options.maxBufferBytes }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch (error) {
    if (options.signal?.aborted === true) throw new WorkspaceError("CANCELLED", undefined, { cause: error });
    const mapped = toWorkspaceError(error);
    if (mapped.code === "TIMEOUT") {
      const partial = (error as { result?: ExecutionResult }).result;
      return { kind: "timeout", result: partial ?? null };
    }
    if (mapped.code === "CANCELLED" || mapped.code === "UNAVAILABLE") throw mapped;
    return { kind: "missing", reason: mapped.message };
  }
  throwIfAborted(options.signal);
  if (result.exitCode === 126 || result.exitCode === 127) {
    return { kind: "missing", reason: result.stderr.trim() || `${file} is not available` };
  }
  return { kind: "ran", result };
}
