/**
 * The subagent host's two observation surfaces: `subscribe()` and `worktrees()`.
 *
 * Both were added for the Agents panel, and both are the kind of plumbing that "looks" tested because a
 * sibling assertion (the hook test, `use-agent-chat-subagents.test.tsx`) touches them through a component.
 * They are not: a panel fed by a listener that never fires renders the tree from mount for ever, and a
 * worktrees map that is always empty makes every row in that panel name no branch. So these tests drive the
 * host directly and assert the two facts the panel depends on:
 *
 *   - a listener registered with `subscribe` is called for every tree change, *in addition to* whatever
 *     `onChange` the host was constructed with, and stops being called when unsubscribed;
 *   - `worktrees()` maps a task id to the branch and directory allocated for it -- while it runs, and
 *     still after it settles, because §8.3 leaves the worktree on disk.
 *
 * The harness deliberately mirrors `tests/subagent-host.test.ts` rather than importing from it (a test file
 * that imports another test file runs its describes twice): the same controlled runner, the same fake git
 * port, the same `flush`. Where the two differ it is noted.
 */

import { describe, expect, it } from "vitest";

import { createSubagentHost, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import type { GitPort } from "../src/agent/worktree";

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

interface PendingRun {
  id: string;
  worktree: { path: string; branch: string } | null;
  resolve: (outcome: RunnerOutcome) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
}

/**
 * A runner that holds every run open until the test resolves it.
 *
 * Same double as `tests/subagent-host.test.ts`. It matters here for a different reason than concurrency:
 * a run that finished inside `submit` would publish every tree change before a test could subscribe
 * mid-flight, so "the listener fires for a change that happens after it registered" could not be tested.
 */
function controlledRunner(): SubagentRunner & { runs: PendingRun[] } {
  const runs: PendingRun[] = [];
  return {
    runs,
    run({ task, worktree, signal }) {
      return new Promise<RunnerOutcome>((resolve, reject) => {
        runs.push({
          id: task.id,
          worktree: worktree === null ? null : { path: worktree.path, branch: worktree.branch },
          resolve,
          reject,
          signal,
        });
      });
    },
  };
}

/** Let microtasks and the registry's change hooks run. See the note in `subagent-host.test.ts`. */
async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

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

describe("subscribe() (§14: a panel must be told, not poll)", () => {
  it("delivers the tree to a listener that registered after construction", async () => {
    // The baseline the whole panel rests on: `onChange` is taken at construction, so a consumer created
    // later -- the inspector pane -- has no other way in. A no-op `subscribe` leaves the pane frozen at its
    // first render, which is the exact bug `App.tsx` records for the console panel.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });

    const seen: (readonly { id: string; status: string }[])[] = [];
    host.subscribe((tree) => {
      seen.push(tree.map((task) => ({ id: task.id, status: task.status })));
    });

    host.submit(null, [{ id: "t1", prompt: "Add a login form" }]);
    // The registry publishes synchronously when a task is inserted, so the listener must already have been
    // called here -- no await, no polling.
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)?.map((task) => task.id)).toEqual(["t1"]);

    await flush();
    expect(seen.at(-1)?.[0]?.status).toBe("running");

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
    // A change that happens long after registration still arrives.
    expect(seen.at(-1)?.[0]?.status).toBe("completed");
  });

  it("fires alongside the construction-time onChange, rather than replacing it (§14)", async () => {
    // The requirement is about *both* surfaces: the host already had a single owner through `onChange`, and
    // the panel needs a second. An implementation that swapped `onChange` for the listener set (or returned
    // early after calling one) would break whatever constructed the host, silently.
    const runner = controlledRunner();
    const fromOption: string[][] = [];
    const host = createSubagentHost({
      runner,
      maxConcurrent: 1,
      onChange: (tree) => {
        fromOption.push(tree.map((task) => task.status));
      },
    });
    const fromSubscribe: string[][] = [];
    host.subscribe((tree) => {
      fromSubscribe.push(tree.map((task) => task.status));
    });

    host.submit(null, [{ id: "t1", prompt: "Do the thing" }]);
    await flush();
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    // Neither surface is empty, and they saw the same sequence of trees: both were called for every change,
    // not one for the first and the other for the rest.
    expect(fromOption.length).toBeGreaterThan(1);
    expect(fromSubscribe).toEqual(fromOption);
    // And the sequence covers the lifecycle, so "non-empty" cannot be satisfied by a single stale call. The
    // first publish is the insert (`queued`): the registry announces a task the moment it is added, before
    // the gate starts it, so the sequence must run queued -> running -> completed rather than merely
    // starting at its final value.
    expect(new Set(fromOption.map((tree) => tree.join(",")))).toEqual(
      new Set(["queued", "running", "completed"]),
    );
    expect(fromOption.at(-1)).toEqual(["completed"]);
  });

  it("stops delivering to an unsubscribed listener without disturbing the others", async () => {
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });

    const aSeen: string[][] = [];
    const bSeen: string[][] = [];
    const unsubscribeA = host.subscribe((tree) => {
      aSeen.push(tree.map((task) => task.status));
    });
    host.subscribe((tree) => {
      bSeen.push(tree.map((task) => task.status));
    });

    host.submit(null, [{ id: "t1", prompt: "work" }]);
    await flush();

    // Both listeners are live up to this point, so the assertions below are about the unsubscribe and not
    // about a listener that never worked.
    expect(aSeen.length).toBeGreaterThan(0);
    expect(bSeen.length).toBeGreaterThan(0);
    expect(aSeen.length).toBe(bSeen.length);

    unsubscribeA();
    const aAfterUnsubscribe = aSeen.length;
    const bAfterUnsubscribe = bSeen.length;

    // A change that happens entirely after A unsubscribed.
    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    // A heard nothing more. A no-op unsubscribe fails exactly here.
    expect(aSeen).toHaveLength(aAfterUnsubscribe);
    // B, which never unsubscribed, kept hearing: the removal must be per-listener, not "clear the set".
    expect(bSeen.length).toBeGreaterThan(bAfterUnsubscribe);
    expect(bSeen.at(-1)).toEqual(["completed"]);
  });
});

