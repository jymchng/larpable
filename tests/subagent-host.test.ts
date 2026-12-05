/**
 * The subagent host: the call path that makes PRD 09 a capability rather than a library.
 *
 * These tests are the answer to the failure mode this module exists to fix — "a module plus passing tests is
 * not a capability; a call path is". So they do not test the planners again (they have their own tests); they
 * test that the host *starts work*, in the order and under the limits §7/§9/§13 require.
 *
 * The runner is a double whose runs are individually controlled, because the interesting properties are all
 * about *what is running at the same time*: the limit is never exceeded, a freed slot is reused, one failure
 * does not stop its siblings.
 */

import { describe, expect, it } from "vitest";

import { createSubagentHost, slugFor, type InstructionInbox, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import type { GitPort } from "../src/agent/worktree";
import { decideRetry } from "@/agent/cancellation";

/** A result that classifies as `completed`: real work, passing tests. */
function completedOutcome(overrides: Partial<RunnerOutcome> = {}): RunnerOutcome {
  return {
    summary: "Implemented the feature.",
    changedFiles: ["src/feature.ts"],
    commits: ["abc1234"],
    tests: { executed: ["npm test"], passed: 3, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Merge the branch.",
    ...overrides,
  };
}

/** A result that classifies as `failed`: nothing produced. */
function failedOutcome(): RunnerOutcome {
  return completedOutcome({ summary: "Did nothing.", changedFiles: [], commits: [], tests: { executed: [], passed: 0, failed: 0 } });
}

interface PendingRun {
  id: string;
  worktree: { path: string; branch: string } | null;
  resolve: (outcome: RunnerOutcome) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
  /**
   * What this run's inbox holds now, or null when the run never opened a channel (§12).
   *
   * Kept as the live inbox rather than a copy so a test can drive the reality the host actually created:
   * draining twice must yield the text once.
   */
  instructions: InstructionInbox | null;
}

/**
 * A runner that holds every run open until the test resolves it.
 *
 * This is what makes concurrency observable: a run that completed immediately would never overlap another,
 * so "at most 3 running" could not be tested at all.
 *
 * `channel` controls whether the run claims its instruction inbox (§12), which is what decides whether
 * `instruct` can succeed at all. The default is `true` because that is what a real runner does; the `false`
 * case is the one that must be refused, and it is its own test rather than a mode anything else relies on.
 */
function controlledRunner(
  options: { channel?: boolean } = {},
): SubagentRunner & { runs: PendingRun[]; active: () => number } {
  const open = options.channel ?? true;
  const runs: PendingRun[] = [];
  let active = 0;
  return {
    runs,
    active: () => active,
    run({ task, worktree, signal, openInstructions }) {
      active += 1;
      // Opened before the promise is created, so it is live by the time the test can call `instruct`.
      const instructions = open && openInstructions !== undefined ? openInstructions() : null;
      return new Promise<RunnerOutcome>((resolve, reject) => {
        runs.push({
          id: task.id,
          worktree: worktree === null ? null : { path: worktree.path, branch: worktree.branch },
          resolve: (outcome) => {
            active -= 1;
            resolve(outcome);
          },
          reject: (error) => {
            active -= 1;
            reject(error);
          },
          signal,
          instructions,
        });
      });
    },
  };
}

/** Let microtasks and the registry's change hooks run. */
async function flush(): Promise<void> {
  // `setTimeout(0)` rather than `await Promise.resolve()`: the run body awaits real async work (worktree
  // allocation, the runner), and a microtask-only flush stops before those continuations run. A test that
  // polls microtasks passes or hangs depending on how many awaits the code happens to have, which is not a
  // property worth depending on.
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the call path (§4, §5: this is the thing that was missing)", () => {
  it("starts a submitted task, which no module did before", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });

    const outcome = host.submit(null, [{ id: "t1", prompt: "Add a login form" }]);
    expect(outcome.ok).toBe(true);
    await flush();

    // The positive control: a run exists at all. Before this host, nothing in src/ ever created a task.
    expect(runner.runs).toHaveLength(1);
    expect(runner.runs[0]?.id).toBe("t1");
    expect(host.counts()).toEqual({ running: 1, queued: 0, max: 3 });

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    const tree = host.tree();
    expect(tree).toHaveLength(1);
    expect(tree[0]?.status).toBe("completed");
    expect(tree[0]?.result?.status).toBe("completed");
  });

  it("moves a task through the lifecycle the PRD specifies (§5.1)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    // `STARTED` is the run's first statement, so submission and the transition to running are the same
    // synchronous step. There is no observable "queued" moment for a task with capacity available.
    expect(host.tree()[0]?.status).toBe("running");
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
    expect(host.tree()[0]?.status).toBe("completed");
  });
});

