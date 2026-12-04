/**
 * §12 agent communication and §13 cancellation/failure (PRD 09).
 *
 * The load-bearing tests, in the order they appear:
 *
 * - a cancelled parent takes its *queued* children with it, and a queued child is not described as
 *   "stopped" (nothing was running);
 * - one task's failure cancels nothing (the plan's `cancelled` list is empty) and its siblings keep
 *   running;
 * - retry is refused by default for undeclared work — the data-loss trap — and only proceeds when the
 *   caller wrote idempotency or an explicit permission down;
 * - an unknown id is reported unknown, never cancelled and never "nothing to do";
 * - a subagent cannot instruct a peer, and the refusal is a value rather than a throw.
 */

import { describe, expect, it } from "vitest";

import {
  DEFAULT_RETRY_POLICY,
  MAX_RETRY_ATTEMPTS,
  PRESERVE_WORKTREE,
  decideRetry,
  planCancellation,
  planFailureIsolation,
  recordWorkerFailure,
  requiresForegroundDecision,
  reviewEvents,
  sendInstruction,
  summariseEvent,
  type AgentEvent,
  type TaskNode,
} from "../src/agent/cancellation";

function node(
  id: string,
  parentId: string | null,
  status: TaskNode["status"],
  dependsOn: readonly string[] = [],
): TaskNode {
  return { id, parentId, status, dependsOn };
}

/**
 * foreground
 * ├── auth          (running)
 * │   ├── auth-api  (running)
 * │   └── auth-ui   (queued)
 * ├── billing       (running)
 * └── docs          (completed)
 */
const TREE: readonly TaskNode[] = [
  node("foreground", null, "running"),
  node("auth", "foreground", "running"),
  node("auth-api", "auth", "running"),
  node("auth-ui", "auth", "queued"),
  node("billing", "foreground", "running"),
  node("docs", "foreground", "completed"),
];

describe("planCancellation: §13.1 individual cancellation", () => {
  it("cancels a running task and reports every stop the caller must perform, in order", () => {
    const plan = planCancellation(TREE, "billing");
    expect(plan.known).toBe(true);
    expect(plan.cancelled).toEqual(["billing"]);
    expect(plan.nothingToDo).toBe(false);

    const entry = plan.entries[0];
    expect(entry?.outcome).toBe("cancelled-running");
    expect(entry?.wasRunning).toBe(true);
    expect(entry?.wasStatus).toBe("running");
    // Order matters: stop producing work before tearing down what is producing it, and record the state
    // last so a failed kill cannot leave a "cancelled" label on something still alive.
    expect(entry?.actions.map((action) => action.kind)).toEqual([
      "stop-agent-loop",
      "cancel-tool-calls",
      "terminate-processes",
      "stop-worker",
      "mark-task-cancelled",
    ]);
    expect(entry?.actions.every((action) => action.taskId === "billing")).toBe(true);
  });

  it("preserves the worktree, always, with a literal true", () => {
    expect(PRESERVE_WORKTREE).toBe(true);
    for (const id of ["billing", "auth", "docs"]) {
      for (const entry of planCancellation(TREE, id).entries) {
        expect(entry.preserveWorktree).toBe(true);
      }
    }
  });

  it("does not touch siblings or unrelated tasks when one task is cancelled", () => {
    const plan = planCancellation(TREE, "auth-api");
    expect(plan.cancelled).toEqual(["auth-api"]);
    expect(plan.entries.map((entry) => entry.taskId)).toEqual(["auth-api"]);
    expect(plan.entries.some((entry) => entry.taskId === "auth-ui")).toBe(false);
    expect(plan.entries.some((entry) => entry.taskId === "billing")).toBe(false);
  });

  it("never reports a finished task as cancelled, and says which state it found", () => {
    const plan = planCancellation(TREE, "docs");
    expect(plan.known).toBe(true);
    expect(plan.cancelled).toEqual([]);
    expect(plan.noop).toEqual(["docs"]);
    expect(plan.nothingToDo).toBe(true);
    const entry = plan.entries[0];
    expect(entry?.outcome).toBe("already-completed");
    expect(entry?.wasRunning).toBe(false);
    expect(entry?.actions).toEqual([]);
    expect(entry?.note).toContain("already completed");
  });

  it("reports an unknown id as unknown — not cancelled, not finished, not 'nothing to do'", () => {
    const plan = planCancellation(TREE, "ghost");
    expect(plan.known).toBe(false);
    expect(plan.unknown).toEqual(["ghost"]);
    expect(plan.cancelled).toEqual([]);
    expect(plan.noop).toEqual([]);
    expect(plan.entries).toEqual([]);
    // The load-bearing bit: "nothing to do" would let a caller believe the ghost was handled.
    expect(plan.nothingToDo).toBe(false);
  });
});

