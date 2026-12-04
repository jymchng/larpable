/**
 * `review_integration` is *offered* when the session builds a host (PRD 09 §11, §4).
 *
 * The tool, the plan and the port all existed and were tested, and the app still never built the port — so
 * the foreground agent could not review anything and merged subagent branches blind. "Implemented" and
 * "reachable" are different claims and only this file makes the second one.
 *
 * Two things are proved here, and they need different evidence:
 *
 *   1. **Reachability** — a session built from ordinary options ends up with `review_integration` in its tool
 *      set, and a session with delegation off does not.
 *   2. **Honest facts** — the probe the session installs reports a git read that failed as *absent*, never as
 *      empty or as zero, because §11 turns absence into "not performed" and an empty list into a claim.
 */

import { describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { createAgentSession } from "../src/agent/session";
import type { GitPort, GitResult } from "../src/agent/worktree";
import { environmentIntegrationProbe } from "../src/agent/subagent-runner";
import type { SubagentHost } from "../src/agent/subagent-host";
import type { SubagentResult } from "../src/agent/subagent-result";

/** A git port that answers from a table, and throws for anything the test did not script. */
function fakeGit(answers: Record<string, GitResult>): GitPort & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    async run(args) {
      calls.push([...args]);
      const key = args.join(" ");
      const answer = answers[key];
      if (answer === undefined) return { code: 1, stdout: "", stderr: `unscripted: ${key}` };
      return answer;
    },
  };
}

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: "" });
const failed: GitResult = { code: 128, stdout: "", stderr: "not a git repository" };

function result(taskId: string): SubagentResult {
  return {
    taskId,
    summary: "did the thing",
    changedFiles: ["src/a.ts"],
    commits: ["c1"],
    tests: { passed: 3, failed: 0, executed: ["bun test"] },
    findings: [],
    blockers: [],
    suggestedIntegration: "merge",
    status: "completed",
    reasons: [],
  };
}

/** The narrowest host the probe uses, so the test states exactly which calls it depends on. */
function fakeHost(input: {
  tasks?: { id: string; result: SubagentResult | null }[];
  branches?: Record<string, string>;
}): SubagentHost {
  const tasks = input.tasks ?? [];
  return {
    tree: () => tasks.map((task) => ({ id: task.id, result: task.result })),
    branches: () => new Map(Object.entries(input.branches ?? {})),
  } as unknown as SubagentHost;
}

describe("the session offers review_integration", () => {
  it("includes it when the session built a host", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      // Explicit: an omitted `delegation` builds no host (see `AgentSessionOptions.delegation`). The app
      // always passes this, via `subagentDelegationFor`, which is what makes delegation on by default for a
      // user who has not switched it off in Settings.
      delegation: {},
    });

    // The assertion that would have failed before the probe was wired: no integration port meant no tool.
    expect(session.tools.map((tool) => tool.definition.name)).toContain("review_integration");
    expect(session.tools.map((tool) => tool.definition.name)).toContain("spawn_subagent");
  });

  it("builds no host, and offers neither tool, when delegation is omitted", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
    });

    // Pins the real default, which a comment in `session.ts` used to describe incorrectly as "on".
    expect(session.subagents).toBeNull();
    expect(session.tools.map((tool) => tool.definition.name)).not.toContain("spawn_subagent");
    expect(session.tools.map((tool) => tool.definition.name)).not.toContain("review_integration");
  });

  it("does not offer it when delegation is off", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: null,
    });

    // §15: turning delegation off must remove the review too — there is nothing to review, and offering a
    // tool that can only ever return an empty plan invites the model to report "clean" from nothing.
    expect(session.tools.map((tool) => tool.definition.name)).not.toContain("review_integration");
  });
});

