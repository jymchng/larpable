/**
 * Wait for a machine that is still booting, instead of failing at it.
 *
 * Why this exists: the app publishes the environment the moment the adapter exists, which is
 * *before* `initialize()` has finished — the preview, the debug popover and the projects all need
 * to see the boot happen. The projects hook starts restoring the session as soon as it sees that
 * environment, and restoring writes the project's files into `/workspace`. Before this helper the
 * first of those writes threw `NotReadyError` ("Cannot write /workspace/package.json while the
 * environment is "booting"…"), and the sentence surfaced in the projects list on every cold start
 * — an error about a race the user had no part in.
 *
 * The rule now: an operation that arrives while a boot is *in progress* (`initializing` or
 * `booting`) waits for that boot to end. If it ends `ready`, the operation runs; if it ends in
 * `error` or `stopped`, the wait rejects with the same `NotReadyError` as before, and the
 * boot-failure UI is what tells the user (the projects hook does not repeat it). A machine that is
 * `idle`, failed or stopped is not booting, so nothing is waited for: the call fails immediately,
 * exactly as it always has — `NotReadyError` stays the answer for a programming error.
 */

import type { ExecutionEnvironment } from "./execution";
import { NotReadyError } from "./environment-errors";
import type { EnvironmentStatus } from "./status";

/** How long an operation waits for a boot to finish. A cold boot is tens of seconds; this is a backstop. */
export const DEFAULT_READY_TIMEOUT_MS = 5 * 60_000;

/** The statuses that mean "a boot is under way and will end on its own". */
export function isBooting(status: EnvironmentStatus): boolean {
  return status === "initializing" || status === "booting";
}

/**
 * Resolve once `environment` is `ready`.
 *
 * - `ready` now: resolves at once (no listener, no timer).
 * - booting: resolves when the status reaches `ready`; rejects with `NotReadyError` if it reaches
 *   `error`/`stopped`/`idle` instead, or if `timeoutMs` passes first.
 * - anything else: rejects at once with `NotReadyError(status, operation)`.
 */
export function whenReady(
  environment: Pick<ExecutionEnvironment, "status" | "onStatus">,
  operation: string,
  timeoutMs: number = DEFAULT_READY_TIMEOUT_MS,
): Promise<void> {
  const status = environment.status();
  if (status === "ready") return Promise.resolve();
  if (!isBooting(status)) return Promise.reject(new NotReadyError(status, operation));

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const finish = (outcome: EnvironmentStatus | "timeout"): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe?.();
      if (outcome === "ready") resolve();
      else reject(new NotReadyError(outcome === "timeout" ? environment.status() : outcome, operation));
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    unsubscribe = environment.onStatus((snapshot) => {
      if (!isBooting(snapshot.status)) finish(snapshot.status);
    });
    // A transition between the first read and the subscription must not be missed.
    const now = environment.status();
    if (!isBooting(now)) finish(now);
    if (settled) unsubscribe();
  });
}
