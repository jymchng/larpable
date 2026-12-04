/**
 * `src/agent/subagent-result.ts` — PRD 09 §10's structured result.
 *
 * The load-bearing test is the one the PRD states as a prohibition: **"A subagent must never report
 * success solely because its agent loop ended normally."** Everything else here is in service of making
 * that impossible to get wrong, so it is asserted first and hardest.
 */

import { describe, expect, it } from "vitest";

import {
  classifyResult,
  describeResult,
  integrationBlockers,
  isReadyToIntegrate,
  type SubagentResultInput,
} from "../src/agent/subagent-result";

/** A result that genuinely is finished, used as the base other cases modify. */
function done(overrides: Partial<SubagentResultInput> = {}): SubagentResultInput {
  return {
    taskId: "billing-ui",
    summary: "Added the invoice table.",
    changedFiles: ["src/ui/invoices.tsx"],
    commits: ["abc1234"],
    tests: { executed: ["vitest run tests/invoices.test.tsx"], passed: 12, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Squash onto main.",
    ...overrides,
  };
}

describe("§10: a loop ending is not success", () => {
  it("fails a result that produced nothing, however confident its summary", () => {
    // The prohibition, stated as a test. An agent whose loop ended without changing anything has not
    // completed anything, and the summary is not evidence.
    const result = classifyResult(
      done({
        summary: "Completed successfully. All work is done and verified.",
        changedFiles: [],
        commits: [],
        tests: { executed: ["vitest run"], passed: 40, failed: 0 },
      }),
    );
    expect(result.status).toBe("failed");
    expect(result.reasons[0]).toContain("loop ending is not evidence");
    expect(isReadyToIntegrate(result)).toBe(false);
  });

  it("ignores a self-reported happy summary entirely when deriving status", () => {
    // Two inputs differing only in prose must classify identically. If the summary influenced the
    // status, a confident sentence would be a way to launder an empty result.
    const success = classifyResult(done({ summary: "Everything is perfect.", changedFiles: [], commits: [] }));
    const failure = classifyResult(done({ summary: "It went badly.", changedFiles: [], commits: [] }));
    expect(success.status).toBe(failure.status);
  });
});

describe("§10: the statuses are distinguishable", () => {
  it("is completed only with evidence: something produced, tests executed, tests passing", () => {
    expect(classifyResult(done()).status).toBe("completed");
    expect(isReadyToIntegrate(classifyResult(done()))).toBe(true);
  });

  it("is cancelled when the parent cancelled, even if work was produced", () => {
    // Partial work from a cancelled run must not be presented as a partial success to integrate.
    const result = classifyResult(done({ cancelled: true }));
    expect(result.status).toBe("cancelled");
    expect(isReadyToIntegrate(result)).toBe(false);
  });

  it("is needs-intervention when a blocker remains, and names it", () => {
    const result = classifyResult(done({ blockers: ["The API response shape is ambiguous; the parent must choose."] }));
    expect(result.status).toBe("needs-intervention");
    expect(integrationBlockers(result)[0]).toContain("ambiguous");
  });

  it("is partial, not completed, when nothing was tested", () => {
    // "Files or commits were produced but no tests were executed" is §10's partial implementation.
    const result = classifyResult(done({ tests: { executed: [], passed: 0, failed: 0 } }));
    expect(result.status).toBe("partial");
    expect(result.reasons[0]).toContain("unverified");
  });

  it("is partial when any test failed, and says how many", () => {
    const result = classifyResult(done({ tests: { executed: ["vitest run"], passed: 9, failed: 3 } }));
    expect(result.status).toBe("partial");
    expect(result.reasons[0]).toContain("3 tests failed");
  });

  it("is partial when tests were executed but none passed", () => {
    // "Ran the test command" and "the tests passed" are different claims; a command that matched no
    // tests is not verification, and that is a real way a green-looking result is empty.
    const result = classifyResult(done({ tests: { executed: ["vitest run tests/typo.test.ts"], passed: 0, failed: 0 } }));
    expect(result.status).toBe("partial");
    expect(result.reasons[0]).toContain("matched no tests");
  });

  it("treats a changed file with no commit as produced work, because the parent can integrate a tree", () => {
    const result = classifyResult(done({ commits: [] }));
    expect(result.status).toBe("completed");
  });

  it("does not call a single changed file 'failed' for having no commit", () => {
    const result = classifyResult(done({ commits: [], changedFiles: ["src/a.ts"] }));
    expect(result.status).not.toBe("failed");
  });
});

describe("§10: precedence between the non-completed statuses", () => {
  it("prefers cancelled over everything, so a cancelled run is never read as a result", () => {
    const result = classifyResult(done({ cancelled: true, blockers: ["something"] }));
    expect(result.status).toBe("cancelled");
  });

  it("prefers needs-intervention over partial, because it names an action", () => {
    // Both conditions hold; intervention is the more useful message to the parent.
    const result = classifyResult(done({ blockers: ["pick a schema"], tests: { executed: [], passed: 0, failed: 0 } }));
    expect(result.status).toBe("needs-intervention");
  });

  it("distinguishes 'nothing produced with a blocker' from 'work produced with a blocker'", () => {
    const nothing = classifyResult(done({ changedFiles: [], commits: [], blockers: ["x"] }));
    const something = classifyResult(done({ blockers: ["x"] }));
    expect(nothing.reasons[0]).toContain("Nothing was produced");
    expect(something.reasons[0]).toContain("Work was produced");
  });
});

describe("integrationBlockers tells the parent what to do", () => {
  it("is empty for a completed result", () => {
    expect(integrationBlockers(classifyResult(done()))).toEqual([]);
  });

  it("phrases each item as an action, not an adjective", () => {
    // §11 makes the parent integrate deliberately; a list of adjectives does not tell it what to do.
    for (const result of [
      classifyResult(done({ cancelled: true })),
      classifyResult(done({ changedFiles: [], commits: [] })),
      classifyResult(done({ blockers: ["choose a schema"] })),
      classifyResult(done({ tests: { executed: [], passed: 0, failed: 0 } })),
    ]) {
      const blockers = integrationBlockers(result);
      expect(blockers.length).toBeGreaterThan(0);
      for (const blocker of blockers) {
        expect(blocker).toMatch(/^(Discard|Re-dispatch|Resolve|Check|Review)/);
      }
    }
  });
});

describe("describeResult", () => {
  it("names the task, the status and the evidence", () => {
    const text = describeResult(classifyResult(done()));
    expect(text).toContain("billing-ui");
    expect(text).toContain("completed");
    expect(text).toContain("1 file");
    expect(text).toContain("12 tests passed");
  });

  it("says 'nothing produced' rather than '0 files' for a failure", () => {
    // "0 files" reads like a small result; "nothing produced" reads like what it is.
    const text = describeResult(classifyResult(done({ changedFiles: [], commits: [] })));
    expect(text).toContain("nothing produced");
  });
});