describe("environmentIntegrationProbe", () => {
  it("reports a failed head read as null, not as an empty plan", async () => {
    const probe = environmentIntegrationProbe({
      git: fakeGit({}),
      parentRoot: "/workspace",
      host: fakeHost({}),
      baseCommitOf: () => null,
    });

    // Null is the port's own word for "cannot read the repository at all"; the tool turns it into a
    // refusal. An empty object would instead become a plan with no candidates and no checks.
    expect(await probe([])).toBeNull();
  });

  it("leaves ancestors absent, not empty, when the rev-list read fails", async () => {
    const git = fakeGit({
      "rev-parse HEAD": ok("abc1234\n"),
      "rev-list abc1234": failed,
    });
    const probe = environmentIntegrationProbe({ git, parentRoot: "/workspace", host: fakeHost({}), baseCommitOf: () => null });

    const facts = await probe([]);
    expect(facts).not.toBeNull();
    expect(facts!.headCommit).toBe("abc1234");
    // The distinction §11 rests on: an empty array claims the head has no ancestors, which is only true of
    // the root commit. Absent means "nobody looked", which becomes a not-performed check.
    expect("ancestorsOfHead" in facts!).toBe(false);
  });

  it("lists ancestors when the read succeeds", async () => {
    const git = fakeGit({
      "rev-parse HEAD": ok("abc1234\n"),
      "rev-list abc1234": ok("abc1234\ndef4567\n"),
    });
    const probe = environmentIntegrationProbe({ git, parentRoot: "/workspace", host: fakeHost({}), baseCommitOf: () => null });

    expect((await probe([]))!.ancestorsOfHead).toEqual(["abc1234", "def4567"]);
  });

  it("includes only candidates that have both a result and a branch", async () => {
    const git = fakeGit({
      "rev-parse HEAD": ok("abc1234\n"),
      "rev-list abc1234": ok("abc1234\n"),
    });
    const host = fakeHost({
      tasks: [
        { id: "with-both", result: result("with-both") },
        // No result yet: a running task has no branch to review, and inventing one would put a task the
        // model never finished into an integration plan.
        { id: "no-result", result: null },
        // In the tree with a finished result, and deliberately absent from `branches` below: the third
        // mutation attempt survived because this task was missing from the tree, so the *task* lookup
        // rejected it and the branch guard was never reached.
        { id: "orphan", result: result("orphan") },
      ],
      // Both from-one-side cases get the *other* attribute, so each guard is exercised on its own. The first
      // version of this test let each guard mask the other: `no-result` had no branch either, so deleting
      // the result check changed nothing, and deleting the branch check was hidden by the result check. Two
      // mutations survived and this is the fix.
      branches: {
        "with-both": "agent/with-both-x",
        // A branch with no result: the run has not finished, or ended without reporting one.
        "no-result": "agent/no-result-x",
        // `orphan` is deliberately NOT here: a result with no branch — it produced one but committed nothing.
      },
    });
    const probe = environmentIntegrationProbe({ git, parentRoot: "/workspace", host, baseCommitOf: (id) => `base-${id}` });

    const facts = await probe(["with-both", "no-result", "orphan"]);
    expect(facts!.candidates.map((candidate) => candidate.branch)).toEqual(["agent/with-both-x"]);
    expect(facts!.candidates[0]!.baseCommit).toBe("base-with-both");
  });

  it("carries generatedPaths only when the caller supplied them", async () => {
    const git = fakeGit({
      "rev-parse HEAD": ok("abc1234\n"),
      "rev-list abc1234": ok("abc1234\n"),
    });
    const host = fakeHost({});

    const without = await environmentIntegrationProbe({ git, parentRoot: "/w", host, baseCommitOf: () => null })([]);
    // Absent, so the overlapping-generated-file check is reported as not performed rather than as clean.
    expect("generatedPaths" in without!).toBe(false);

    const withPaths = await environmentIntegrationProbe({
      git,
      parentRoot: "/w",
      host,
      baseCommitOf: () => null,
      generatedPaths: ["bun.lock"],
    })([]);
    expect(withPaths!.generatedPaths).toEqual(["bun.lock"]);
  });
});