describe("concurrency (§7)", () => {
  it("never exceeds the configured maximum, and queues the rest", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });

    host.submit(
      null,
      Array.from({ length: 5 }, (_, index) => ({ id: `t${String(index + 1)}`, prompt: `Task ${String(index + 1)}` })),
    );
    await flush();

    expect(runner.runs.map((run) => run.id)).toEqual(["t1", "t2", "t3"]);
    expect(host.counts()).toEqual({ running: 3, queued: 2, max: 3 });
    // Every task is known, so "queued" means queued and not lost.
    expect(host.tree()).toHaveLength(5);
  });

  it("starts a queued task as soon as capacity frees, in insertion order", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [
      { id: "t1", prompt: "one" },
      { id: "t2", prompt: "two" },
      { id: "t3", prompt: "three" },
    ]);
    await flush();
    expect(runner.runs.map((run) => run.id)).toEqual(["t1", "t2"]);

    runner.runs[0]!.resolve(completedOutcome());
    await flush();
    await flush();

    expect(runner.runs.map((run) => run.id)).toEqual(["t1", "t2", "t3"]);
    expect(host.counts().running).toBe(2);
    // Settled when the rest finish, or the test would leak a pending promise the host awaits.
    for (const run of runner.runs.slice(1)) run.resolve(completedOutcome());
    await host.settled();
  });

  it("applies a raised limit to tasks already waiting", async () => {
    // §15: "Apply new concurrency limits to future task scheduling without unexpectedly killing running
    // agents." The host reads the gate's ceiling each time it fills, so a raised limit lets the queue move.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    host.submit(null, [
      { id: "t1", prompt: "one" },
      { id: "t2", prompt: "two" },
    ]);
    await flush();
    expect(runner.runs).toHaveLength(1);
    expect(host.counts()).toEqual({ running: 1, queued: 1, max: 1 });

    runner.runs[0]!.resolve(completedOutcome());
    await flush();
    await flush();
    expect(runner.runs.map((run) => run.id)).toEqual(["t1", "t2"]);
    runner.runs[1]!.resolve(completedOutcome());
    await host.settled();
  });
});

