/**
 * Detecting that a terminal command has finished (PRD 08 §8).
 *
 * Fake timers, because the point of the module is *when* it fires. The interesting cases are the
 * ones a naive implementation gets wrong: a build printing thousands of chunks must reconcile once,
 * and typing at the prompt must not reconcile at all.
 */

import { describe, expect, it, vi } from "vitest";

import {
  MIN_ACTIVITY_CHARS,
  OUTPUT_IDLE_MS,
  createOutputIdleWatcher,
} from "../src/ui/terminal-activity";

/** A watcher driven by a manual clock, so no test waits on a real timer. */
function watcher(minChars?: number) {
  const onIdle = vi.fn();
  let now = 0;
  let nextHandle = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const instance = createOutputIdleWatcher({
    onIdle,
    ...(minChars === undefined ? {} : { minChars }),
    setTimer: (callback, ms) => {
      const handle = nextHandle++;
      timers.set(handle, { at: now + ms, callback });
      return handle;
    },
    clearTimer: (handle) => {
      timers.delete(handle);
    },
  });
  /** Advance the clock, running anything due. */
  const advance = (ms: number): void => {
    now += ms;
    for (const [handle, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(handle);
        timer.callback();
      }
    }
  };
  return { watcher: instance, onIdle, advance, pending: () => timers.size };
}

describe("createOutputIdleWatcher", () => {
  it("fires once after a command's output goes quiet", () => {
    const { watcher: idle, onIdle, advance } = watcher();
    idle.note("src/App.tsx\nsrc/main.ts\n");
    expect(onIdle).not.toHaveBeenCalled();
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("fires once for a build that prints many chunks, not once per chunk", () => {
    // The failure this prevents: relisting the whole workspace thousands of times during one build.
    const { watcher: idle, onIdle, advance } = watcher();
    for (let index = 0; index < 500; index += 1) {
      idle.note(`chunk ${String(index)} of output\n`);
      advance(10);
    }
    expect(onIdle).not.toHaveBeenCalled();
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("does not fire for the echo of typing at the prompt", () => {
    // Reconciling on every keystroke would re-list the tree while the user types a command.
    const { watcher: idle, onIdle, advance } = watcher();
    idle.note("l");
    advance(OUTPUT_IDLE_MS);
    idle.note("s");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it("does not fire for a screen redraw that is only escape sequences", () => {
    const { watcher: idle, onIdle, advance } = watcher();
    idle.note("\u001B[2K\u001B[1G\u001B[0m");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it("accumulates a burst split across reads, so a short command still counts", () => {
    // `ls` arrives as several chunks; each alone may be under the threshold.
    const { watcher: idle, onIdle, advance } = watcher(8);
    idle.note("src");
    idle.note("/app");
    idle.note(".ts\n");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("restarts the quiet window when more output arrives", () => {
    const { watcher: idle, onIdle, advance, pending } = watcher();
    idle.note("first command output\n");
    advance(OUTPUT_IDLE_MS / 2);
    idle.note("a second command starts\n");
    expect(pending()).toBe(1);
    advance(OUTPUT_IDLE_MS / 2 + 1);
    // The first timer was replaced, so nothing fires at its original deadline.
    expect(onIdle).not.toHaveBeenCalled();
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("can fire again after the previous quiet period, for the next command", () => {
    const { watcher: idle, onIdle, advance } = watcher();
    idle.note("first output here\n");
    advance(OUTPUT_IDLE_MS);
    idle.note("second output here\n");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(2);
  });

  it("stops firing after stop(), and cancels a pending callback", () => {
    // The pane unmounts or the pty ends; a timer that fires afterwards would reconcile on behalf of
    // a dead session.
    const { watcher: idle, onIdle, advance, pending } = watcher();
    idle.note("output from a dying shell\n");
    expect(pending()).toBe(1);
    idle.stop();
    expect(pending()).toBe(0);
    advance(OUTPUT_IDLE_MS * 2);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it("ignores output after stop(), so a late chunk cannot re-arm the timer", () => {
    const { watcher: idle, onIdle, advance } = watcher();
    idle.stop();
    idle.note("output after stop\n");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).not.toHaveBeenCalled();
  });

  it("ignores an empty chunk without disturbing the pending count", () => {
    const { watcher: idle, onIdle, advance } = watcher(8);
    idle.note("src/app");
    idle.note("");
    idle.note(".ts\n");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("resets its count after firing, so the next command needs real output again", () => {
    const { watcher: idle, onIdle, advance } = watcher();
    idle.note("a whole command's output\n");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
    // A lone keystroke afterwards must not be enough.
    idle.note("x");
    advance(OUTPUT_IDLE_MS);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it("exposes thresholds that describe keystrokes as too small", () => {
    expect(MIN_ACTIVITY_CHARS).toBeGreaterThan(1);
    expect(MIN_ACTIVITY_CHARS).toBeLessThan(30);
    expect(OUTPUT_IDLE_MS).toBeGreaterThanOrEqual(200);
  });
});
