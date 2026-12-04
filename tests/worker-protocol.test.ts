/**
 * `src/agent/worker-protocol.ts` — PRD 09 §6 (Web Worker isolation).
 *
 * The rules worth testing are the ones §6 states as prohibitions, because those are the ones a plausible
 * implementation gets wrong: "do not assume a Web Worker provides durable execution", "prevent duplicate
 * task execution", "all messages must be typed and validated".
 */

import { describe, expect, it } from "vitest";

import {
  MAX_EVENT_TEXT,
  WorkerPool,
  cancelCommand,
  explainWorkerEvent,
  instructionCommand,
  parseWorkerEvent,
  startCommand,
} from "../src/agent/worker-protocol";
import type { SubagentResult } from "../src/agent/subagent-result";

/** A minimally shaped result, since the pool only checks the shape. */
function result(taskId: string): SubagentResult {
  return {
    taskId,
    summary: "s",
    changedFiles: [],
    commits: [],
    tests: { executed: [], passed: 0, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "",
    status: "completed",
    reasons: [],
  };
}

describe("§6.2: messages are typed and validated", () => {
  it("accepts each documented event", () => {
    expect(parseWorkerEvent({ type: "STARTED", taskId: "a" })).toEqual({ type: "STARTED", taskId: "a" });
    expect(parseWorkerEvent({ type: "PROGRESS", taskId: "a", message: "working" })).toEqual({
      type: "PROGRESS",
      taskId: "a",
      message: "working",
    });
    expect(parseWorkerEvent({ type: "TOOL_CALL", taskId: "a", event: { name: "read", summary: "src/a" } })).toEqual({
      type: "TOOL_CALL",
      taskId: "a",
      event: { name: "read", summary: "src/a" },
    });
    expect(parseWorkerEvent({ type: "FAILED", taskId: "a", error: { message: "boom" } })).toEqual({
      type: "FAILED",
      taskId: "a",
      error: { message: "boom" },
    });
  });

  it("drops a message with no task id rather than attributing it to some task", () => {
    // The alternative — defaulting to "" and matching the first task — silently attaches one task's
    // progress to another, and nothing downstream can tell.
    expect(explainWorkerEvent({ type: "PROGRESS", message: "x" })).toEqual({
      event: null,
      rejection: "missing-task-id",
    });
    expect(explainWorkerEvent({ type: "PROGRESS", taskId: "", message: "x" }).rejection).toBe("missing-task-id");
  });

  it("drops an unknown type", () => {
    expect(explainWorkerEvent({ type: "SOMETHING_ELSE", taskId: "a" }).rejection).toBe("unknown-type");
  });

  it("drops a non-object", () => {
    for (const raw of [null, "text", 42, undefined]) {
      expect(parseWorkerEvent(raw)).toBeNull();
    }
  });

  it("drops a COMPLETED with no usable result", () => {
    // Otherwise the pool records a finished task with nothing to integrate.
    expect(explainWorkerEvent({ type: "COMPLETED", taskId: "a" }).rejection).toBe("malformed-result");
    expect(explainWorkerEvent({ type: "COMPLETED", taskId: "a", result: { nope: true } }).rejection).toBe(
      "malformed-result",
    );
  });

  it("enforces the bounded payload rule, because a reference is short", () => {
    // §6.2: "avoid passing large file contents ... use references and bounded payloads". A 200 kB
    // progress message is a file being streamed through the worker boundary.
    const huge = "x".repeat(MAX_EVENT_TEXT + 1);
    expect(explainWorkerEvent({ type: "PROGRESS", taskId: "a", message: huge }).rejection).toBe("payload-too-large");

    const atLimit = "x".repeat(MAX_EVENT_TEXT);
    expect(parseWorkerEvent({ type: "PROGRESS", taskId: "a", message: atLimit })).not.toBeNull();
  });

  it("bounds a failure message rather than letting an error blob through", () => {
    const event = parseWorkerEvent({ type: "FAILED", taskId: "a", error: { message: "y".repeat(10_000) } });
    expect(event?.type).toBe("FAILED");
    if (event?.type === "FAILED") expect(event.error.message.length).toBe(MAX_EVENT_TEXT);
  });
});

describe("§6.3: the pool reuses, terminates and never doubles up", () => {
  it("reuses an idle worker rather than requiring a new one", () => {
    const pool = new WorkerPool();
    pool.add("w1");
    expect(pool.assign("t1")).toEqual({ ok: true, workerId: "w1" });
    pool.settle("t1", "completed");
    // The freed worker takes the next task: §6.3 "reuse idle workers where appropriate".
    expect(pool.assign("t2")).toEqual({ ok: true, workerId: "w1" });
  });

  it("refuses to run one task on two workers", () => {
    // Duplicated work is not just wasted: both copies finish and race to write the same files.
    const pool = new WorkerPool();
    pool.add("w1");
    pool.add("w2");
    pool.assign("t1", "w1");
    expect(pool.assign("t1", "w2")).toEqual({ ok: false, refusal: "task-already-active" });
  });

  it("refuses to restart a settled task", () => {
    const pool = new WorkerPool();
    pool.add("w1");
    pool.assign("t1", "w1");
    pool.settle("t1", "completed");
    expect(pool.assign("t1", "w1")).toEqual({ ok: false, refusal: "task-already-settled" });
  });

  it("refuses when there is no idle worker, rather than silently queueing forever", () => {
    const pool = new WorkerPool();
    pool.add("w1");
    pool.assign("t1", "w1");
    expect(pool.assign("t2")).toEqual({ ok: false, refusal: "no-idle-worker" });
  });
});

describe("§6.3: a worker crash is 'unknown', not 'failed'", () => {
  it("marks the task unknown and frees the worker", () => {
    // "failed" invites a re-run that duplicates a side effect: the worker may have written its result and
    // died before posting COMPLETED. "unknown" is the only state that asserts nothing unmeasured.
    const pool = new WorkerPool();
    pool.add("w1");
    pool.assign("t1", "w1");

    expect(pool.crash("w1")).toBe("t1");
    expect(pool.stateOf("t1")).toBe("unknown");
    expect(pool.idleWorkers()).toEqual([]);
    expect(pool.workerFor("t1")).toBeNull();
  });

  it("is a no-op for a worker it never had", () => {
    const pool = new WorkerPool();
    expect(pool.crash("nope")).toBeNull();
  });
});

describe("§6.3: reconcile against the authoritative state, not against silence", () => {
  it("demotes every 'running' task after a refresh, because the set is empty", () => {
    // This is the browser-refresh case. Nothing told the pool anything; the threads are simply gone. An
    // optimistic pool keeps them "running" and the orchestrator never reaps or re-queues them.
    const pool = new WorkerPool();
    pool.add("w1");
    pool.add("w2");
    pool.assign("t1", "w1");
    pool.assign("t2", "w2");

    const demoted = pool.reconcile(new Set());
    expect([...demoted].sort()).toEqual(["t1", "t2"]);
    expect(pool.stateOf("t1")).toBe("unknown");
    // And the workers are freed, so their slots are not pinned to work that no longer exists.
    expect(pool.idleWorkers()).toHaveLength(2);
  });

  it("keeps tasks the orchestrator can prove are still executing", () => {
    const pool = new WorkerPool();
    pool.add("w1");
    pool.add("w2");
    pool.assign("t1", "w1");
    pool.assign("t2", "w2");

    const demoted = pool.reconcile(new Set(["t1"]));
    expect(demoted).toEqual(["t2"]);
    expect(pool.stateOf("t1")).toBe("running");
    expect(pool.stateOf("t2")).toBe("unknown");
  });

  it("never resurrects a settled task", () => {
    // reconcile must only demote things that claimed to be in flight; a completed task whose result the
    // parent already integrated must not become "unknown".
    const pool = new WorkerPool();
    pool.add("w1");
    pool.assign("t1", "w1");
    pool.settle("t1", "completed");

    expect(pool.reconcile(new Set())).toEqual([]);
    expect(pool.stateOf("t1")).toBe("completed");
  });

  it("reports what it demoted, so the user is not left with an unexplained spinner", () => {
    const pool = new WorkerPool();
    pool.add("w1");
    pool.assign("t1", "w1");
    expect(pool.reconcile(new Set())).not.toEqual([]);
  });
});

describe("commands are built, not hand-written", () => {
  it("builds the three §6.2 commands", () => {
    expect(startCommand({ id: "t1", prompt: "do it" })).toEqual({
      type: "START",
      task: { id: "t1", prompt: "do it" },
    });
    expect(instructionCommand("t1", "focus on tests")).toEqual({
      type: "INSTRUCTION",
      taskId: "t1",
      instruction: "focus on tests",
    });
    expect(cancelCommand("t1")).toEqual({ type: "CANCEL", taskId: "t1" });
  });

  it("bounds an instruction, so a huge one cannot be pushed into a worker", () => {
    const command = instructionCommand("t1", "z".repeat(MAX_EVENT_TEXT + 50));
    expect(command.type).toBe("INSTRUCTION");
    if (command.type === "INSTRUCTION") expect(command.instruction.length).toBe(MAX_EVENT_TEXT);
  });
});

describe("the event carries a result the parent can integrate", () => {
  it("passes a COMPLETED result through unchanged", () => {
    const payload = result("t1");
    const event = parseWorkerEvent({ type: "COMPLETED", taskId: "t1", result: payload });
    expect(event?.type).toBe("COMPLETED");
    if (event?.type === "COMPLETED") expect(event.result.taskId).toBe("t1");
  });
});