describe("planCancellation: §13.2 parent cancellation", () => {
  it("cancels the whole subtree, parent first, then descendants in tree order", () => {
    const plan = planCancellation(TREE, "auth");
    expect(plan.entries.map((entry) => entry.taskId)).toEqual(["auth", "auth-api", "auth-ui"]);
    expect(plan.cancelled).toEqual(["auth", "auth-api", "auth-ui"]);
  });

  it("includes queued children, and does not pretend they were stopped", () => {
    const plan = planCancellation(TREE, "auth");
    const queued = plan.entries.find((entry) => entry.taskId === "auth-ui");
    expect(queued?.outcome).toBe("cancelled-queued");
    expect(queued?.wasRunning).toBe(false);
    expect(queued?.wasStatus).toBe("queued");
    // A queued task has no loop, tool call, process or worker; claiming to stop them would put phantom
    // operations in the audit trail.
    expect(queued?.actions.map((action) => action.kind)).toEqual(["mark-task-cancelled"]);
    expect(queued?.note).toContain("never started");
  });

  it("does not cancel the sibling branch of the cancelled subtree", () => {
    const plan = planCancellation(TREE, "auth");
    expect(plan.cancelled).not.toContain("billing");
    expect(plan.entries.some((entry) => entry.taskId === "billing")).toBe(false);
  });

  it("cancels a running grandchild even when the intermediate task already finished", () => {
    const tree: readonly TaskNode[] = [
      node("foreground", null, "running"),
      node("feature", "foreground", "running"),
      node("feature-setup", "feature", "completed"),
      node("feature-build", "feature-setup", "running"),
    ];
    const plan = planCancellation(tree, "feature");
    expect(plan.entries.map((entry) => entry.taskId)).toEqual([
      "feature",
      "feature-setup",
      "feature-build",
    ]);
    expect(plan.cancelled).toEqual(["feature", "feature-build"]);
    expect(plan.noop).toEqual(["feature-setup"]);
  });

  it("keeps a task that already failed as failed rather than rewriting it as cancelled", () => {
    const tree: readonly TaskNode[] = [
      node("foreground", null, "running"),
      node("auth", "foreground", "running"),
      node("auth-api", "auth", "failed"),
    ];
    const plan = planCancellation(tree, "auth");
    const failed = plan.entries.find((entry) => entry.taskId === "auth-api");
    expect(failed?.outcome).toBe("already-failed");
    expect(failed?.wasStatus).toBe("failed");
    expect(plan.cancelled).toEqual(["auth"]);
  });

  it("is deterministic: the same tree in a different array order gives the same subtree set", () => {
    const shuffled = [...TREE].reverse();
    const a = planCancellation(TREE, "auth");
    const b = planCancellation(shuffled, "auth");
    expect(b.entries.map((entry) => entry.taskId).sort()).toEqual(
      a.entries.map((entry) => entry.taskId).sort(),
    );
    // The parent is always first, whichever order the caller's array is in.
    expect(b.entries[0]?.taskId).toBe("auth");
  });

  it("does not hang on a parentId cycle", () => {
    const tree: readonly TaskNode[] = [
      node("a", "c", "running"),
      node("b", "a", "queued"),
      node("c", "b", "running"),
    ];
    const plan = planCancellation(tree, "a");
    expect(plan.entries.map((entry) => entry.taskId).sort()).toEqual(["a", "b", "c"]);
  });

  it("reports a cancellation request twice as an unchanged no-op the second time", () => {
    const first = planCancellation(TREE, "auth-api");
    // Simulate the caller applying the decision.
    const applied = TREE.map((task) =>
      first.cancelled.includes(task.id) ? { ...task, status: "cancelled" as const } : task,
    );
    const second = planCancellation(applied, "auth-api");
    expect(second.cancelled).toEqual([]);
    expect(second.entries[0]?.outcome).toBe("already-cancelled");
    expect(second.entries[0]?.actions).toEqual([]);
    expect(second.nothingToDo).toBe(true);
  });
});

