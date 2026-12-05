/**
 * Reconnecting a disconnected runtime (PRD 08 §10).
 *
 * §10 asks two things that pull in opposite directions: "reconcile displayed process state with the
 * actual backend" on reconnection, and "do not promise process persistence across runtime restarts
 * unless Unkernel guarantees it". The adapter exposes no way to ask which processes survived — a
 * process is scoped to a runtime that is gone — so reconciliation here can only be honest about
 * what it does *not* know. These tests pin that: never "running", never a fabricated exit code, and
 * observed history left alone.
 */

import { describe, expect, it, vi } from "vitest";

import { ProcessRegistry } from "../src/agent/tools/processes";

/** A runner that never settles, so its record stays `running`. */
const neverEnding = () => new Promise<never>(() => undefined);

/** A registry holding one running agent process. */
function withRunning(): { registry: ProcessRegistry; id: string } {
  const registry = new ProcessRegistry();
  const { info } = registry.start("bun run build", neverEnding as never);
  return { registry, id: info.id };
}

describe("cancellation reaches the command, not just the record", () => {
  /**
   * PRD 09 §13.1 requires cancelling a subagent to "terminate associated processes where appropriate".
   *
   * The subagent's `ToolContext` carries the run's signal and `execute_command` hands it to
   * `ProcessRegistry.start`, so this is the join that makes that clause true. The wiring is one
   * `addEventListener`, and the failure if it is missing is silent — the record says "cancelled" and the command
   * in the guest keeps running — which is why it gets a test rather than a comment.
   */
  it("aborts the command it was given an abort signal for, and says cancelled", async () => {
    const registry = new ProcessRegistry();
    const controller = new AbortController();
    let sawAbort = false;
    const { info, done } = registry.start(
      "sleep 100",
      (_command, options) =>
        new Promise((resolve) => {
          // A command that only stops when its signal says so: the guest behaves this way, and a runner that
          // ignored the signal would hang here rather than pass.
          options.signal?.addEventListener("abort", () => {
            sawAbort = true;
            resolve({
              command: "sleep 100",
              argv: ["sh", "-c", "sleep 100"],
              stdout: "",
              stderr: "",
              exitCode: null,
              signal: 15,
              durationMs: 1,
              truncated: false,
            });
          });
        }),
      { signal: controller.signal },
    );

    expect(info.state).toBe("running");
    controller.abort();
    const settled = await done;

    expect(sawAbort).toBe(true);
    expect(settled.state).toBe("cancelled");
    // Not "failed": a run that was stopped tells the reader to stop, and a failure tells it to investigate.
    expect(settled.state).not.toBe("failed");
  });

  it("marks a command cancelled when only the registry-side controller fired", async () => {
    // The other direction: `terminate_process` aborts the registry's own controller without any external
    // signal, and the state must read the same way. Otherwise two cancellation routes disagree about one fact.
    const registry = new ProcessRegistry();
    const { info, done } = registry.start(
      "sleep 100",
      (_command, options) =>
        new Promise((resolve) => {
          options.signal?.addEventListener("abort", () =>
            resolve({
              command: "sleep 100",
              argv: ["sh", "-c", "sleep 100"],
              stdout: "",
              stderr: "",
              exitCode: null,
              signal: 15,
              durationMs: 1,
              truncated: false,
            }),
          );
        }),
    );
    expect(registry.terminate(info.id)).toBe(true);
    expect((await done).state).toBe("cancelled");
  });
});

describe("reconcileDisconnected", () => {
  it("stops claiming a running process is running", () => {
    // The failure this prevents: a row that says "Running" and offers Stop for a shell in a runtime
    // that no longer exists.
    const { registry, id } = withRunning();
    expect(registry.get(id)?.state).toBe("running");

    const changed = registry.reconcileDisconnected();
    expect(changed).toBe(1);
    expect(registry.get(id)?.state).toBe("disconnected");
  });

  it("does not invent an exit code", () => {
    // "Exited 1" would be a fact nobody observed. The process may well have succeeded.
    const { registry, id } = withRunning();
    registry.reconcileDisconnected();
    expect(registry.get(id)?.exitCode).toBeNull();
  });

  it("says why, and distinguishes a stop from a lost connection", () => {
    const stopped = withRunning();
    stopped.registry.reconcileDisconnected("stopped");
    expect(stopped.registry.get(stopped.id)?.error).toContain("runtime stopped");

    const lost = withRunning();
    lost.registry.reconcileDisconnected("lost");
    expect(lost.registry.get(lost.id)?.error).toContain("connection to the runtime was lost");
  });

  it("leaves processes that already settled exactly as they were", () => {
    // Re-writing history that was actually observed would be a second, quieter lie.
    const registry = new ProcessRegistry();
    const { info } = registry.start("echo hi", () =>
      Promise.resolve({
        command: "echo hi",
        argv: ["sh", "-c", "echo hi"],
        stdout: "hi",
        stderr: "",
        exitCode: 0,
        signal: null,
        durationMs: 1,
        truncated: false,
      }),
    );
    // Let the microtask settle so the record is `exited`.
    return Promise.resolve().then(async () => {
      await info;
      await new Promise((resolve) => setTimeout(resolve, 0));
      const settled = registry.list()[0];
      expect(settled?.state).toBe("exited");
      const before = { ...settled };

      const changed = registry.reconcileDisconnected();
      expect(changed).toBe(0);
      expect(registry.list()[0]).toMatchObject({
        state: before.state,
        exitCode: before.exitCode,
        error: before.error,
      });
    });
  });

  it("touches tracked terminal sessions too, since they die with the runtime", () => {
    const registry = new ProcessRegistry();
    const stop = vi.fn();
    const handle = registry.track({
      command: "/bin/bash",
      cwd: "/workspace",
      source: "terminal",
      stop,
    });
    expect(registry.get(handle.id)?.state).toBe("running");

    expect(registry.reconcileDisconnected()).toBe(1);
    expect(registry.get(handle.id)?.state).toBe("disconnected");
    // The stop callback belonged to a runtime that is gone; it is dropped, not fired.
    expect(stop).not.toHaveBeenCalled();
  });

  it("is idempotent, so a second transition changes nothing", () => {
    const { registry } = withRunning();
    expect(registry.reconcileDisconnected()).toBe(1);
    expect(registry.reconcileDisconnected()).toBe(0);
  });

  it("does nothing when there is nothing running", () => {
    expect(new ProcessRegistry().reconcileDisconnected()).toBe(0);
  });

  it("does not make a disconnected process stoppable", () => {
    // `terminate` must not report success for something nobody can end.
    const { registry, id } = withRunning();
    registry.reconcileDisconnected();
    expect(registry.terminate(id)).toBe(false);
  });

  it("keeps the record, so the output tail is still readable", () => {
    // Losing the row entirely would hide what the process printed before the runtime went away.
    const { registry, id } = withRunning();
    registry.reconcileDisconnected();
    expect(registry.get(id)?.command).toBe("bun run build");
    expect(registry.list()).toHaveLength(1);
  });
});
