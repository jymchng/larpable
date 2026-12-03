/**
 * Whether the page is in front of the user, and whether it has *left* since some moment.
 *
 * The agent loop uses this for one decision only: a provider request that failed (or ran out of
 * time) while the page was hidden, frozen or backgrounded is not the provider's fault — a mobile
 * OS routinely kills the sockets of a backgrounded browser — so instead of ending the turn with
 * an error, the loop waits until the page is visible again and re-requests the model with the
 * transcript so far (see `resumeOnVisible` in `loop.ts`).
 *
 * Nothing here pauses or aborts work on `visibilitychange`: a hidden page keeps running.
 */

export interface PageLifecycle {
  /** True while the document is visible (always true where there is no document). */
  visible(): boolean;
  /**
   * A counter that moves whenever the page is hidden, frozen, resumed or restored from the
   * back/forward cache. Compare two readings to ask "did the page leave in between?".
   */
  epoch(): number;
  /** Resolves when the page is visible (at once if it already is). Rejects if `signal` aborts. */
  whenVisible(signal?: AbortSignal): Promise<void>;
}

/** The subset of `Document` this needs, so tests can pass a fake. */
export interface LifecycleDocument {
  readonly visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

const LEAVE_EVENTS = ["freeze", "resume", "pagehide", "pageshow"] as const;

/** A lifecycle over `doc`. Listeners live as long as the document; there is one per page. */
export function createPageLifecycle(doc: LifecycleDocument): PageLifecycle {
  let epoch = 0;
  const waiters = new Set<() => void>();
  const visible = (): boolean => doc.visibilityState !== "hidden";

  const onVisibility = (): void => {
    if (!visible()) {
      epoch += 1;
      return;
    }
    for (const wake of [...waiters]) wake();
  };
  const onLeave = (): void => {
    epoch += 1;
  };
  doc.addEventListener("visibilitychange", onVisibility);
  for (const type of LEAVE_EVENTS) doc.addEventListener(type, onLeave);

  return {
    visible,
    epoch: () => epoch,
    whenVisible(signal) {
      if (signal?.aborted === true) return Promise.reject(abortReason(signal));
      if (visible()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const done = (): void => {
          waiters.delete(wake);
          signal?.removeEventListener("abort", onAbort);
        };
        const wake = (): void => {
          done();
          resolve();
        };
        const onAbort = (): void => {
          done();
          reject(abortReason(signal));
        };
        waiters.add(wake);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
}

function abortReason(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException("Aborted", "AbortError");
}

let shared: PageLifecycle | null | undefined;

/** The page's lifecycle, or null outside a browser. One instance per page. */
export function browserPageLifecycle(): PageLifecycle | null {
  if (shared !== undefined) return shared;
  shared = typeof document === "undefined" ? null : createPageLifecycle(document);
  return shared;
}
