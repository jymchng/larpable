/**
 * A terminal session in the process manager (PRD 08 §6.2 `source: "terminal"`).
 *
 * The registry was the agent's alone, so the process manager could not see a build the *user*
 * started. These tests pin the two halves of the fix: that a tracked process behaves like a record
 * (listed, finishable, stoppable through the same `terminate`) and that the label is composed from
 * facts rather than from what the user typed.
 */

import { describe, expect, it, vi } from "vitest";

import { ProcessRegistry } from "../src/agent/tools/processes";
import { terminalProcessLabel, trackTerminalProcess } from "../src/ui/terminal-process";

function registry(): ProcessRegistry {
  return new ProcessRegistry(() => 1_000);
}

describe("terminalProcessLabel", () => {
  it("names the tab, the shell and the directory", () => {
    expect(terminalProcessLabel({ label: "Shell 2", shell: "/bin/bash", cwd: "/workspace" })).toBe(
      "Shell 2 · bash in /workspace",
    );
  });

  it("says `shell` when the program is unknown", () => {
    // A fact stated honestly beats a plausible guess: the adapter may not report the program.
    expect(terminalProcessLabel({ label: "Shell 1", shell: null, cwd: "/workspace/src" })).toBe(
      "Shell 1 · shell in /workspace/src",
    );
  });

  it("cuts a path to its last segment", () => {
    expect(terminalProcessLabel({ label: "S", shell: "/usr/local/bin/zsh", cwd: "/w" })).toBe(
      "S · zsh in /w",
    );
    expect(terminalProcessLabel({ label: "S", shell: "bash", cwd: "/w" })).toBe("S · bash in /w");
  });
});

describe("trackTerminalProcess", () => {
  it("adds a running row with the terminal source and the directory", () => {
    const processes = registry();
    trackTerminalProcess(processes, { label: "Shell 1", shell: "/bin/bash", cwd: "/workspace" }, () => undefined);
    const [row] = processes.list();
    expect(row?.source).toBe("terminal");
    expect(row?.state).toBe("running");
    expect(row?.cwd).toBe("/workspace");
    expect(row?.command).toBe("Shell 1 · bash in /workspace");
  });

  it("records the pty's pid, so the row names a real guest process (PRD 08 §6.2)", () => {
    // The process manager's note used to claim the adapter reported no pid. It did: the kernel's
    // pty surface carries one, and it was dropped at three layers before reaching this record.
    const processes = registry();
    trackTerminalProcess(processes, { label: "Shell 1", shell: "/bin/bash", cwd: "/workspace" }, () => undefined, 4242);
    const [row] = processes.list();
    expect(row?.pid).toBe(4242);
  });

  it("records no pid when the caller has none, rather than inventing one", () => {
    // §6.2 permits the omission, and a fabricated pid is worse than a missing one: it would send a
    // user to a `kill` that hits an unrelated process.
    const processes = registry();
    trackTerminalProcess(processes, { label: "Shell 1", shell: null, cwd: "/workspace" }, () => undefined);
    expect(processes.list()[0]?.pid).toBeNull();
  });

  it("gives an agent command no pid, because the piped surface has none", () => {
    // `spawn(..., { pty: false })` reports no pid; only the pty surface does. This pins which of the
    // two registry paths can carry one, so a later "fill it in" cannot pretend otherwise.
    const processes = registry();
    // The record exists as soon as `start` is called, so the assertion needs no completion — the
    // promise stays pending and the registry is discarded with the test.
    void processes.start(
      "npm run build",
      () => new Promise(() => undefined),
    );
    expect(processes.list()[0]?.pid).toBeNull();
  });

  it("leaves the agent's own records untouched", () => {
    // The registry is still the agent's; tracking must not change what it already does.
    const processes = registry();
    expect(processes.list()).toEqual([]);
    trackTerminalProcess(processes, { label: "Shell 1", shell: null, cwd: "/workspace" }, () => undefined);
    expect(processes.list()).toHaveLength(1);
  });

  it("records an exit code and a duration when the shell ends", () => {
    const processes = registry();
    const tracked = trackTerminalProcess(processes, { label: "S", shell: null, cwd: "/w" }, () => undefined);
    tracked.finish(0);
    const [row] = processes.list();
    expect(row?.state).toBe("exited");
    expect(row?.exitCode).toBe(0);
    expect(row?.durationMs).toBe(0);
  });

  it("finishes with no code when the shell was closed or killed", () => {
    const processes = registry();
    const tracked = trackTerminalProcess(processes, { label: "S", shell: null, cwd: "/w" }, () => undefined);
    tracked.finish(null);
    const [row] = processes.list();
    // `exited` with a null code, not `cancelled`: nothing told this record why, and inventing a
    // reason is the same class of mistake as a fake working directory.
    expect(row?.state).toBe("exited");
    expect(row?.exitCode).toBeNull();
  });

  it("is idempotent, because a pty can end by exiting and by being closed", () => {
    const processes = registry();
    const tracked = trackTerminalProcess(processes, { label: "S", shell: null, cwd: "/w" }, () => undefined);
    tracked.finish(0);
    tracked.finish(1);
    tracked.finish(null);
    expect(processes.list()[0]?.exitCode).toBe(0);
  });

  it("ends the session through the registry's own terminate, so the button is not a copy", () => {
    const processes = registry();
    const stop = vi.fn();
    const tracked = trackTerminalProcess(processes, { label: "S", shell: null, cwd: "/w" }, stop);
    expect(tracked.id).not.toBeNull();
    expect(processes.terminate(tracked.id!)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(processes.list()[0]?.state).toBe("cancelled");
  });

  it("does nothing at all without a registry", () => {
    // The pane is rendered without one in tests and acceptance pages; opening a shell there must
    // be exactly as it was, and calling `finish` must not throw.
    for (const registry of [null, undefined]) {
      const tracked = trackTerminalProcess(registry, { label: "S", shell: null, cwd: "/w" }, () => undefined);
      expect(tracked.id).toBeNull();
      expect(() => tracked.finish(0)).not.toThrow();
    }
  });

  it("keeps several shells as separate rows", () => {
    const processes = registry();
    const first = trackTerminalProcess(processes, { label: "Shell 1", shell: null, cwd: "/a" }, () => undefined);
    trackTerminalProcess(processes, { label: "Shell 2", shell: null, cwd: "/b" }, () => undefined);
    first.finish(null);
    expect(processes.list().map((row) => row.state)).toEqual(["exited", "running"]);
    expect(processes.list().map((row) => row.id)).toEqual(["shell-1", "shell-2"]);
  });
});
