/**
 * `src/agent/integration.ts` — PRD 09 §11's conflict detection and integration plan.
 *
 * The load-bearing property of this module is not "it finds conflicts"; it is **"it never reports a check
 * as clean that it did not run"**. So the honesty tests come first and are asserted against the verdict,
 * not merely against a description string: a report that skipped the generated-file check must be
 * `incomplete`, and a report with a conflict must be `conflicts` even when other checks were skipped.
 *
 * Everything here is plain data. There is no repository, no branch and no filesystem, which is what lets
 * "a single task touching a lockfile" and "two tasks overlapping one file" be stated as exact facts rather
 * than arranged by hand with real git.
 */

import { describe, expect, it } from "vitest";

import {
  conflictFreeVerdict,
  describeConflictReport,
  detectConflicts,
  planIntegration,
  type IntegrationCandidate,
  type IntegrationFacts,
} from "../src/agent/integration";
import { classifyResult, type SubagentResultInput } from "../src/agent/subagent-result";

/** A §10 result that is genuinely finished, so `isReadyToIntegrate` is true. */
function doneInput(taskId: string, changedFiles: readonly string[]): SubagentResultInput {
  return {
    taskId,
    summary: `${taskId} did its work.`,
    changedFiles,
    commits: [`${taskId}-commit`],
    tests: { executed: [`vitest run tests/${taskId}.test.ts`], passed: 4, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Squash onto main.",
  };
}

function candidate(
  taskId: string,
  changedFiles: readonly string[],
  overrides: Partial<IntegrationCandidate> = {},
): IntegrationCandidate {
  return {
    result: classifyResult(doneInput(taskId, changedFiles)),
    branch: `feat/${taskId}`,
    baseCommit: "base1",
    ...overrides,
  };
}

const HEAD = "head1";

/** The ordinary happy facts: two independent branches, ancestry measured, generated paths declared. */
function independentFacts(overrides: Partial<IntegrationFacts> = {}): IntegrationFacts {
  return {
    headCommit: HEAD,
    candidates: [
      candidate("alpha", ["src/a.ts"]),
      candidate("beta", ["src/b.ts"]),
    ],
    ancestorsOfHead: ["base1", "head1"],
    generatedPaths: ["bun.lock"],
    ...overrides,
  };
}

describe("§11.1: overlapping modified files", () => {
  it("names the file and both tasks once, not once per task", () => {
    const report = detectConflicts(
      independentFacts({
        candidates: [
          candidate("alpha", ["src/shared.ts", "src/a.ts"]),
          candidate("beta", ["src/shared.ts", "src/b.ts"]),
        ],
      }),
    );
    const overlaps = report.conflicts.filter((entry) => entry.kind === "overlapping-files");
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toEqual({ kind: "overlapping-files", file: "src/shared.ts", tasks: ["alpha", "beta"] });
  });

  it("reports each overlapping file separately when two tasks share several", () => {
    // A single "these two tasks overlap" line loses which files, and the reviewer needs the files.
    const report = detectConflicts(
      independentFacts({
        candidates: [
          candidate("alpha", ["src/one.ts", "src/two.ts"]),
          candidate("beta", ["src/two.ts", "src/one.ts"]),
        ],
      }),
    );
    const files = report.conflicts
      .filter((entry) => entry.kind === "overlapping-files")
      .map((entry) => (entry.kind === "overlapping-files" ? entry.file : ""));
    expect(files).toEqual(["src/one.ts", "src/two.ts"]);
  });

  it("does not report a task as overlapping itself when it lists a file twice", () => {
    const report = detectConflicts(
      independentFacts({
        candidates: [candidate("alpha", ["src/a.ts", "src/a.ts"]), candidate("beta", ["src/b.ts"])],
      }),
    );
    expect(report.conflicts.filter((entry) => entry.kind === "overlapping-files")).toEqual([]);
  });

  it("considers file overlap even for a result that is not completed", () => {
    // The overlap is a fact about the changes, not about their status. Gating detection on status would
    // make the report change shape when a status changes, and would hide a conflict until it was too late.
    const partial = classifyResult({
      ...doneInput("alpha", ["src/shared.ts"]),
      tests: { executed: [], passed: 0, failed: 0 },
    });
    expect(partial.status).toBe("partial");
    const report = detectConflicts(
      independentFacts({
        candidates: [{ ...candidate("alpha", []), result: partial }, candidate("beta", ["src/shared.ts"])],
      }),
    );
    expect(report.conflicts.filter((entry) => entry.kind === "overlapping-files")).toHaveLength(1);
  });
});

describe("§11.1: shared generated-file changes", () => {
  it("flags ONE task touching a generated file, because the collision is silent", () => {
    // The requirement: a single task and a lockfile already needs manual attention. Two branches that both
    // regenerate a lockfile can textually merge into a lockfile that resolves to the wrong tree, and neither
    // branch's tests see it.
    const report = detectConflicts(
      independentFacts({ candidates: [candidate("alpha", ["bun.lock"]), candidate("beta", ["src/b.ts"])] }),
    );
    const generated = report.conflicts.filter((entry) => entry.kind === "shared-generated-files");
    expect(generated).toEqual([{ kind: "shared-generated-files", file: "bun.lock", tasks: ["alpha"] }]);
    expect(describeConflictReport(report)).toContain("manual reconciliation");
  });

  it("flags two tasks touching a generated file as one entry naming both", () => {
    const report = detectConflicts(
      independentFacts({
        candidates: [candidate("alpha", ["bun.lock"]), candidate("beta", ["bun.lock"])],
      }),
    );
    const generated = report.conflicts.filter((entry) => entry.kind === "shared-generated-files");
    // Exactly one entry: reporting it a second time as an overlapping file would double the noise for the
    // same fact, and the generated kind is the more urgent one.
    expect(generated).toEqual([{ kind: "shared-generated-files", file: "bun.lock", tasks: ["alpha", "beta"] }]);
    expect(report.conflicts.filter((entry) => entry.kind === "overlapping-files")).toEqual([]);
  });

  it("reports the generated-file check as NOT PERFORMED when no paths were supplied", () => {
    // The distinction this whole module exists for. With no generated-path list the check cannot run, and the
    // verdict must not read as clean.
    const report = detectConflicts(independentFacts({ generatedPaths: undefined }));
    expect(report.notPerformed.map((entry) => entry.check)).toContain("shared-generated-files");
    expect(report.conflicts).toEqual([]);
    expect(conflictFreeVerdict(report)).toBe("incomplete");
    expect(describeConflictReport(report)).toContain("NOT performed");
    expect(describeConflictReport(report)).toContain("shared-generated-files");
  });

  it("does not claim a clean generated-file result when the caller supplied an empty list by mistake", () => {
    // An empty list is a claim ("this project has no generated files"), which is a different statement from a
    // missing one. Distinguishing them is what lets the caller tell "checked" from "not checked" — and it is
    // also why an empty list still counts as a performed check.
    const report = detectConflicts(independentFacts({ generatedPaths: [] }));
    expect(report.notPerformed.map((entry) => entry.check)).not.toContain("shared-generated-files");
    expect(report.conflicts.filter((entry) => entry.kind === "shared-generated-files")).toEqual([]);
  });
});

describe("§11.1: stale base commits", () => {
  it("marks a base that is an ancestor of the head as up to date", () => {
    const report = detectConflicts(independentFacts());
    expect(report.staleness.every((verdict) => verdict.kind === "up-to-date")).toBe(true);
    expect(report.conflicts.filter((entry) => entry.kind === "stale-base")).toEqual([]);
  });

  it("marks a base that is not an ancestor as stale, and names both commits", () => {
    const report = detectConflicts(
      independentFacts({
        headCommit: "head1",
        ancestorsOfHead: ["head1"],
        candidates: [candidate("alpha", ["src/a.ts"], { baseCommit: "other-branch-tip" })],
      }),
    );
    const stale = report.conflicts.filter((entry) => entry.kind === "stale-base");
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({ kind: "stale-base", taskId: "alpha", baseCommit: "other-branch-tip", headCommit: "head1" });
  });

  it("treats an unknown base commit as unknown, never as up to date", () => {
    // If this collapsed to "up to date", a worktree cut from a stale ref that nobody recorded would be
    // integrated as if current — the silent version of the bug.
    const report = detectConflicts(
      independentFacts({ candidates: [candidate("alpha", ["src/a.ts"], { baseCommit: null })] }),
    );
    expect(report.staleness).toHaveLength(1);
    expect(report.staleness[0]).toMatchObject({ kind: "unknown", taskId: "alpha", baseCommit: null });
    expect(report.conflicts.filter((entry) => entry.kind === "stale-base")).toEqual([]);
  });

  it("treats a known base with no ancestry measurement as unknown, not stale", () => {
    // The other half of the same rule: without ancestry there is no evidence the branch is behind, so
    // reporting it as stale would be an invented fact and would send the agent to rebase for nothing.
    const report = detectConflicts(
      independentFacts({ ancestorsOfHead: undefined, candidates: [candidate("alpha", ["src/a.ts"], { baseCommit: "base1" })] }),
    );
    expect(report.staleness[0]).toMatchObject({ kind: "unknown", baseCommit: "base1" });
    expect(report.conflicts.filter((entry) => entry.kind === "stale-base")).toEqual([]);
    expect(report.notPerformed.map((entry) => entry.check)).toContain("stale-base");
    expect(conflictFreeVerdict(report)).toBe("incomplete");
  });

  it("is up to date for a base equal to the head without needing an ancestry measurement", () => {
    // Equality is arithmetic, not a measurement: a commit is its own ancestor. Requiring the ancestry list
    // here would mark a just-branched task as unknown for no reason.
    const report = detectConflicts(
      independentFacts({
        ancestorsOfHead: undefined,
        candidates: [candidate("alpha", ["src/a.ts"], { baseCommit: HEAD })],
      }),
    );
    expect(report.staleness[0]).toMatchObject({ kind: "up-to-date", baseCommit: HEAD });
  });
});

describe("§11.1: the checks that are never claimed", () => {
  it("lists merge-conflicts and conflicting-commits as not performed, always", () => {
    // These need the blobs and the commit graph. File overlap is not a substitute, so they are reported as
    // skipped rather than approximated.
    const report = detectConflicts(independentFacts());
    const checks = report.notPerformed.map((entry) => entry.check);
    expect(checks).toContain("merge-conflicts");
    expect(checks).toContain("conflicting-commits");
  });
});

describe("§11.1: the verdict cannot be fooled by an empty conflict list", () => {
  it("is 'incomplete' when nothing was found but checks were skipped", () => {
    const report = detectConflicts(independentFacts({ generatedPaths: undefined, ancestorsOfHead: undefined }));
    expect(report.conflicts).toEqual([]);
    expect(conflictFreeVerdict(report)).toBe("incomplete");
  });

  it("is 'conflicts' when something was found, even though checks were also skipped", () => {
    // A real conflict already blocks a clean integration, so it outranks the incompleteness.
    const report = detectConflicts(
      independentFacts({
        generatedPaths: undefined,
        candidates: [candidate("alpha", ["src/x.ts"]), candidate("beta", ["src/x.ts"])],
      }),
    );
    expect(conflictFreeVerdict(report)).toBe("conflicts");
    expect(report.notPerformed.length).toBeGreaterThan(0);
  });

  it("is 'clean' only when nothing was found and nothing was skipped", () => {
    const report = detectConflicts(independentFacts());
    // merge-conflicts and conflicting-commits are always skipped, so "clean" is genuinely unreachable here.
    // Asserting that is the honest statement: this module never certifies a conflict-free integration.
    expect(report.conflicts).toEqual([]);
    expect(conflictFreeVerdict(report)).toBe("incomplete");
  });

  it("says so in prose rather than returning an empty string", () => {
    const report = detectConflicts(independentFacts());
    expect(describeConflictReport(report)).toContain("does not clear them");
  });
});

describe("§11.1: deterministic report order", () => {
  it("sorts overlapping files alphabetically regardless of input order", () => {
    const forward = detectConflicts(
      independentFacts({
        candidates: [candidate("alpha", ["src/z.ts", "src/a.ts"]), candidate("beta", ["src/a.ts", "src/z.ts"])],
      }),
    );
    const reversed = detectConflicts(
      independentFacts({
        candidates: [candidate("beta", ["src/z.ts", "src/a.ts"]), candidate("alpha", ["src/a.ts", "src/z.ts"])],
      }),
    );
    expect(forward.conflicts).toEqual(reversed.conflicts);
    expect(forward.conflicts.map((entry) => (entry.kind === "overlapping-files" ? entry.file : ""))).toEqual([
      "src/a.ts",
      "src/z.ts",
    ]);
  });

  it("sorts the staleness verdicts by task id regardless of input order", () => {
    // The verdict list is rendered next to the plan, so it has to read in the same order as the plan rather
    // than in whatever order the caller enumerated the candidates.
    const report = detectConflicts(
      independentFacts({
        candidates: [candidate("zeta", ["src/z.ts"]), candidate("alpha", ["src/a.ts"]), candidate("mike", ["src/m.ts"])],
      }),
    );
    expect(report.staleness.map((verdict) => verdict.taskId)).toEqual(["alpha", "mike", "zeta"]);
  });

  it("reports duplicate task ids as an input problem rather than silently merging them", () => {
    const report = detectConflicts(
      independentFacts({ candidates: [candidate("alpha", ["src/a.ts"]), candidate("alpha", ["src/b.ts"])] }),
    );
    expect(report.inputProblems).toHaveLength(1);
    expect(report.inputProblems[0]).toContain("alpha");
  });
});

describe("§11.2: independent branches are identified, not assumed", () => {
  it("lists exactly the tasks that share no file with any other candidate", () => {
    // This is §11.2's "prefer merging independent branches" as a fact rather than a preference. A task that
    // shares even one file is excluded, because "mostly independent" is not independent.
    const report = detectConflicts(
      independentFacts({
        candidates: [
          candidate("alpha", ["src/a.ts", "src/shared.ts"]),
          candidate("beta", ["src/shared.ts"]),
          candidate("gamma", ["src/g.ts"]),
        ],
      }),
    );
    expect(report.noFileOverlap).toEqual(["gamma"]);
  });

  it("is empty when every task overlaps another", () => {
    const report = detectConflicts(
      independentFacts({
        candidates: [candidate("alpha", ["src/shared.ts"]), candidate("beta", ["src/shared.ts"])],
      }),
    );
    expect(report.noFileOverlap).toEqual([]);
  });
});

describe("§11.2: the plan refuses to merge on completion alone", () => {
  it("plans no merge step at all when nothing is approved", () => {
    // The central refusal of §11.2: completion does not imply integration. Two completed results and no
    // approval must produce review and test steps and zero merges.
    const plan = planIntegration(independentFacts());
    expect(plan.steps.filter((step) => step.kind === "merge")).toEqual([]);
    expect(plan.awaitingApproval).toEqual(["alpha", "beta"]);
    expect(plan.steps.filter((step) => step.kind === "review-diff")).toHaveLength(2);
    expect(plan.steps.filter((step) => step.kind === "run-tests")).toHaveLength(2);
  });

  it("never emits a bare merge: every merge is preceded by a review and a test run for that task", () => {
    const plan = planIntegration(independentFacts({ approved: ["alpha", "beta"] }));
    const merges = plan.steps.flatMap((step, index) => (step.kind === "merge" ? [{ step, index }] : []));
    expect(merges).toHaveLength(2);
    for (const { step, index } of merges) {
      if (step.kind !== "merge") throw new Error("unreachable");
      const before = plan.steps.slice(0, index);
      expect(before.some((entry) => entry.kind === "review-diff" && entry.taskId === step.taskId)).toBe(true);
      expect(before.some((entry) => entry.kind === "run-tests" && entry.taskId === step.taskId)).toBe(true);
    }
  });

  it("ends with combined verification whenever anything merged", () => {
    const plan = planIntegration(independentFacts({ approved: ["alpha"] }));
    expect(plan.steps[plan.steps.length - 1]?.kind).toBe("verify-combined");
  });

  it("omits combined verification when nothing merged", () => {
    // A no-op step is a step people learn to skip; "verify the combined result" is meaningless when the tree
    // did not change.
    const plan = planIntegration(independentFacts());
    expect(plan.steps.some((step) => step.kind === "verify-combined")).toBe(false);
  });

  it("holds a result that is not completed and gives no place in the order", () => {
    const partial = classifyResult({ ...doneInput("beta", ["src/b.ts"]), tests: { executed: [], passed: 0, failed: 0 } });
    const plan = planIntegration(
      independentFacts({ candidates: [candidate("alpha", ["src/a.ts"]), { ...candidate("beta", []), result: partial }] }),
    );
    expect(plan.order.map((entry) => entry.taskId)).toEqual(["alpha"]);
    expect(plan.held.map((entry) => entry.taskId)).toEqual(["beta"]);
    expect(plan.held[0]?.status).toBe("partial");
    expect(plan.steps[0]?.kind).toBe("hold");
    // The hold carries an action, not just a status name.
    expect(plan.held[0]?.reasons.join(" ")).toContain("Check");
  });

  it("refuses to plan for every non-completed status, not just failed", () => {
    const cancelled = classifyResult({ ...doneInput("c", ["src/c.ts"]), cancelled: true });
    const blocked = classifyResult({ ...doneInput("d", ["src/d.ts"]), blockers: ["needs a decision"] });
    const plan = planIntegration(
      independentFacts({
        candidates: [
          { ...candidate("c", []), result: cancelled },
          { ...candidate("d", []), result: blocked },
        ],
        approved: ["c", "d"],
      }),
    );
    expect(plan.order).toEqual([]);
    expect(plan.held.map((entry) => entry.taskId)).toEqual(["c", "d"]);
    // Approving a task cannot override §10: approval is not evidence the work is finished.
    expect(plan.steps.filter((step) => step.kind === "merge")).toEqual([]);
  });
});

describe("§11.2: merge order is deterministic and explained", () => {
  it("puts the branch with fewest overlapping files first", () => {
    const plan = planIntegration(
      independentFacts({
        candidates: [
          candidate("alpha", ["src/a.ts", "src/shared.ts"]),
          candidate("beta", ["src/shared.ts"]),
          candidate("gamma", ["src/independent.ts"]),
        ],
      }),
    );
    // gamma touches nothing any other candidate touches; alpha and beta both touch src/shared.ts. beta has one
    // overlapping file, alpha has one too, so the tiebreak is the task id: alpha before beta.
    expect(plan.order.map((entry) => entry.taskId)).toEqual(["gamma", "alpha", "beta"]);
    expect(plan.order[0]?.reason).toContain("independently");
  });

  it("counts every overlapping file, not merely whether a task overlaps at all", () => {
    // Two tasks that both overlap is not enough to prove the count is used: here alpha overlaps on two files
    // and beta and zeta on one, so a count that collapsed to a boolean would order by task id and pass a
    // weaker test.
    const plan = planIntegration(
      independentFacts({
        candidates: [
          candidate("alpha", ["src/one.ts", "src/two.ts"]),
          candidate("beta", ["src/two.ts"]),
          candidate("zeta", ["src/one.ts"]),
        ],
      }),
    );
    expect(plan.order.map((entry) => entry.taskId)).toEqual(["beta", "zeta", "alpha"]);
  });

  it("is stable under a reversed candidate list", () => {    const facts = (order: "forward" | "reverse"): IntegrationFacts => {
      const list = [
        candidate("beta", ["src/shared.ts"]),
        candidate("alpha", ["src/shared.ts"]),
        candidate("gamma", ["src/x.ts"]),
      ];
      return independentFacts({ candidates: order === "forward" ? list : [...list].reverse() });
    };
    expect(planIntegration(facts("forward")).order).toEqual(planIntegration(facts("reverse")).order);
  });

  it("records which files a task shares with the tasks already merged before it", () => {
    const plan = planIntegration(
      independentFacts({
        candidates: [candidate("alpha", ["src/a.ts"]), candidate("beta", ["src/a.ts"])],
        approved: ["alpha", "beta"],
      }),
    );
    const beta = plan.order.find((entry) => entry.taskId === "beta");
    expect(beta?.overlappingWithEarlier).toEqual(["src/a.ts"]);
    // And the resolution step names the file, after the merge, for the task whose merge produced the clash.
    const resolve = plan.steps.find((step) => step.kind === "resolve-conflicts");
    expect(resolve).toMatchObject({ kind: "resolve-conflicts", taskId: "beta", files: ["src/a.ts"] });
    const mergeIndex = plan.steps.findIndex((step) => step.kind === "merge" && step.taskId === "beta");
    const resolveIndex = plan.steps.findIndex((step) => step.kind === "resolve-conflicts");
    expect(mergeIndex).toBeLessThan(resolveIndex);
  });

  it("adds a rebase step, before the merge, for a stale branch", () => {
    const plan = planIntegration(
      independentFacts({
        ancestorsOfHead: ["head1"],
        candidates: [candidate("alpha", ["src/a.ts"], { baseCommit: "old" })],
        approved: ["alpha"],
      }),
    );
    const rebase = plan.steps.findIndex((step) => step.kind === "rebase-before-merge");
    const merge = plan.steps.findIndex((step) => step.kind === "merge");
    expect(rebase).toBeGreaterThanOrEqual(0);
    expect(rebase).toBeLessThan(merge);
  });
});

describe("§11.2: shared generated files need manual attention in the plan", () => {
  it("adds a manual-attention step for a single task touching a generated file", () => {
    const plan = planIntegration(
      independentFacts({ candidates: [candidate("alpha", ["bun.lock"])], approved: ["alpha"] }),
    );
    const attention = plan.steps.filter((step) => step.kind === "manual-attention");
    expect(attention).toHaveLength(1);
    expect(attention[0]).toMatchObject({ kind: "manual-attention", taskId: "alpha", files: ["bun.lock"] });
  });

  it("puts manual attention BEFORE the merge", () => {
    // The decision belongs to whoever owns the file, and it has to be made before the conflicting copy exists.
    const plan = planIntegration(
      independentFacts({ candidates: [candidate("alpha", ["bun.lock"])], approved: ["alpha"] }),
    );
    const attention = plan.steps.findIndex((step) => step.kind === "manual-attention");
    const merge = plan.steps.findIndex((step) => step.kind === "merge");
    expect(attention).toBeLessThan(merge);
  });

  it("does not mention generated files as a problem when the check was not performed", () => {
    // The one place honesty must not flip: with no paths supplied, no manual-attention step exists, and the
    // summary must say the check was skipped rather than imply the file was fine.
    const plan = planIntegration(
      independentFacts({ candidates: [candidate("alpha", ["bun.lock"])], generatedPaths: undefined }),
    );
    expect(plan.steps.filter((step) => step.kind === "manual-attention")).toEqual([]);
    expect(plan.summary).toContain("shared-generated-files");
  });
});

describe("§11.2: the summary says what is outstanding", () => {
  it("states that completing does not integrate when approval is missing", () => {
    const plan = planIntegration(independentFacts());
    expect(plan.summary).toContain("Completing does not integrate");
    expect(plan.summary).toContain("alpha");
  });

  it("names the recommended order", () => {
    const plan = planIntegration(independentFacts());
    expect(plan.summary).toContain("alpha → beta");
  });

  it("says there is nothing to integrate when no result is completed", () => {
    const plan = planIntegration({ headCommit: HEAD, candidates: [], generatedPaths: [] });
    expect(plan.summary).toContain("nothing to integrate");
  });
});
