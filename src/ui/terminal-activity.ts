/**
 * "A command has finished in the terminal", inferred from output going quiet (PRD 08 §8).
 *
 * §8 asks to "detect files created or modified by terminal commands" and "refresh Explorer state
 * after relevant filesystem changes". The honest constraint is that nothing tells us a command
 * finished: the pty is a byte stream, and `ls` and `rm -rf src` look identical from here. So this
 * module does not try to read the command — it watches for the stream going **quiet**, which is the
 * only signal available at this layer, and hands that to the caller.
 *
 * Two design choices matter more than the timer:
 *
 * - **It fires once per quiet period, not once per chunk.** A build prints thousands of chunks; the
 *   workspace is relisted when the build stops, not thousands of times during it.
 * - **A single keystroke's echo does not count as activity.** Typing at the prompt produces output,
 *   and reconciling on every character would re-list the tree while the user types. The threshold is
 *   deliberately low but non-zero: a prompt redraw is a few bytes, a command's output is more.
 *
 * The caller must still debounce on its side if reconciliation is expensive — `onIdle` is a hint, not
 * a promise that the filesystem changed.
 */

/** How long output must be quiet before it is treated as a finished command. */
export const OUTPUT_IDLE_MS = 600;

/**
 * How many characters must arrive in one burst before the quiet that follows is interesting.
 *
 * Below this the burst is a keystroke echo or a prompt redraw. A bare `\r\n` after `ls` is 20-odd
 * bytes because the shell reprints its prompt, so the threshold has to be small; 8 is enough to
 * exclude the echo of a typing character and small enough that a real command trips it.
 */
export const MIN_ACTIVITY_CHARS = 8;

export interface OutputIdleOptions {
  /** Called once, after a burst of at least `MIN_ACTIVITY_CHARS` goes quiet. */
  onIdle: () => void;
  idleMs?: number;
  minChars?: number;
  /** Injected for tests; defaults to the global timer. */
  setTimer?: (callback: () => void, ms: number) => number;
  clearTimer?: (handle: number) => void;
}

export interface OutputIdleWatcher {
  /** Record output. Ignored for whitespace-only and for bursts shorter than the threshold. */
  note(text: string): void;
  /** Cancel any pending callback; called when the pty ends or the pane unmounts. */
  stop(): void;
}

export function createOutputIdleWatcher(options: OutputIdleOptions): OutputIdleWatcher {
  const idleMs = options.idleMs ?? OUTPUT_IDLE_MS;
  const minChars = options.minChars ?? MIN_ACTIVITY_CHARS;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms) as unknown as number);
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle));

  /** Printable characters seen since the last quiet period. */
  let pending = 0;
  let timer: number | null = null;
  let stopped = false;

  const cancel = (): void => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };

  return {
    note(text: string): void {
      if (stopped || text === "") return;
      // Count printable characters only: escape sequences and padding are not a command's work, and
      // a screen redraw that is pure escapes must not relist the workspace.
      const printable = text.replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/gu, "").replace(/\s+/gu, "");
      pending += printable.length;
      // A burst below the threshold keeps any existing timer alive: the echo of `l`, `ls`, `ls\r`
      // arrives as several chunks and must not be forgotten between them.
      if (pending < minChars) return;
      cancel();
      timer = setTimer(() => {
        timer = null;
        // Reset before calling, so a callback that writes output cannot re-enter this watcher with a
        // stale count and fire twice.
        pending = 0;
        if (!stopped) options.onIdle();
      }, idleMs);
    },

    stop(): void {
      stopped = true;
      cancel();
    },
  };
}