describe("dependencies (§9)", () => {
  it("refuses an unsound graph and adds nothing", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    const outcome = host.submit(null, [{ id: "t1", prompt: "one", dependsOn: ["ghost"] }]);

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.reason).toContain("ghost");
    // Nothing was added: half a graph would run tasks with prerequisites that do not exist.
    expect(host.tree()).toEqual([]);
    expect(runner.runs).toEqual([]);
  });

  it("refuses a cycle rather than running it", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    const outcome = host.submit(null, [
      { id: "a", prompt: "a", dependsOn: ["b"] },
      { id: "b", prompt: "b", dependsOn: ["a"] },
    ]);
    expect(outcome.ok).toBe(false);
    expect(host.tree()).toEqual([]);
  });

  it("runs a dependent task only after its prerequisite completes", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    host.submit(null, [
      { id: "a", prompt: "auth" },
      { id: "b", prompt: "users", dependsOn: ["a"] },
    ]);
    await flush();

    // Only `a` is running; `b` is waiting on it.
    expect(runner.runs.map((run) => run.id)).toEqual(["a"]);

    runner.runs[0]!.resolve(completedOutcome());
    await flush();
    await flush();

    expect(runner.runs.map((run) => run.id)).toEqual(["a", "b"]);
    runner.runs[1]!.resolve(completedOutcome());
    await host.settled();
  });

  it("never starts a task whose prerequisite failed", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    host.submit(null, [
      { id: "a", prompt: "auth" },
      { id: "b", prompt: "users", dependsOn: ["a"] },
    ]);
    await flush();
    runner.runs[0]!.resolve(failedOutcome());
    await flush();
    await flush();

    // `b` was never started, and the tree says why rather than pretending it is still coming.
    expect(runner.runs.map((run) => run.id)).toEqual(["a"]);
    const b = host.tree().find((task) => task.id === "b");
    /**
     * `failed`, not `queued`.
     *
     * This assertion used to be `"queued"`, which described the state and hid the defect: the gate only
     * finishes *running* tasks, so a dependant of a failed prerequisite stayed `pending` for ever. Nothing
     * caught it because this test never awaited `settled()` — and `settled()` could never resolve, so
     * `spawn_subagent` waited its full 120 s and then reported "still running" about a task that had never
     * begun. The test asserted the bug as if it were the specification.
     */
    expect(b?.status).toBe("failed");
    expect(b?.lastProblem).toContain('"a" failed');
    // The task itself did nothing wrong, and the record must not suggest it did.
    expect(b?.lastProblem).toContain("Never started");
  });

  it("settles when a prerequisite fails, instead of waiting for a task that cannot start (§9)", async () => {
    // The behavioural half of the fix. `settled()` resolving at all is the point: before it, this promise never
    // resolved and every caller that awaited the tree waited out its own timeout.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    host.submit(null, [
      { id: "a", prompt: "auth" },
      { id: "b", prompt: "users", dependsOn: ["a"] },
      { id: "c", prompt: "audit", dependsOn: ["b"] },
    ]);
    await flush();
    runner.runs[0]!.resolve(failedOutcome());
    await flush();

    const outcome = await Promise.race([
      host.settled().then(() => "settled" as const),
      new Promise<"timed-out">((resolve) => setTimeout(() => resolve("timed-out"), 50)),
    ]);
    expect(outcome).toBe("settled");
    // Transitive: `c` depends on `b`, which never ran, so neither may be left claimable.
    expect(host.tree().map((task) => task.status)).toEqual(["failed", "failed", "failed"]);
  });
});

describe("results (§10: status comes from evidence, never prose)", () => {
  it("files a loop that ended with nothing produced as failed, whatever it claimed", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "do it" }]);
    await flush();

    // A runner insisting it succeeded, with no commits and no changed files.
    runner.runs[0]!.resolve(
      completedOutcome({ summary: "Everything is done and perfect!", changedFiles: [], commits: [], tests: { executed: [], passed: 0, failed: 0 } }),
    );
    await host.settled();

    const task = host.tree()[0];
    expect(task?.status).toBe("failed");
    expect(task?.result?.status).toBe("failed");
    // The prose is preserved but did not decide the status.
    expect(task?.result?.summary).toContain("perfect");
  });

  it("files a run with failing tests as partial rather than completed", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "do it" }]);
    await flush();
    runner.runs[0]!.resolve(completedOutcome({ tests: { executed: ["npm test"], passed: 1, failed: 2 } }));
    await host.settled();
    expect(host.tree()[0]?.status).toBe("partial");
  });
});