describe("worktrees() (§14.2: the panel's per-task branch and directory)", () => {
  /** A host in worktree mode, plus the runner driving it. */
  function treeHost() {
    const runner = controlledRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() },
    });
    return { runner, host };
  }

  it("names the branch and directory a running task was allocated", async () => {
    const { runner, host } = treeHost();
    host.submit(null, [{ id: "abc123", prompt: "Add a login form" }]);
    await flush();

    // Read while the task is still running: this is the moment the panel renders a row for live work.
    expect(host.tree()[0]?.status).toBe("running");
    const entry = host.worktrees().get("abc123");
    expect(entry).toEqual({
      branch: "agent/abc123-add-a-login-form",
      path: "/workspace/.worktrees/abc123-add-a-login-form",
    });
    // Tied to the allocation the runner actually received, so the map cannot be a plausible-looking
    // second copy that diverges from reality.
    expect(entry).toEqual(runner.runs[0]?.worktree);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
  });

  it("keeps a settled task's entry, because the worktree is preserved on disk (§8.3)", async () => {
    // "Nobody clears it" is load-bearing, not incidental: the integration review names the branch of work
    // that has already finished. A map emptied on settle would make every completed row anonymous.
    const { runner, host } = treeHost();
    const before = host.worktrees();
    expect(before.size).toBe(0);

    host.submit(null, [{ id: "abc123", prompt: "Add a login form" }]);
    await flush();
    const whileRunning = host.worktrees().get("abc123");
    expect(whileRunning).toBeDefined();

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();

    // Settled, and the entry is still there, unchanged.
    expect(host.tree()[0]?.status).toBe("completed");
    expect(host.worktrees().get("abc123")).toEqual(whileRunning);
    expect(host.worktrees().get("abc123")?.branch).toBe("agent/abc123-add-a-login-form");
  });

  it("keys one entry per task, so two tasks never collapse onto one another (§8)", async () => {
    const { runner, host } = treeHost();
    host.submit(null, [
      { id: "aaa", prompt: "auth" },
      { id: "bbb", prompt: "users" },
    ]);
    await flush();

    const map = host.worktrees();
    expect(map.size).toBe(2);
    expect(map.get("aaa")?.branch).toBe("agent/aaa-auth");
    expect(map.get("bbb")?.branch).toBe("agent/bbb-users");
    // Different ids, different directories: the whole point of §8, read back through this map.
    expect(map.get("aaa")?.path).not.toBe(map.get("bbb")?.path);

    for (const run of runner.runs) run.resolve(completedOutcome());
    await host.settled();

    // Still two entries after both settle -- a sweep that cleared on settle would leave none.
    expect(host.worktrees().size).toBe(2);
  });

  it("has no entry for a task when worktrees are switched off", async () => {
    // Without a git port the host runs tasks in the shared tree, so there is nothing to name. The
    // requirement is that such a task is simply absent, not that the map carries a null or a placeholder:
    // a row built from a placeholder would claim a worktree that does not exist.
    const runner = controlledRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2, worktrees: null });

    host.submit(null, [{ id: "t1", prompt: "work" }]);
    await flush();
    expect(host.tree()[0]?.status).toBe("running");
    expect(runner.runs[0]?.worktree).toBeNull();
    expect(host.worktrees().has("t1")).toBe(false);
    expect(host.worktrees().size).toBe(0);

    runner.runs[0]!.resolve(completedOutcome());
    await host.settled();
    expect(host.tree()[0]?.status).toBe("completed");
    expect(host.worktrees().has("t1")).toBe(false);
    expect(host.worktrees().size).toBe(0);
  });
});

