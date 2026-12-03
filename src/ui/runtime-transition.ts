/**
 * Deciding *when* a runtime went away (PRD 08 §10).
 *
 * §10 asks to "reconcile displayed process state with the actual backend" on reconnection, and not
 * to promise process persistence across a runtime restart. That leaves one question this module
 * answers, and it is a question a component gets wrong easily: **when** does the state on screen
 * stop being true?
 *
 * The answer is "on the transition out of `ready`", not "whenever it is not ready". The difference
 * matters in two directions:
 *
 * - On first mount the status is `idle` and nothing has run yet. Reconciling there is harmless but
 *   meaningless, and a naive `status !== "ready"` check fires it on every boot, which would mark
 *   processes lost that a *previous* boot had already finished.
 * - A boot that is still initialising has never had a process to lose; only a machine that *was*
 *   ready and is no longer has anything to reconcile.
 *
 * Extracted from `App.tsx` because the surrounding component cannot be rendered in a test without a
 * guest VM, and an unverified "when" is exactly the kind of bug that only shows up when a user's
 * long build silently stays green after the machine died.
 */

import { useEffect, useRef, useState } from "react";

import type { EnvironmentStatus } from "@/env/status";

/** Why the runtime went away, in the two words the registry distinguishes. */
export type RuntimeDownReason = "stopped" | "lost";

/**
 * The reason the runtime is down, but only on the render where it *became* down.
 *
 * Returns `null` on every other render, so an effect keyed on the value runs exactly once per
 * outage rather than on every re-render during it.
 */
export function useRuntimeDownReason(status: EnvironmentStatus): RuntimeDownReason | null {
  const [reason, setReason] = useState<RuntimeDownReason | null>(null);
  // Whether the machine was ready on the previous render. A ref, not state: this is a fact about
  // the previous render, and making it state would add a render for something nothing displays.
  const wasReady = useRef(status === "ready");

  useEffect(() => {
    const ready = status === "ready";
    if (wasReady.current && !ready) {
      // `stopped` is the machine being shut down on purpose; anything else that leaves `ready`
      // (`error`, or a return to `initializing`) is a connection that was lost.
      setReason(status === "stopped" ? "stopped" : "lost");
    } else if (ready) {
      // Back up: clear the reason, so the next outage is reported again. Without this, a second
      // disconnect after a reconnect would be silent.
      setReason(null);
    }
    wasReady.current = ready;
  }, [status]);

  return reason;
}

/**
 * The pure half of the decision, for callers that hold the status themselves.
 *
 * Given the previous and current status, says what the runtime did — or `null` if nothing worth
 * reconciling happened. Exported because "was it ready, and is it not now" is the whole rule, and a
 * rule this small is easier to be sure of as a function than through a hook.
 */
export function runtimeDownReason(previous: EnvironmentStatus, current: EnvironmentStatus): RuntimeDownReason | null {
  if (previous !== "ready" || current === "ready") return null;
  return current === "stopped" ? "stopped" : "lost";
}