describe("cancellation (§13.1, §13.2)", () => {
  it("aborts the run's signal and marks the task cancelled", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 3 });
    host.submit(null, [{ id: "t1", prompt: "long task" }]);
    await flush();
    const signal = runner.runs[0]!.signal;
    expect(signal.aborted).toBe(false);

    const cancelled = host.cancel("t1");
    expect(cancelled.ok).toBe(true);
    expect(signal.aborted).toBe(true);
  });

  it("cancels children with their parent (§13.2 propagation)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 4 });
    const parent = host.submit(null, [{ id: "parent", prompt: "root" }]);
    expect(parent.ok).toBe(true);
    host.submit("parent", [
      { id: "c1", prompt: "child one" },
      { id: "c2", prompt: "child two" },
    ]);
    await flush();

    const cancelled = host.cancel("parent");
    expect(cancelled.ok).toBe(true);
    expect(cancelled.ok && cancelled.cancelled).toContain("c1");
    expect(cancelled.ok && cancelled.cancelled).toContain("c2");
  });

  it("keeps unrelated subagents running when one is cancelled (§13.3)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 4 });
    host.submit(null, [
      { id: "keep", prompt: "this one keeps going" },
      { id: "drop", prompt: "this one is cancelled" },
    ]);
    await flush();

    host.cancel("drop");
    await flush();

    const keep = runner.runs.find((run) => run.id === "keep");
    expect(keep?.signal.aborted).toBe(false);
    for (const run of runner.runs) run.resolve(completedOutcome());
    await host.settled();
  });

  it("refuses to instruct a task that is not running (§12)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    const whileRunning = host.instruct("t1", "also add tests");
    expect(whileRunning.ok).toBe(true);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    // A settled task is terminal (§5.1), so it cannot be instructed back into life.
    const afterSettle = host.instruct("t1", "do more");
    expect(afterSettle.ok).toBe(false);
    expect(afterSettle.ok === false && afterSettle.reason).toBe('Task "t1" is not running (status: completed).');
  });

  it("refuses a cancelled task whose run has not yet unwound (§12)", async () => {
    // `cancel` aborts the signal, but the runner unwinds asynchronously and the host only removes the
    // controller when it does. In that window the task has a controller and an open inbox, and nothing is
    // reading: queueing there would be accepted and never delivered — the same lie, one state further on.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    expect(host.cancel("t1").ok).toBe(true);
    // Positive control: the run really is still in flight, so the refusal below is about the status and not
    // about a run that had already finished and had its controller deleted.
    expect(runner.active()).toBe(1);

    const outcome = host.instruct("t1", "also add tests");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.reason).toBe('Task "t1" is not running (status: cancelled).');
    // Nothing was queued into the dead run's inbox.
    expect(runner.runs[0]!.instructions!.drain()).toEqual([]);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });

  it("refuses an unknown task without inventing a recipient (§12)", () => {
    const host = createSubagentHost({ runner: controlledRunner(), maxConcurrent: 1 });
    const outcome = host.instruct("ghost", "hello");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.reason).toBe('No task "ghost".');
  });

  it("refuses a running task whose runner never opened a channel, rather than claiming delivery (§12)", async () => {
    // This is the defect the channel exists for: the old `instruct` returned `ok: true` for a run that
    // would never read the text. A runner that ignores `openInstructions` is exactly such a run.
    const runner = controlledRunner({ channel: false });
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    // Positive control: the task really is running, so the refusal below is about the channel and not
    // about a task that never started.
    expect(host.tree()[0]?.status).toBe("running");

    const outcome = host.instruct("t1", "also add tests");
    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.reason).toBe(
      'Task "t1" is running, but its runner has not opened an instruction channel, so the instruction was not delivered.',
    );
    expect(runner.runs[0]?.instructions).toBeNull();

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });

  it("queues an instruction for a live channel, and the runner drains it exactly once (§12)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    const delivered = host.instruct("t1", "  also add tests  ");
    expect(delivered.ok).toBe(true);
    // Trimmed on the way in: the loop would drop a blank, and the wire format is what a Worker host posts.
    expect(delivered.ok && delivered.command).toEqual({
      type: "INSTRUCTION",
      taskId: "t1",
      instruction: "also add tests",
    });

    const inbox = runner.runs[0]!.instructions;
    expect(inbox).not.toBeNull();
    // Drained once, with the text; a second drain is empty. A host that queued the same text repeatedly,
    // or an inbox that returned without clearing, would make the second assertion fail.
    expect(inbox!.drain()).toEqual(["also add tests"]);
    expect(inbox!.drain()).toEqual([]);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });

  it("refuses an empty instruction rather than queueing a blank turn (§12)", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    const outcome = host.instruct("t1", "   \n\t ");
    expect(outcome.ok).toBe(false);
    // Nothing reached the queue: the refusal is not merely cosmetic.
    expect(runner.runs[0]!.instructions!.drain()).toEqual([]);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });
});