describe("planFailureIsolation: §13.3 failure isolation", () => {
  it("cancels nothing at all, and the type only allows the empty list", () => {
    for (const id of ["auth", "billing", "docs"]) {
      expect(planFailureIsolation(TREE, id).cancelled).toEqual([]);
    }
  });

  it("keeps every independent sibling running when one task fails", () => {
    const plan = planFailureIsolation(TREE, "auth");
    expect(plan.known).toBe(true);
    expect(plan.stillRunning).toContain("billing");
    expect(plan.stillRunning).toContain("foreground");
    // The failed task's running child is still running (it must be stopped by a *decision*, not by this
    // function) and is additionally named as orphaned so the foreground knows nobody collects it.
    expect(plan.stillRunning).toContain("auth-api");
    expect(plan.stillQueued).toContain("auth-ui");
    expect(plan.orphaned).toEqual(["auth-api", "auth-ui"]);
    expect(plan.untouched).toContain("docs");
    expect(plan.cancelled).toEqual([]);
  });

  it("reports tasks that can never start without the failed prerequisite, without cancelling them", () => {
    const tree: readonly TaskNode[] = [
      node("foreground", null, "running"),
      node("schema", "foreground", "failed"),
      node("api", "foreground", "queued", ["schema"]),
      node("ui", "foreground", "queued", ["api"]),
      node("reporting", "foreground", "running"),
    ];
    const plan = planFailureIsolation(tree, "schema");
    expect([...plan.blockedByFailure].sort()).toEqual(["api", "ui"]);
    expect(plan.stillQueued).not.toContain("api");
    expect(plan.stillQueued).not.toContain("ui");
    expect(plan.stillRunning).toEqual(["foreground", "reporting"]);
    expect(plan.cancelled).toEqual([]);
  });

  it("is isolated from failures in other branches: failing one sibling leaves the other queued task alone", () => {
    const tree: readonly TaskNode[] = [
      node("foreground", null, "running"),
      node("left", "foreground", "failed"),
      node("left-child", "left", "queued"),
      node("right", "foreground", "queued"),
    ];
    const plan = planFailureIsolation(tree, "left");
    expect(plan.stillQueued).toEqual(["left-child", "right"]);
    expect(plan.orphaned).toEqual(["left-child"]);
    expect(plan.cancelled).toEqual([]);
  });

  it("reports an unknown failed task as unknown instead of inventing a failure", () => {
    const plan = planFailureIsolation(TREE, "ghost");
    expect(plan.known).toBe(false);
    expect(plan.stillRunning).toEqual([]);
    expect(plan.cancelled).toEqual([]);
    expect(plan.note).toContain("no failure to isolate");
  });
});

