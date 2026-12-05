/**
 * What `spawn_subagent` and `list_subagents` say about a task that failed.
 *
 * Written after a real run showed this in the transcript:
 *
 * ```
 * - review-main-ts: failed (no result yet)
 * ```
 *
 * That sentence is a lie. The task had *settled* — it failed — and `result` was null because a
 * FAILED event records its reason in `lastProblem`, not in a `SubagentResult` (see `task-registry.ts`,
 * the `else` branch that sets `status: "failed"`). Telling a model "no result yet" about a settled
 * task invites exactly the wrong next move: wait, and poll. So the test asserts the reason appears
 * and the "go and wait" implication does not.
 *
 * The second half is the distinction that must survive the fix: a task that is genuinely still
 * running *should* say "no result yet" and point at `list_subagents`. A fix that made every
 * result-less task look final would be the same bug pointing the other way.
 */

import { describe, expect, it } from "vitest";

import { describeSettlement } from "../src/agent/tools/subagents";
import type { RegistryTask, RegistryStatus } from "../src/agent/task-registry";

function task(overrides: Partial<RegistryTask> & { status: RegistryStatus }): RegistryTask {
  return {
    id: "t1",
    parentId: null,
    title: "A task",
    prompt: "do the thing",
    result: null,
    lastProblem: null,
    ...overrides,
  } as RegistryTask;
}

describe("describeSettlement: a settled task with no result", () => {
  it("reports the recorded reason instead of claiming there is no result yet", () => {
    const settled = task({ status: "failed", lastProblem: "The worker exited with code 1." });
    const { content } = describeSettlement([settled], ["t1"]);

    // The reason the registry actually recorded is the whole point.
    expect(content).toContain("The worker exited with code 1.");
    expect(content).toContain("failed without a result");
    // The bug being fixed: this exact phrase must not be used about a task that has settled.
    expect(content).not.toContain("no result yet");
    // And the model must not be sent to wait for something that will never arrive.
    expect(content).not.toMatch(/Use list_subagents to check on them/);
    expect(content).toContain("nothing to wait for");
  });

  it("says so plainly when the registry recorded no reason", () => {
    const { content } = describeSettlement([task({ status: "failed" })], ["t1"]);
    expect(content).toContain("The registry recorded no reason.");
    expect(content).not.toContain("no result yet");
  });

  it("treats a cancelled task the same way, because it is just as settled", () => {
    const { content } = describeSettlement(
      [task({ status: "cancelled", lastProblem: "The run had been cancelled; the failure is its consequence." })],
      ["t1"],
    );
    expect(content).toContain("cancelled without a result");
    expect(content).not.toContain("no result yet");
  });

  it("still says 'no result yet' for a task that is genuinely still running", () => {
    const { content } = describeSettlement([task({ status: "running" })], ["t1"]);
    expect(content).toContain("no result yet");
    expect(content).toContain("Use list_subagents");
  });

  it("still says 'no result yet' for a queued task", () => {
    const { content } = describeSettlement([task({ status: "queued" })], ["t1"]);
    expect(content).toContain("no result yet");
  });
});