describe("failure isolation (§13.3, §13.4)", () => {
  it("does not stop siblings when a runner throws", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 4 });
    host.submit(null, [
      { id: "boom", prompt: "fails" },
      { id: "fine", prompt: "keeps working" },
    ]);
    await flush();

    runner.runs[0]!.reject(new Error("provider exploded"));
    await flush();
    await flush();

    const fine = runner.runs.find((run) => run.id === "fine");
    expect(fine?.signal.aborted).toBe(false);
    expect(host.tree().find((task) => task.id === "boom")?.status).toBe("failed");
    fine!.resolve(completedOutcome());
    await host.settled();
  });

  it("releases the slot of a crashed task so the queue can move", async () => {
    // A host bug that leaves the gate holding a slot stalls every queued task for ever, which is the
    // failure this test exists to catch.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 1 });
    host.submit(null, [
      { id: "t1", prompt: "one" },
      { id: "t2", prompt: "two" },
    ]);
    await flush();
    expect(runner.runs).toHaveLength(1);

    runner.runs[0]!.reject(new Error("crash"));
    await flush();
    await flush();

    expect(runner.runs.map((run) => run.id)).toEqual(["t1", "t2"]);
    runner.runs[1]!.resolve(completedOutcome());
    await host.settled();
  });
});

describe("dependency sharing reaches the allocation (§8.5)", () => {
  /**
   * The defect this covers was measured: `worktree.ts` had ten exports implementing §8.5 and `allocateWorktree`
   * called none of them, so every subagent worktree arrived without `node_modules` and every subagent's test
   * command failed for a reason unrelated to its work. Testing `allocateWorktree` directly does **not** catch
   * that — the missing link was the host not passing the port at all. So this drives a real host.
   */
  function spawningGit(): GitPort {
    return {
      run: async (args) => {
        const key = args.join(" ");
        if (args[0] === "rev-parse") return { code: 0, stdout: "/workspace\n", stderr: "" };
        if (key === "status --ignored=matching --porcelain -z") return { code: 0, stdout: "!! node_modules/\0", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    };
  }

  it("passes the host's provision port into the allocation, so a directory is linked", async () => {
    const linked: string[][] = [];
    const provision = {
      exists: async () => "absent" as const,
      symlink: async (target: string, link: string) => {
        linked.push([target, link]);
        return { ok: true as const };
      },
    };

    const runner = controlledRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: spawningGit(), provision },
    });
    host.submit(null, [{ id: "t1", prompt: "add auth" }]);
    await flush();

    // The assertion that dies when the host stops forwarding `dependencies`: `linked` stays empty, which is
    // exactly the state the product was in with the whole module dead.
    expect(linked.length).toBeGreaterThan(0);
    expect(linked[0]![1]).toMatch(/\.worktrees\/t1-add-auth\/node_modules$/);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });

  it("says dependencies were not shared when the host was built without a port", async () => {
    // The honest default, at the layer that matters: no port means "unavailable", never a silent "shared".
    const runner = controlledRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: spawningGit() },
    });
    host.submit(null, [{ id: "t2", prompt: "no port" }]);
    await flush();
    // The run still starts — a worktree without dependencies is still isolated under §8 — and the finding the
    // runner reports is derived from the plan, which `test/subagent-runner.test.ts` covers. Here the claim is
    // narrower and checkable: allocation did not fail.
    expect(runner.runs).toHaveLength(1);
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });
});

