/**
 * The structured result a subagent returns, and what counts as a *finished* one (PRD 09 §10).
 *
 * ## The rule this module exists to enforce
 *
 * §10's last line is the whole point: **"A subagent must never report success solely because its agent
 * loop ended normally."** A loop ending is not evidence that anything was done. That distinction is
 * easy to lose in code, because the natural implementation is to `return { status: "completed" }` at the
 * end of the function — which is exactly the bug the sentence forbids.
 *
 * So the type does not let a caller assert `"completed"` on its own authority. `SubagentResult` carries
 * the *evidence* — files changed, commits, tests run — and `classifyResult` derives the status from it.
 * A caller can still lie by fabricating evidence, but it cannot claim completion while supplying none,
 * which is the failure mode that actually happens.
 *
 * ## Why the four statuses are four and not two
 *
 * §10 asks results to distinguish completed / partial / failed / needs-intervention. "Partial" is the one
 * that gets collapsed in practice: work that is half done is reported as done, and the foreground agent
 * then integrates a half-built change believing it is whole. `partial` is therefore derived from real
 * signals (some commits but blockers present, or no tests executed) rather than self-reported.
 */

/** §10's status vocabulary, plus the case the PRD names in prose but not in its union. */
export type SubagentStatus =
  | "completed"
  | "partial"
  | "failed"
  /** Work that cannot proceed without the parent deciding something. */
  | "needs-intervention"
  | "cancelled";

/** What the tests actually did. Counts are required so "no tests" is distinguishable from "0 failed". */
export interface SubagentTestReport {
  /** The commands or suites that were executed, as the subagent ran them. */
  executed: readonly string[];
  passed: number;
  failed: number;
}

/** The raw material a subagent reports. Note: no `status` field — that is derived, not claimed. */
export interface SubagentResultInput {
  taskId: string;
  /** What the subagent believes it did, in its own words. Never used to derive status. */
  summary: string;
  changedFiles: readonly string[];
  commits: readonly string[];
  tests: SubagentTestReport;
  /** Things it learned that the parent should know. */
  findings: readonly string[];
  /** What stopped it. Non-empty means the work is not finished, whatever else is true. */
  blockers: readonly string[];
  /** How the parent should integrate this, if it should. */
  suggestedIntegration: string;
  /** Set when the parent cancelled the run, so `cancelled` is never inferred from silence. */
  cancelled?: boolean;
}

/** A validated result: the input plus the status derived from it, and the reasons for that status. */
export interface SubagentResult extends SubagentResultInput {
  status: SubagentStatus;
  /** One sentence per reason the status is not `completed`, so the parent can act on it. */
  reasons: readonly string[];
}

/**
 * Derive the status from the evidence, in precedence order.
 *
 * The order matters and is the design:
 *
 * 1. **cancelled** wins outright — a cancelled run's partial work is not a partial success to integrate.
 * 2. **needs-intervention** next — if the subagent says it is blocked on a decision, that is more useful
 *    to the parent than "partial", because it names an action.
 * 3. **failed** when nothing was produced: no commits and no changed files. The loop ending is not
 *    evidence, so an empty result is a failure even if the summary says it went well.
 * 4. **partial** when something was produced but the work is not trustworthy as finished: blockers
 *    remain, or no tests were executed. §10's "partial implementation" and "work requiring
 *    parent-agent intervention" are different things; this is the former.
 * 5. **completed** only when there is something to integrate *and* nothing says otherwise.
 */
export function classifyResult(input: SubagentResultInput): SubagentResult {
  const reasons: string[] = [];
  const produced = input.commits.length > 0 || input.changedFiles.length > 0;

  if (input.cancelled === true) {
    return { ...input, status: "cancelled", reasons: ["The run was cancelled, so its work is not offered for integration."] };
  }

  if (input.blockers.length > 0) {
    // A blocker is a question for the parent, which makes it intervention rather than a partial result:
    // integrating partial work and then discovering the blocker wastes the parent's review.
    if (!produced) reasons.push("Nothing was produced and a blocker remains.");
    else reasons.push(`Work was produced but a blocker remains: ${input.blockers[0] ?? ""}`);
    return { ...input, status: "needs-intervention", reasons };
  }

  if (!produced) {
    // §10's exact prohibition. An agent loop that ended normally having changed nothing has not
    // completed anything, however confident its summary.
    reasons.push("No commits and no changed files were reported, so the loop ending is not evidence of work.");
    return { ...input, status: "failed", reasons };
  }

  if (input.tests.executed.length === 0) {
    // Produced work, verified by nothing. Not a success: §10 wants tests as evidence, and the whole
    // point of a structured result is that the parent can see what backs the claim.
    reasons.push("Files or commits were produced but no tests were executed, so the work is unverified.");
    return { ...input, status: "partial", reasons };
  }

  if (input.tests.failed > 0) {
    reasons.push(`${String(input.tests.failed)} test${input.tests.failed === 1 ? "" : "s"} failed.`);
    return { ...input, status: "partial", reasons };
  }

  if (input.tests.passed === 0) {
    // "Ran the test command" and "the tests passed" are different claims. A suite reporting zero passes
    // means the command matched nothing, which is not verification.
    reasons.push("Tests were executed but none passed, so the run may have matched no tests at all.");
    return { ...input, status: "partial", reasons };
  }

  return { ...input, status: "completed", reasons: [] };
}

/** True when the parent should integrate this without further work. The one question callers ask. */
export function isReadyToIntegrate(result: SubagentResult): boolean {
  return result.status === "completed";
}

/**
 * What the parent must do before integrating, or an empty list when nothing is outstanding.
 *
 * Deliberately phrases each item as an action, because the parent's job (§11) is to integrate
 * *deliberately* and a list of adjectives does not tell it what to do.
 */
export function integrationBlockers(result: SubagentResult): readonly string[] {
  switch (result.status) {
    case "completed":
      return [];
    case "cancelled":
      return ["Discard the run's partial work, or re-dispatch the task."];
    case "failed":
      return ["Re-dispatch, or do the work in the foreground."];
    case "needs-intervention":
      return [...result.blockers.map((blocker) => `Resolve: ${blocker}`)];
    case "partial":
      return result.reasons.length > 0 ? [...result.reasons.map((reason) => `Check: ${reason}`)] : ["Review before integrating."];
  }
}

/** One line for a task list: `billing-ui — partial: 2 files, 1 test failed`. */
export function describeResult(result: SubagentResult): string {
  const evidence =
    result.status === "failed"
      ? "nothing produced"
      : `${String(result.changedFiles.length)} file${result.changedFiles.length === 1 ? "" : "s"}, ` +
        `${String(result.tests.passed)} test${result.tests.passed === 1 ? "" : "s"} passed`;
  const why = result.reasons.length === 0 ? "" : ` — ${result.reasons[0] ?? ""}`;
  return `${result.taskId} — ${result.status}: ${evidence}${why}`;
}
