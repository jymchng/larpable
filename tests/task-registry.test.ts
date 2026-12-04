/**
 * The task registry (PRD 09 §6/§7/§9/§10/§13).
 *
 * These tests are about the rules that make the tree trustworthy: ids are unique, a child needs a live
 * parent, and evidence only accumulates. Each test name says what breaks if the rule regresses, because a
 * test called "handles events" documents nothing.
 */

import { describe, expect, it } from "vitest";

import { createTaskRegistry, summariseTree, type RegistryTask } from "../src/agent/task-registry";
import type { SubagentResultInput } from "../src/agent/subagent-result";
import { MAX_EVENT_TEXT } from "../src/agent/worker-protocol";

function result(overrides: Partial<SubagentResultInput> = {}): SubagentResultInput {
  return {
    taskId: "a",
    summary: "did the work",
    changedFiles: ["src/a.ts"],
    commits: ["abc123"],
    tests: { executed: ["bun test"], passed: 3, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "cherry-pick",
    ...overrides,
  };
}

const started = (taskId: string) => ({ type: "STARTED", taskId });
const completed = (taskId: string, overrides: Partial<SubagentResultInput> = {}) => ({
  type: "COMPLETED",
  taskId,
  result: result({ taskId, ...overrides }),
});
const failed = (taskId: string, message = "boom") => ({ type: "FAILED", taskId, error: { message } });

describe("adding tasks", () => {
  it("adds a root task as queued with no result", () => {
    const registry = createTaskRegistry();
    const added = registry.addRoot({ id: "a", prompt: "do a" });
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(added.value.parentId).toBeNull();
      expect(added.value.status).toBe("queued");
      expect(added.value.result).toBeNull();
    }
  });

  it("refuses a duplicate id instead of overwriting it", () => {
    // Overwriting would silently re-point every child and dependent at a different task: a corrupt tree
    // that still validates.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "first" });
    const second = registry.addRoot({ id: "a", prompt: "second" });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.refusal.kind).toBe("duplicate-id");
    expect(registry.get("a")?.prompt).toBe("first");
  });

  it("refuses an empty id, because it is what a missing field defaults to", () => {
    const registry = createTaskRegistry();
    const added = registry.addRoot({ id: "", prompt: "x" });
    expect(added.ok).toBe(false);
    if (!added.ok) expect(added.refusal.kind).toBe("empty-id");
  });

  it("refuses a child under an id that does not exist, naming the parent", () => {
    // An orphan turns the tree into a forest and breaks cancellation, which walks parentId.
    const registry = createTaskRegistry();
    const added = registry.addChild("ghost", { id: "b", prompt: "x" });
    expect(added.ok).toBe(false);
    if (!added.ok) {
      expect(added.refusal.kind).toBe("unknown-parent");
      expect(added.refusal.reason).toContain("ghost");
    }
  });

  it("adds a child under a real parent, recording the link", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    const child = registry.addChild("a", { id: "b", prompt: "child" });
    expect(child.ok).toBe(true);
    if (child.ok) expect(child.value.parentId).toBe("a");
  });

  it("carries dependsOn through, so a plan can read it", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root", dependsOn: ["z"] });
    expect(registry.get("a")?.dependsOn).toEqual(["z"]);
  });

  it("calls onChange after a change, so a UI does not have to poll", () => {
    const seen: number[] = [];
    const registry = createTaskRegistry({ onChange: (tree) => seen.push(tree.length) });
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addRoot({ id: "b", prompt: "root" });
    expect(seen).toEqual([1, 2]);
  });

  it("does not call onChange for a refused change", () => {
    // A refusal changes nothing, so notifying would make a panel re-render to show the same tree — and a
    // caller spamming duplicates could spin it.
    let calls = 0;
    const registry = createTaskRegistry({ onChange: () => (calls += 1) });
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addRoot({ id: "a", prompt: "again" });
    expect(calls).toBe(1);
  });
});

