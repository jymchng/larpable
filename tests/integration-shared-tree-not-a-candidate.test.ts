/**
 * A result with no branch is **not an integration candidate** (PRD 09 §8, §11, §16).
 *
 * Measured defect, 2026-12-05: delegation in a workspace that is not a git repository now degrades honestly
 * — the task runs in the shared tree and says so — and such a task produces a perfectly ordinary result
 * (changed files, commits, a passing test run) with no branch of its own. `review_integration` planned it as
 * a normal candidate whose branch was the empty string and then emitted steps like
 *
 *     review the diff on branch
 *     re-run the suite the result reports (1 passed), on the branch as it is now
 *
 * which cannot be carried out and which reads as if the work were isolated and reviewed. Its commits are
 * already on the branch the user is on, so "merging" it is meaningless.
 *
 * Two claims are proved here, and they pull in opposite directions — that is why both are here:
 *
 *   1. **Excluded** — a branchless result is not a candidate, and no step mentions it as one.
 *   2. **Not then silently dropped** — it is still reported, with the reason it cannot be planned, because
 *      work vanishing from a review is the "silently lost work" §16 forbids.
 */

import { describe, expect, it } from "vitest";

import { reviewIntegrationTool } from "../src/agent/tools/integration";
import type { IntegrationPort } from "../src/agent/tools/integration";
import type { SubagentHost } from "../src/agent/subagent-host";
import type { SubagentResult } from "../src/agent/subagent-result";

function result(taskId: string): SubagentResult {
  return {
    taskId,
    summary: "wrote the file",
    changedFiles: ["src/a.ts", "src/b.ts"],
    commits: ["c1"],
    tests: { passed: 3, failed: 0, executed: ["bun test"] },
    findings: [],
    blockers: [],
    suggestedIntegration: "merge",
    status: "completed",
    reasons: [],
  };
}

/** A host with one result per task and a branch mapping that omits the shared-tree task. */
function host(tasks: readonly { id: string; result: SubagentResult | null }[], branches: Record<string, string>): SubagentHost {
  return {
    tree: () => tasks.map((task) => ({ id: task.id, result: task.result })),
    branches: () => new Map(Object.entries(branches)),
  } as unknown as SubagentHost;
}

function port(node: SubagentHost): IntegrationPort {
  return {
    host: node,
    facts: async (taskIds) => ({
      headCommit: "a".repeat(40),
      candidates: [],
      ...(taskIds.length === 0 ? {} : {}),
    }),
  };
}

/** Run the tool and return its text content, which is what the model actually reads. */
async function run(
  tasks: readonly { id: string; result: SubagentResult | null }[],
  branches: Record<string, string>,
): Promise<string> {
  const tool = reviewIntegrationTool(port(host(tasks, branches)));
  const output = await tool.run({}, {} as never);
  return output.content;
}

describe("a shared-tree result is not an integration candidate", () => {
  it("plans no steps and no order entry for it", async () => {
    const tool = reviewIntegrationTool(port(host([{ id: "t1", result: result("t1") }], {})));
    const output = await tool.run({}, {} as never);
    const plan = (output.data as { plan: { steps: { taskId: string }[]; order: { taskId: string; branch: string }[] } }).plan;

    // The structured assertions, because the prose alone is ambiguous: with the defect present the text reads
    // "review the diff on  for t1" (an empty branch renders as nothing) and "1. t1 ()" in the order list.
    // Asserting on the plan is what makes the empty branch impossible to miss.
    expect(plan.steps).toEqual([]);
    expect(plan.order).toEqual([]);
  });

  it("emits none of the steps that an empty branch made nonsensical", async () => {
    const text = await run([{ id: "t1", result: result("t1") }], {});

    // The literal strings produced when the exclusion is removed — measured, not guessed. Both are phrased
    // about a branch that does not exist, which is why a reader would take the work for isolated and reviewed.
    expect(text).not.toContain("review the diff on");
    expect(text).not.toContain("on the branch as it is now");
    // The positive control: the tool still names the task, so these are not passing on empty output.
    expect(text).toContain("t1");
  });

  it("says it has no branch to merge, and where the work actually is", async () => {
    const text = await run([{ id: "t1", result: result("t1") }], {});

    expect(text).toContain("no branch to merge");
    expect(text).toContain("already in the tree you are on");
    // The count is the evidence a reviewer needs to look at the right thing.
    expect(text).toContain("2 file(s) changed");
    // §8's real consequence, said out loud rather than left for the reader to infer.
    expect(text).toContain("may have edited the same files");
  });

  it("reports it in the payload too, so a caller is not left parsing prose", async () => {
    const tool = reviewIntegrationTool(port(host([{ id: "t1", result: result("t1") }], {})));
    const output = await tool.run({}, {} as never);
    expect(output.data).toMatchObject({ sharedTree: ["t1"] });
  });

  it("does NOT treat a partial branchless result as shared-tree work", async () => {
    // The distinction that a first version of this fix got wrong: a partial result without a branch is not
    // "already in your tree", it is a result §10 forbids integrating — and its reasons are the most useful
    // thing in the review. Excluding it as shared-tree work swallowed them.
    const partial = { ...result("t1"), status: "partial" as const, reasons: ["One test failed."] };
    const tool = reviewIntegrationTool(port(host([{ id: "t1", result: partial }], {})));
    const output = await tool.run({ approved: ["t1"] }, {} as never);

    expect(output.content).toContain("Held");
    expect(output.content).toContain("One test failed.");
    expect(output.content).not.toContain("no branch to merge");
    // The control for the payload too: it is not listed as shared-tree work either.
    expect(output.data).toMatchObject({ sharedTree: [] });
  });

  it("still plans a task that does have a branch, so the exclusion is specific", async () => {
    const text = await run([{ id: "t1", result: result("t1") }], { t1: "agent/t1-x" });

    // The control for every assertion above: the same result, with a branch, is planned — and its branch
    // name appears, which is what made the empty-branch case obviously broken.
    expect(text).toContain("agent/t1-x");
    expect(text).not.toContain("no branch to merge");
  });

  it("separates the two kinds when both are present", async () => {
    const text = await run(
      [
        { id: "t1", result: result("t1") },
        { id: "t2", result: result("t2") },
      ],
      { t2: "agent/t2-x" },
    );

    // One of each: t2 is planned on its branch, t1 is reported as shared. A test with only one kind cannot
    // tell "excluded correctly" from "excluded everything".
    expect(text).toContain("agent/t2-x");
    expect(text).toContain("no branch to merge");
    expect(text).toMatch(/no branch to merge[^\n]*t1/);
  });
});