describe("decideRetry: §13.4 no automatic retry of non-idempotent work", () => {
  it("refuses by default when idempotency was never declared", () => {
    const decision = decideRetry({ taskId: "install", attemptsMade: 1 });
    expect(decision.retry).toBe(false);
    if (decision.retry) throw new Error("unreachable");
    expect(decision.code).toBe("non-idempotent");
  });

  it("treats an explicit false exactly like an absent declaration", () => {
    const decision = decideRetry({ taskId: "install", idempotent: false, attemptsMade: 1 });
    expect(decision.retry).toBe(false);
  });

  it("has a default policy that does not permit non-idempotent retries", () => {
    expect(DEFAULT_RETRY_POLICY.allowNonIdempotentRetries).toBe(false);
    // The default policy must not be a back door: using it explicitly gives the same refusal.
    const decision = decideRetry({ taskId: "install", attemptsMade: 1, policy: DEFAULT_RETRY_POLICY });
    expect(decision.retry).toBe(false);
  });

  it("retries declared-idempotent work while attempts remain", () => {
    const decision = decideRetry({ taskId: "fetch", idempotent: true, attemptsMade: 1 });
    expect(decision.retry).toBe(true);
    if (!decision.retry) throw new Error("unreachable");
    expect(decision.attempt).toBe(2);
  });

  it("stops at the bounded attempt count even for idempotent work", () => {
    const decision = decideRetry({ taskId: "fetch", idempotent: true, attemptsMade: 3 });
    expect(decision.retry).toBe(false);
    if (decision.retry) throw new Error("unreachable");
    expect(decision.code).toBe("attempts-exhausted");
  });

  it("honours a caller's safe-retry policy for non-idempotent work, but still bounds it", () => {
    const policy = { maxAttempts: 2, allowNonIdempotentRetries: true };
    const first = decideRetry({ taskId: "migrate", attemptsMade: 1, policy });
    expect(first.retry).toBe(true);
    const second = decideRetry({ taskId: "migrate", attemptsMade: 2, policy });
    expect(second.retry).toBe(false);
    if (second.retry) throw new Error("unreachable");
    expect(second.code).toBe("attempts-exhausted");
  });

  it("clamps a policy that asks for unlimited attempts", () => {
    const decision = decideRetry({
      taskId: "fetch",
      idempotent: true,
      attemptsMade: MAX_RETRY_ATTEMPTS,
      policy: { maxAttempts: 1000, allowNonIdempotentRetries: true },
    });
    expect(decision.retry).toBe(false);
  });

  it("refuses a nonsensical attempt count instead of normalising it into another try", () => {
    for (const attemptsMade of [0, -1, 1.5, Number.NaN]) {
      const decision = decideRetry({ taskId: "fetch", idempotent: true, attemptsMade });
      expect(decision.retry).toBe(false);
      if (decision.retry) throw new Error("unreachable");
      expect(decision.code).toBe("invalid-attempts");
    }
  });

  it("never retries a cancelled run, even when the policy permits everything", () => {
    const decision = decideRetry({
      taskId: "fetch",
      idempotent: true,
      attemptsMade: 1,
      cancelled: true,
      policy: { maxAttempts: 5, allowNonIdempotentRetries: true },
    });
    expect(decision.retry).toBe(false);
    if (decision.retry) throw new Error("unreachable");
    expect(decision.code).toBe("cancelled");
  });
});