describe("applying worker events", () => {
  it("marks a task running on STARTED", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    const applied = registry.applyEvent(started("a"));
    expect(applied.ok).toBe(true);
    expect(registry.get("a")?.status).toBe("running");
  });

  it("treats PROGRESS as running, because a live task should not be refused for a lost preamble", () => {
    // A worker that reports progress without STARTED (a reused worker, a dropped message) is still
    // working; refusing the progress would throw away real information about a live task.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent({ type: "PROGRESS", taskId: "a", message: "halfway" });
    expect(registry.get("a")?.status).toBe("running");
  });

  it("refuses STARTED for a completed task rather than un-finishing it", () => {
    // The central rule: evidence only accumulates. A stale "running" after a result arrived would un-finish
    // work the parent may already have integrated.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(completed("a"));
    const late = registry.applyEvent(started("a"));
    expect(late.ok).toBe(false);
    expect(registry.get("a")?.status).toBe("completed");
  });

  it("records why a stale event was ignored, so 'ignored' is distinguishable from 'never arrived'", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(completed("a"));
    registry.applyEvent(started("a"));
    expect(registry.get("a")?.lastProblem).toContain("already completed");
  });

  it("refuses STARTED for a failed task, and for a cancelled one", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.addRoot({ id: "b", prompt: "y" });
    registry.applyEvent(failed("a"));
    registry.cancel("b");
    expect(registry.applyEvent(started("a")).ok).toBe(false);
    expect(registry.applyEvent(started("b")).ok).toBe(false);
  });

  it("refuses an event for a task it does not have, naming the id", () => {
    const registry = createTaskRegistry();
    const applied = registry.applyEvent(started("ghost"));
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.refusal.kind).toBe("unknown-task");
      expect(applied.refusal.reason).toContain("ghost");
    }
  });

  it("refuses a malformed event rather than coercing it", () => {
    // A malformed message crosses a boundary the main thread cannot inspect. Coercing a missing taskId to
    // "" would attribute work to the wrong task.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    expect(registry.applyEvent({ type: "STARTED" }).ok).toBe(false);
    expect(registry.applyEvent(null).ok).toBe(false);
    expect(registry.applyEvent({ type: "NOPE", taskId: "a" }).ok).toBe(false);
  });

  it("refuses a payload over the protocol's size bound", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    const huge = registry.applyEvent({
      type: "PROGRESS",
      taskId: "a",
      message: "x".repeat(MAX_EVENT_TEXT + 1),
    });
    expect(huge.ok).toBe(false);
  });

  it("sets the status from classifyResult, not from the worker's own summary", () => {
    // §10: a worker that says "done" having produced nothing is classified failed. That is the whole point
    // of subagent-result.ts, and routing through it here is what makes the registry honest.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(completed("a", { summary: "all done!", commits: [], changedFiles: [] }));
    expect(registry.get("a")?.status).toBe("failed");
  });

  it("records partial for work with no tests, keeping the distinction the tree would otherwise lose", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(completed("a", { tests: { executed: [], passed: 0, failed: 0 } }));
    expect(registry.get("a")?.status).toBe("partial");
  });

  it("keeps the validated result on the task once one arrived", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(completed("a"));
    expect(registry.get("a")?.result?.status).toBe("completed");
    expect(registry.get("a")?.result?.commits).toEqual(["abc123"]);
  });

  it("reports a failure as failed, carrying the worker's message", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.applyEvent(failed("a", "the tests blew up"));
    expect(registry.get("a")?.status).toBe("failed");
    expect(registry.get("a")?.lastProblem).toBe("the tests blew up");
  });

  it("keeps a cancelled task cancelled when its worker then reports FAILED", () => {
    // The failure is the cancellation's consequence. Reporting it as a task failure would blame the worker
    // for the parent's decision.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.cancel("a");
    registry.applyEvent(failed("a"));
    expect(registry.get("a")?.status).toBe("cancelled");
  });

  it("classifies a COMPLETED for a cancelled task as cancelled, not completed", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    registry.cancel("a");
    registry.applyEvent(completed("a"));
    expect(registry.get("a")?.result?.status).toBe("cancelled");
  });
});

describe("cancellation through the registry", () => {
  it("marks the task and its descendants cancelled, from the §13.1 plan", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addChild("a", { id: "b", prompt: "child" });
    registry.addChild("b", { id: "c", prompt: "grandchild" });
    const cancelled = registry.cancel("a");
    expect(cancelled.ok).toBe(true);
    expect(registry.get("a")?.status).toBe("cancelled");
    expect(registry.get("b")?.status).toBe("cancelled");
    expect(registry.get("c")?.status).toBe("cancelled");
  });

  it("leaves siblings alone, because cancelling is scoped", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addChild("a", { id: "b", prompt: "first" });
    registry.addChild("a", { id: "c", prompt: "second" });
    registry.cancel("b");
    expect(registry.get("b")?.status).toBe("cancelled");
    expect(registry.get("c")?.status).toBe("queued");
  });

  it("refuses to cancel an unknown task", () => {
    const registry = createTaskRegistry();
    const cancelled = registry.cancel("ghost");
    expect(cancelled.ok).toBe(false);
    if (!cancelled.ok) expect(cancelled.refusal.kind).toBe("unknown-task");
  });

  it("does not reopen a completed task when its parent is cancelled", () => {
    // §13 cancels work that is still going. Re-marking a finished task would erase a result the parent may
    // have integrated.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addChild("a", { id: "b", prompt: "child" });
    registry.applyEvent(completed("b"));
    registry.cancel("a");
    expect(registry.get("b")?.status).toBe("completed");
  });
});

