/**
 * A timeout that counts only the time the page was *awake*.
 *
 * A plain `setTimeout(fn, 120_000)` is a wall-clock deadline. When a phone backgrounds the tab
 * the browser may freeze the page (no JavaScript runs at all, workers included) for minutes; on
 * return every overdue timer fires at once. For a budget ("the model has 120 s to answer", "this
 * command has 300 s") that is wrong: the work under it was frozen too, so it never had the time
 * the timer charged it. The result was a turn that ended with "did not answer within 120000 ms"
 * — or a build killed as timed out — the moment the user came back.
 *
 * This timer ticks in steps of at most `stepMs` and credits each step with the elapsed time,
 * except that a gap longer than `maxGapMs` is treated as a suspension and credited nothing. The
 * default gap (75 s) is above Chrome's intensive wake-up throttling (chained timers in a tab
 * hidden for 5+ minutes wake at most once a minute), so a merely *hidden* page — where the
 * network and the guest keep running — is still charged in full; only a frozen one is not.
 */

export interface AwakeTimeoutOptions {
  /** Clock. Default `Date.now` (so fake timers in tests drive it). */
  now?: () => number;
  /** Longest single wait. Default 1 000 ms. */
  stepMs?: number;
  /** A gap longer than this between ticks is a suspension, not elapsed time. Default 75 000 ms. */
  maxGapMs?: number;
}

export const AWAKE_STEP_MS = 1_000;
export const AWAKE_MAX_GAP_MS = 75_000;

/** Call `fn` after `ms` of awake time. Returns a cancel function. */
export function awakeTimeout(fn: () => void, ms: number, options: AwakeTimeoutOptions = {}): () => void {
  const now = options.now ?? ((): number => Date.now());
  const step = Math.max(1, options.stepMs ?? AWAKE_STEP_MS);
  const maxGap = Math.max(step, options.maxGapMs ?? AWAKE_MAX_GAP_MS);
  let left = ms;
  let last = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;

  const tick = (): void => {
    if (cancelled) return;
    const current = now();
    const gap = Math.max(0, current - last);
    last = current;
    if (gap <= maxGap) left -= gap;
    if (left <= 0) {
      cancelled = true;
      fn();
      return;
    }
    schedule();
  };

  const schedule = (): void => {
    timer = setTimeout(tick, Math.min(step, left));
    (timer as { unref?: () => void }).unref?.();
  };

  if (ms <= 0) {
    // Same as setTimeout(fn, 0): asynchronous, never synchronous.
    timer = setTimeout(() => {
      if (!cancelled) {
        cancelled = true;
        fn();
      }
    }, 0);
  } else {
    schedule();
  }

  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