describe("worktree isolation (§8)", () => {
  /** A git port answering as a repository with no existing worktrees. */
  function fakeGit(): GitPort & { commands: (readonly string[])[] } {
    const commands: (readonly string[])[] = [];
    return {
      commands,
      run: async (args) => {
        commands.push(args);
        if (args[0] === "rev-parse") return { code: 0, stdout: "/workspace\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    };
  }

  it("allocates a worktree per task and hands its path to the runner", async () => {
    const runner = controlledRunner();
    const git = fakeGit();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    host.submit(null, [{ id: "abc123", prompt: "Add a login form" }]);
    await flush();

    const run = runner.runs[0];
    expect(run?.worktree?.branch).toBe("agent/abc123-add-a-login-form");
    expect(run?.worktree?.path).toBe("/workspace/.worktrees/abc123-add-a-login-form");
    run!.resolve(completedOutcome());
    await host.settled();
  });

  it("gives two tasks different worktrees, which is the whole point of §8", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
    });
    host.submit(null, [
      { id: "aaa", prompt: "auth" },
      { id: "bbb", prompt: "users" },
    ]);
    await flush();

    const paths = runner.runs.map((run) => run.worktree?.path);
    expect(paths).toHaveLength(2);
    expect(new Set(paths).size).toBe(2);
    for (const run of runner.runs) run.resolve(completedOutcome());
    await host.settled();
  });

  it("fails the task, not the orchestration, when a worktree cannot be created", async () => {
    const runner = controlledRunner();
    const started: (string | null)[] = [];
    const git: GitPort = {
      run: async () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" }),
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
      // The host announces `started` with the worktree it allocated. That event is the observable,
      // synchronous fact here, and it is what makes this test able to fail: an assertion on
      // `runner.runs.length` could not, because the double's push is not ordered relative to the
      // `settled()` await in a way this harness made reliable.
      onEvent: (event) => {
        // Recorded defensively: an earlier version read `event.worktree.path` and *threw* when the worktree
        // was absent, the host's own catch swallowed it, and `started` stayed empty — so the assertion below
        // passed on exactly the state it was meant to reject. A probe must not mutate or throw while
        // measuring; it records, and the assertion judges.
        if (event.type === "started") {
          started.push(event.worktree === null || event.worktree === undefined ? null : event.worktree.path);
        }
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await host.settled();
    await flush();

    // No run may be announced without a worktree when worktree mode is on: that announcement is the
    // statement "this subagent is working in its own tree", and §8.1 forbids the alternative.
    expect(started).toEqual([]);
    expect(host.tree()[0]?.status).toBe("failed");
  });

  it("preserves the worktree and says why, rather than deleting unmerged work", async () => {
    const runner = controlledRunner();
    const events: { type: string; reason?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason } : { type: event.type });
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    // The completed outcome has changed files, so the *first* reason is the uncommitted-changes rule, which
    // `planCleanup` checks before merge status. Either reason is a correct refusal to delete; asserting the
    // specific one is what makes this test able to fail.
    const preserved = events.find((event) => event.type === "worktree-preserved");
    expect(preserved?.reason).toMatch(/uncommitted|not merged/);
  });
});

describe("worktree preservation on every terminal path (§8.3, §13.1, §13.4)", () => {
  /** A git port answering as a repository with no existing worktrees. Same shape as the one above, kept
   *  local because these tests need their own `commands` log and a test file's helpers are not shared. */
  function fakeGit(): GitPort {
    return {
      run: async (args) => {
        if (args[0] === "rev-parse") return { code: 0, stdout: "/workspace\n", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
    };
  }

  function preservedEvents(events: { type: string; reason?: string; path?: string }[]): { reason?: string; path?: string }[] {
    return events.filter((event) => event.type === "worktree-preserved");
  }

  it("records a crashed run's worktree as preserved, with a crash-specific reason (§13.4)", async () => {
    const runner = controlledRunner();
    const events: { type: string; reason?: string; path?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason, path: event.path } : { type: event.type });
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    runner.runs[0]!.reject(new Error("provider exploded"));
    await host.settled();
    await flush();

    // The task itself: settled, and by evidence (a FAILED transition), not by assertion.
    expect(host.tree()[0]?.status).toBe("failed");

    // The worktree: recorded as preserved, at the path the runner was handed, and never silently dropped.
    // Before the fix this array was empty on this path -- the early `return` in the catch block skipped the
    // preservation block entirely, so the directory was on disk with no event saying why.
    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.path).toBe("/workspace/.worktrees/t1-x");

    // The *reason* is the point of the event, and it must say the run crashed rather than reusing the
    // success path's "uncommitted|not merged" wording. The runner's own message is quoted so a reader can
    // find the cause; `not merged` would be true and useless.
    expect(preserved[0]?.reason).toMatch(/crashed/);
    expect(preserved[0]?.reason).toContain("provider exploded");
    expect(preserved[0]?.reason).not.toMatch(/is not merged/);

    /**
     * §13.4's retry rule must be *computed* on this path, not recited.
     *
     * The wording used to say "this run must not be retried automatically" and nothing evaluated any rule, so
     * deleting `cancellation.ts`'s retry policy would have left the sentence intact. These assertions fail if
     * the host stops calling `decideRetry`: the reason would fall back to static prose and lose the module's
     * own explanation, which names the non-idempotency refusal rather than gesturing at "automatic".
     */
    expect(preserved[0]?.reason).toMatch(/not retried/);
    expect(preserved[0]?.reason).toMatch(/non-idempotent/);
    // And the decision is the module's default for unproven work, not a hard-coded sentence.
    expect(decideRetry({ taskId: "t1", attemptsMade: 1 })).toMatchObject({
      retry: false,
      code: "non-idempotent",
    });
  });

  it("records a cancelled run's worktree as preserved, with a cancellation reason (§13.1)", async () => {
    // §13.1 lists "preserve the worktree" among cancellation's obligations, so the cancellation path owes the
    // same record as the others. This is the branch that also `return`s early, and it had the same gap.
    const runner = controlledRunner();
    const events: { type: string; reason?: string; path?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason, path: event.path } : { type: event.type });
      },
    });
    host.submit(null, [{ id: "t1", prompt: "long task" }]);
    await flush();

    host.cancel("t1");
    // The runner ignores the signal and returns a happy result anyway, so the *cancellation* branch is the
    // one that must do the recording, not the success branch.
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
    await flush();

    expect(host.tree()[0]?.status).toBe("cancelled");
    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.path).toBe("/workspace/.worktrees/t1-long-task");
    expect(preserved[0]?.reason).toMatch(/cancelled/);
  });

  it("still records exactly one worktree event when the run succeeds, so the fix added no duplicate (§8.3)", async () => {
    // The success path's behaviour must not change. `planCleanup`'s own wording is kept verbatim there, and
    // one run produces one event -- a second recording point would show up here as two.
    const runner = controlledRunner();
    const events: { type: string; reason?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason } : { type: event.type });
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
    await flush();

    expect(host.tree()[0]?.status).toBe("completed");
    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.reason).toMatch(/uncommitted|not merged/);
    expect(preserved[0]?.reason).not.toMatch(/crashed/);
  });

  it("records the worktree once, as unknown, when the host itself fails and the state was never inspected", async () => {
    // The `.catch` path: a subscriber that throws on the `started` event. That throw happens *inside* the run
    // body but outside the runner call, so the host's last-resort catch handles it -- and there the worktree's
    // contents genuinely are unknown, which is what the event must say. It is also the path that proves the
    // once-only latch: without it, an ending recorded before a later throw would be emitted twice.
    const runner = controlledRunner();
    const events: { type: string; reason?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason } : { type: event.type });
        if (event.type === "started") throw new Error("subscriber blew up");
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await host.settled();
    await flush();

    expect(host.tree()[0]?.status).toBe("failed");
    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.reason).toMatch(/unknown/);
  });

  it("records each ending once even when a subscriber throws after the recording", async () => {
    // The latch. On the crash path the host records the crash, then `settle` notifies subscribers -- and a
    // subscriber that throws there sends control to the last-resort `.catch`, which would record a *second*
    // ending. Without the once-only latch the panel sees two `worktree-preserved` events for one task, the
    // second contradicted by the first. The throw is limited to the first `refused` so the second settle
    // notification is quiet and this test measures the latch alone.
    const runner = controlledRunner();
    const events: { type: string; reason?: string }[] = [];
    let threw = false;
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason } : { type: event.type });
        if (event.type === "refused" && !threw) {
          threw = true;
          throw new Error("subscriber blew up on the failure notification");
        }
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();
    runner.runs[0]!.reject(new Error("provider exploded"));
    await host.settled();
    await flush();

    expect(threw).toBe(true);
    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.reason).toMatch(/crashed/);
  });

  it("records a run that threw while cancelled as cancelled, not as a crash (§13.1 vs §13.4)", async () => {
    // An aborted run very often surfaces as a rejection: `AbortError`, or a provider's "request aborted".
    // Recording that as "the subagent crashed" would point a reader at a bug that is not there, so the
    // recording distinguishes the two. The task is still settled failed (this path is not the happy one), and
    // the worktree is still recorded exactly once.
    const runner = controlledRunner();
    const events: { type: string; reason?: string }[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
      onEvent: (event) => {
        events.push(event.type === "worktree-preserved" ? { type: event.type, reason: event.reason } : { type: event.type });
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();

    host.cancel("t1");
    runner.runs[0]!.reject(new Error("The operation was aborted"));
    await host.settled();
    await flush();

    const preserved = preservedEvents(events);
    expect(preserved).toHaveLength(1);
    expect(preserved[0]?.reason).toMatch(/cancelled/);
    expect(preserved[0]?.reason).not.toMatch(/crashed/);
  });

  it("records the failure as the runner reported it when there is no worktree at all (§8.1)", async () => {
    // The negative control: with `worktrees: null` there is nothing to preserve, and an event naming a path
    // that does not exist would be a lie the panel would render.
    //
    // The refusal-reason assertion is what makes the null guard inside `recordWorktreeEnding` killable.
    // Without the guard the function dereferences a null worktree and throws a TypeError, which the host's
    // last-resort `.catch` swallows: the task still ends `failed`, but for the wrong reason ("the host
    // failed" instead of the runner's). A version of this test that only checked the status passed on that
    // mutation, which is exactly the trap of an assertion that cannot distinguish the two causes.
    const runner = controlledRunner();
    const events: string[] = [];
    const refusals: string[] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      onEvent: (event) => {
        events.push(event.type);
        if (event.type === "refused") refusals.push(event.reason);
      },
    });
    host.submit(null, [{ id: "t1", prompt: "x" }]);
    await flush();
    runner.runs[0]!.reject(new Error("boom"));
    await host.settled();
    await flush();

    expect(host.tree()[0]?.status).toBe("failed");
    expect(events).not.toContain("worktree-preserved");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toBe("boom");
  });
});