describe("failure isolation through the registry", () => {
  it("marks only the failed task, leaving the rest to their own state", () => {
    // §13.3's guarantee is a negative: a failure must not take the other tasks with it.
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addChild("a", { id: "b", prompt: "sibling" });
    registry.applyEvent(started("a"));
    const isolated = registry.isolate("a");
    expect(isolated.ok).toBe(true);
    expect(registry.get("a")?.status).toBe("failed");
    expect(registry.get("b")?.status).toBe("queued");
  });

  it("reports what stays running, per the §13.2 plan", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "root" });
    registry.addChild("a", { id: "b", prompt: "child" });
    registry.applyEvent(started("b"));
    const isolated = registry.isolate("a");
    expect(isolated.ok).toBe(true);
    if (isolated.ok) expect(isolated.value.stillRunning).toContain("b");
    expect(registry.get("b")?.status).toBe("running");
  });

  it("refuses to isolate an unknown task", () => {
    const registry = createTaskRegistry();
    const isolated = registry.isolate("ghost");
    expect(isolated.ok).toBe(false);
  });
});

describe("the snapshot a caller reads", () => {
  it("returns copies, so a caller cannot mutate the tree by accident", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "x" });
    const tree = registry.tree();
    (tree[0] as RegistryTask).status = "completed";
    expect(registry.get("a")?.status).toBe("queued");
  });

  it("keeps insertion order, so a transcript reads in the order work started", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "first" });
    registry.addRoot({ id: "b", prompt: "second" });
    expect(registry.tree().map((task) => task.id)).toEqual(["a", "b"]);
  });

  it("counts each state, derived from the tree rather than stored", () => {
    const registry = createTaskRegistry();
    registry.addRoot({ id: "a", prompt: "a" });
    registry.addRoot({ id: "b", prompt: "b" });
    registry.addRoot({ id: "c", prompt: "c" });
    registry.applyEvent(completed("a"));
    registry.applyEvent(failed("b"));
    const counts = registry.counts();
    expect(counts.completed).toBe(1);
    expect(counts.failed).toBe(1);
    expect(counts.queued).toBe(1);
  });
});

describe("summariseTree", () => {
  const node = (overrides: Partial<RegistryTask>): RegistryTask => ({
    id: "a",
    parentId: null,
    status: "queued",
    prompt: "x",
    result: null,
    lastProblem: null,
    ...overrides,
  });

  it("does not call an empty tree settled", () => {
    // A workspace with no tasks has not finished its work; it has not started. `every` on an empty array is
    // vacuously true, which would report "settled" for nothing at all.
    expect(summariseTree([]).settled).toBe(false);
  });

  it("calls a tree settled when every task is terminal, including failures", () => {
    const summary = summariseTree([node({ status: "completed" }), node({ id: "b", status: "failed" })]);
    expect(summary.settled).toBe(true);
    expect(summary.counts.failed).toBe(1);
  });

  it("calls a tree with a queued task unsettled", () => {
    expect(summariseTree([node({ status: "queued" })]).settled).toBe(false);
  });

  it("treats partial and needs-intervention as settled for scheduling", () => {
    // Both mean the run ended: nothing is still working and no message will arrive.
    expect(summariseTree([node({ status: "partial" })]).settled).toBe(true);
    expect(summariseTree([node({ status: "needs-intervention" })]).settled).toBe(true);
  });

  it("reports the first recorded problem, with the task it belongs to", () => {
    const summary = summariseTree([
      node({ id: "a", lastProblem: null }),
      node({ id: "b", lastProblem: "a stale event was ignored" }),
      node({ id: "c", lastProblem: "second problem" }),
    ]);
    expect(summary.problem).toEqual({ id: "b", problem: "a stale event was ignored" });
  });
});