describe("recordWorkerFailure: §13.4 worker crash", () => {
  it("marks the worker failed, preserves the worktree and reports the failure", () => {
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "auth",
      reason: "exit code 137",
      assignedTaskIds: ["auth"],
      tree: TREE,
    });
    expect(outcome.workerState).toBe("failed");
    expect(outcome.preserveWorktree).toBe(true);
    expect(outcome.requiresForegroundDecision).toBe(true);
    expect(outcome.report).toEqual({ kind: "failure", taskId: "auth", reason: "exit code 137" });
  });

  it("does not retry by default, because nothing was declared idempotent", () => {
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "auth",
      reason: "OOM",
      assignedTaskIds: ["auth"],
      tree: TREE,
    });
    expect(outcome.retry.retry).toBe(false);
    if (outcome.retry.retry) throw new Error("unreachable");
    expect(outcome.retry.code).toBe("non-idempotent");
  });

  it("reconciles only the tasks that were still running on the crashed worker", () => {
    const tree: readonly TaskNode[] = [
      node("foreground", null, "running"),
      node("a", "foreground", "running"),
      node("b", "foreground", "completed"),
    ];
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "a",
      reason: "crash",
      assignedTaskIds: ["a", "b"],
      tree,
    });
    const reconciled = outcome.reconciled.map((entry) => [entry.taskId, entry.resolved, entry.changed]);
    expect(reconciled).toEqual([
      ["a", "failed", true],
      ["b", "completed", false],
    ]);
  });

  it("reports an assigned id that is not in the tree as unknown rather than inventing state", () => {
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "auth",
      reason: "crash",
      assignedTaskIds: ["auth", "ghost"],
      tree: TREE,
    });
    const ghost = outcome.reconciled.find((entry) => entry.taskId === "ghost");
    expect(ghost?.recorded).toBe("unknown");
    expect(ghost?.resolved).toBe("unknown");
    expect(ghost?.changed).toBe(false);
  });

  it("forwards a cancelled flag so a crash during a cancelled run is not retried", () => {
    // Plausible-real case: the user cancels, the SIGTERM makes the worker exit non-zero, and the crash
    // handler runs. Without the forwarding, an idempotent task would be retried after the user stopped it.
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "auth",
      reason: "terminated by cancellation",
      assignedTaskIds: ["auth"],
      tree: TREE,
      idempotent: true,
      // Plenty of attempts left and non-idempotent retries permitted: cancellation alone must refuse.
      policy: { maxAttempts: 5, allowNonIdempotentRetries: true },
      cancelled: true,
    });
    expect(outcome.retry.retry).toBe(false);
    if (outcome.retry.retry) throw new Error("unreachable");
    expect(outcome.retry.code).toBe("cancelled");
    expect(outcome.reconciled[0]?.resolved).toBe("failed");
  });

  it("counts the crashed attempt as one, so a single-attempt policy does not retry", () => {
    const outcome = recordWorkerFailure({
      workerId: "w1",
      taskId: "auth",
      reason: "crash",
      assignedTaskIds: ["auth"],
      tree: TREE,
      idempotent: true,
      policy: { maxAttempts: 1, allowNonIdempotentRetries: true },
    });
    expect(outcome.retry.retry).toBe(false);
  });
});

describe("§12 structured events", () => {
  const events: readonly AgentEvent[] = [
    { kind: "progress", taskId: "auth", summary: "wrote the schema", step: 1, totalSteps: 3 },
    { kind: "completion", taskId: "docs", summary: "docs updated" },
    { kind: "failure", taskId: "billing", reason: "tests failed" },
    { kind: "blocker", taskId: "auth", blocker: "no API key" },
    { kind: "clarification-request", taskId: "auth", question: "which billing provider?" },
    { kind: "instruction-request", taskId: "auth-api", context: "about to add a dependency" },
  ];

  it("routes the kinds that need a decision to the foreground, and the rest to the log", () => {
    const review = reviewEvents(events);
    expect(review.requiresDecision.map((event) => event.kind)).toEqual([
      "failure",
      "blocker",
      "clarification-request",
      "instruction-request",
    ]);
    expect(review.informational.map((event) => event.kind)).toEqual(["progress", "completion"]);
  });

  it("treats progress and completion as informational, never as a request for a decision", () => {
    for (const event of events) {
      const expected = event.kind !== "progress" && event.kind !== "completion";
      expect(requiresForegroundDecision(event)).toBe(expected);
    }
  });

  it("summarises every kind with the task id, and never invents a percentage for progress", () => {
    const lines = events.map(summariseEvent);
    expect(lines[0]).toBe("auth — progress (1/3): wrote the schema");
    expect(lines[1]).toContain("check the structured result");
    expect(lines[2]).toBe("billing — failed: tests failed");
    expect(lines[3]).toBe("auth — blocked: no API key");
    expect(lines[4]).toBe("auth — asks: which billing provider?");
    expect(lines[5]).toBe("auth-api — needs instructions: about to add a dependency");
    for (const line of lines) expect(line).not.toMatch(/%/);
  });

  it("leaves progress unadorned when the size of the work is unknown", () => {
    expect(summariseEvent({ kind: "progress", taskId: "auth", summary: "looking around" })).toBe(
      "auth — progress: looking around",
    );
  });
});