describe("observer isolation and copy-on-read (found by review, not by the tests above)", () => {
  it("keeps notifying the other listeners when one throws", async () => {
    // A subscriber is caller-supplied code. If its exception escaped, it would surface *inside a task
    // transition* -- so a task whose work succeeded would be reported as a failure, and no other listener
    // (the panel, for instance) would ever be told again. The loop in the host therefore isolates each call.
    const runner = controlledRunner();
    const notified: number[] = [];
    const host = createSubagentHost({ runner, maxConcurrent: 2 });

    host.subscribe(() => {
      throw new Error("a listener with a bug");
    });
    host.subscribe(() => notified.push(1));

    host.submit(null, [{ id: "t1", prompt: "Add a login form" }]);
    // The second listener was still called, despite the first having thrown on the same change.
    expect(notified.length).toBeGreaterThan(0);

    await flush();
    runner.runs[0]!.resolve(completedOutcome());
    // And the task still reached its real outcome: the thrown listener did not corrupt the lifecycle.
    await host.settled();
    expect(host.tree()[0]?.status).toBe("completed");
    expect(host.counts().running).toBe(0);
  });

  it("returns copies, so a caller cannot rewrite the host's own branch and worktree records", async () => {
    // The panel builds its own index of task -> branch. If `branches()`/`worktrees()` handed out the live
    // maps, that would edit the host's record, and the next `review_integration` would plan against a branch
    // that does not exist. Cheap to prevent, invisible if not tested.
    const host = createSubagentHost({ runner: controlledRunner(), worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: fakeGit() } });
    host.submit(null, [{ id: "t1", prompt: "Add a login form" }]);
    await flush();

    const branches = host.branches() as Map<string, string>;
    const worktrees = host.worktrees() as Map<string, { branch: string; path: string }>;
    expect(branches.size).toBe(1);
    const original = branches.get("t1")!;

    branches.set("t1", "mutated");
    worktrees.clear();

    expect(host.branches().get("t1")).toBe(original);
    expect(host.worktrees().size).toBe(1);
  });
});