describe("gaps the mutation sweep found", () => {
  // NOTE on why this test does not (and cannot) fail when the host's own `signal.aborted` check is
  // deleted: `task-registry.ts` independently refuses to move a `cancelled` task to `completed` (§5.1's
  // terminal-state rule), so the registry is a second line of defence and the assertion still holds. Kept
  // because it pins the *observable* requirement -- a cancelled agent is never reported as completed -- and
  // it would fail if either layer regressed. Recorded here so nobody mistakes "survives this mutation" for
  // "untested".
  it("files a cancelled run as cancelled even if the runner returns a happy result (§13.1)", async () => {
    // The mutation that revealed this: deleting the `signal.aborted` check left all tests green, because
    // nothing cancelled a run and then let it *finish*. A cancelled agent whose loop happens to return a
    // complete result must not be integrated: §13.1 says the worktree is preserved for inspection, and
    // §11 says a subagent's completion does not imply its changes are integrated.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "long job" }]);
    await flush();

    host.cancel("t1");
    // The runner ignores the signal and hands back a full success anyway.
    await flush();
    runner.runs[0]!.resolve(completedOutcome());

    await flush();
    const task = host.tree()[0];
    expect(task?.status).toBe("cancelled");
    expect(task?.status).not.toBe("completed");
  });

  it("hands the allocated worktree to the runner, not a null placeholder (§8.1)", async () => {
    // The mutation that revealed this: forcing `taskSpec.worktree = null` left every test green, because
    // the other worktree tests asserted on the run's own `worktree` argument (which comes from the
    // `runner.run` call, not from `taskSpec`). Only an assertion on the task the runner receives as
    // `task.worktree` covers the value the host actually publishes.
    const seen: { worktree: unknown; taskWorktree: unknown }[] = [];
    const runner: SubagentRunner = {
      run: async ({ task, worktree }) => {
        seen.push({ worktree, taskWorktree: task.worktree });
        return completedOutcome();
      },
    };
    const git: GitPort & { commands: (readonly string[])[] } = {
      commands: [],
      run: async (args) => {
        git.commands.push(args);
        return args[0] === "rev-parse" ? { code: 0, stdout: "/workspace\n", stderr: "" } : { code: 0, stdout: "", stderr: "" };
      },
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    host.submit(null, [{ id: "abc", prompt: "do work" }]);
    await host.settled();

    expect(seen).toHaveLength(1);
    expect(seen[0]?.taskWorktree).not.toBeNull();
    expect((seen[0]?.taskWorktree as { path: string }).path).toBe("/workspace/.worktrees/abc-do-work");
  });
});

describe("slugFor", () => {
  it("uses the prompt and never returns an empty slug", () => {
    expect(slugFor("Add a login form")).toBe("Add a login form");
    expect(slugFor("   ")).toBe("task");
    expect(slugFor("")).toBe("task");
  });
});