describe("sendInstruction: the foreground-only channel", () => {
  it("delivers from the foreground to a running task", () => {
    const delivery = sendInstruction(TREE, {
      from: { role: "foreground" },
      to: "auth",
      text: "stop after the schema, skip the UI",
    });
    expect(delivery.delivered).toBe(true);
    if (!delivery.delivered) throw new Error("unreachable");
    expect(delivery.to).toBe("auth");
    expect(delivery.text).toBe("stop after the schema, skip the UI");
  });

  it("refuses peer-to-peer messaging with a refusal value, not a throw", () => {
    let delivery: ReturnType<typeof sendInstruction> | undefined;
    expect(() => {
      delivery = sendInstruction(TREE, {
        from: { role: "subagent", taskId: "auth-api" },
        to: "auth-ui",
        text: "use the v2 endpoint",
      });
    }).not.toThrow();
    expect(delivery?.delivered).toBe(false);
    if (delivery === undefined || delivery.delivered) throw new Error("unreachable");
    expect(delivery.code).toBe("peer-to-peer");
    expect(delivery.reason).toContain("foreground");
  });

  it("refuses a subagent instructing itself, because the channel direction is one-way", () => {
    const delivery = sendInstruction(TREE, {
      from: { role: "subagent", taskId: "auth-api" },
      to: "auth-api",
      text: "keep going",
    });
    expect(delivery.delivered).toBe(false);
    if (delivery.delivered) throw new Error("unreachable");
    expect(delivery.code).toBe("subagent-cannot-instruct");
  });

  it("refuses a subagent instructing a task that does not exist, without inventing a recipient", () => {
    const delivery = sendInstruction(TREE, {
      from: { role: "subagent", taskId: "auth-api" },
      to: "ghost",
      text: "hello",
    });
    expect(delivery.delivered).toBe(false);
    if (delivery.delivered) throw new Error("unreachable");
    expect(delivery.code).toBe("subagent-cannot-instruct");
  });

  it("refuses to deliver to a task that is not running", () => {
    for (const [to, state] of [
      ["auth-ui", "queued"],
      ["docs", "completed"],
    ] as const) {
      const delivery = sendInstruction(TREE, { from: { role: "foreground" }, to, text: "change of plan" });
      expect(delivery.delivered).toBe(false);
      if (delivery.delivered) throw new Error("unreachable");
      expect(delivery.code).toBe("recipient-not-running");
      expect(delivery.reason).toContain(state);
    }
  });

  it("refuses an unknown recipient instead of silently dropping the instruction", () => {
    const delivery = sendInstruction(TREE, { from: { role: "foreground" }, to: "ghost", text: "hello" });
    expect(delivery.delivered).toBe(false);
    if (delivery.delivered) throw new Error("unreachable");
    expect(delivery.code).toBe("unknown-recipient");
  });

  it("refuses an empty instruction rather than delivering a blank message", () => {
    const delivery = sendInstruction(TREE, { from: { role: "foreground" }, to: "auth", text: "   " });
    expect(delivery.delivered).toBe(false);
    if (delivery.delivered) throw new Error("unreachable");
    expect(delivery.code).toBe("empty-instruction");
  });
});
