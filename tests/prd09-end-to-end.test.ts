/**
 * PRD 09's acceptance criterion, end to end:
 *
 * > one foreground agent must be able to delegate multiple independent coding tasks, execute them
 * > concurrently in isolated Git worktrees within one shared Unkernel workspace, and reliably integrate
 * > their results.
 *
 * This is deliberately not a unit test of any one module. Each module has its own suite; the failure mode
 * that left PRD 09 as a library for months was that **no test exercised the join**, and every module was
 * green. So this file asserts the sentence clause by clause, against a real `createSubagentHost` and the
 * real tool the model calls, with only the two outermost edges faked: the model (a scripted provider-shaped
 * runner) and the guest (a git port that records commands).
 *
 * What is real here: the concurrency gate, the dependency graph, the worktree allocation and validation,
 * the task registry's state machine, the classification of results, the tool's argument validation and
 * reporting, and the integration review. Those are the parts that can be wrong in a way a unit test cannot
 * see.
 *
 * What is NOT proved here, stated so nobody mistakes the scope: no real browser, no real Unkernel guest, no
 * real model. A git port answers like a repository; the files are never actually written. This proves the
 * *orchestration* is correct and joined together. It does not prove a guest can host it — that needs a
 * browser run, and `docs/prd09-implementation-plan.md` says so.
 */

import { describe, expect, it } from "vitest";

import { createSubagentHost, type InstructionInbox, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import { askForegroundTool } from "../src/agent/tools/ask-foreground";
import { spawnSubagentTool, listSubagentsTool, subagentTools } from "../src/agent/tools/subagents";
import { reviewIntegrationTool, type IntegrationFactsProbe } from "../src/agent/tools/integration";
import type { GitPort, GitResult } from "../src/agent/worktree";
import type { SubagentPort, ToolContext } from "../src/agent/tools/types";

/** A git port that behaves like a repository and records every command it was sent. */
function fakeRepository(): GitPort & { commands: { args: readonly string[]; cwd: string }[] } {
  const commands: { args: readonly string[]; cwd: string }[] = [];
  let worktreesCreated = 0;
  return {
    commands,
    run: async (args, options): Promise<GitResult> => {
      commands.push({ args: [...args], cwd: options.cwd });
      if (args[0] === "rev-parse") return { code: 0, stdout: "/workspace\n", stderr: "" };
      if (args[0] === "worktree" && args[1] === "add") {
        const path = args[4] ?? "";
        // Refuse a path outside the worktrees directory, exactly as the real git would for a bad argument.
        if (!path.startsWith("/workspace/.worktrees/")) return { code: 128, stdout: "", stderr: "fatal: invalid path" };
        worktreesCreated += 1;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "list") {
        return { code: 0, stdout: `worktree /workspace\nworktree-count ${String(worktreesCreated)}\n`, stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}

/** What one subagent produced, so the end-to-end assertions can check the join rather than a constant. */
function outcome(changedFiles: string[]): RunnerOutcome {
  return {
    summary: `Changed ${changedFiles.join(", ")}.`,
    changedFiles,
    commits: [`commit-${changedFiles[0] ?? "none"}`],
    tests: { executed: ["npm test"], passed: 4, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Merge the branch.",
  };
}

interface DelegateRun {
  id: string;
  worktreePath: string | null;
  worktreeBranch: string | null;
  startedAt: number;
  finishedAt: number | null;
}

/**
 * A runner that records overlap, so "concurrently" is measured rather than assumed.
 *
 * `startedAt`/`finishedAt` are taken from a monotonically increasing counter rather than a clock, because the
 * assertion is about ordering, not wall time: task B must start before task A finishes.
 */
function recordingRunner(): SubagentRunner & { runs: DelegateRun[] } {
  const runs: DelegateRun[] = [];
  let tick = 0;
  return {
    runs,
    run: async ({ task, worktree }) => {
      const entry: DelegateRun = {
        id: task.id,
        worktreePath: worktree?.path ?? null,
        worktreeBranch: worktree?.branch ?? null,
        startedAt: tick++,
        finishedAt: null,
      };
      runs.push(entry);
      // Yield so a second task can start while this one is in flight; without this the runs would be
      // sequential and the concurrency assertion would be vacuous.
      await new Promise((resolve) => setTimeout(resolve, 5));
      entry.finishedAt = tick++;
      return outcome([`src/${task.id}.ts`]);
    },
  };
}

/** Only the git facts the review needs; empty `candidates` because the tool builds those itself. */
const facts: IntegrationFactsProbe = async () => ({
  headCommit: "head000",
  candidates: [],
  ancestorsOfHead: [],
});

function context(port: SubagentPort): ToolContext {
  return {} as ToolContext;
}

/**
 * A runner that holds its run open and exposes the channel the host gave it (§12).
 *
 * Separate from `recordingRunner` because the clarification clause needs the *inbox*, not the command log: the
 * question and its answer travel through that object, and a runner that dropped it would prove nothing.
 */
function askingRunner(): SubagentRunner & {
  runs: { id: string; inbox: InstructionInbox | null; resolve: () => void }[];
} {
  const runs: { id: string; inbox: InstructionInbox | null; resolve: () => void }[] = [];
  return {
    runs,
    run({ task, openInstructions }) {
      const inbox = openInstructions?.() ?? null;
      return new Promise<RunnerOutcome>((resolve) => {
        runs.push({ id: task.id, inbox, resolve: () => resolve(outcome(["src/asks.ts"])) });
      });
    },
  };
}

/** Drive the foreground's own instruction tool, by name, the way the agent's turn would. */
async function sendInstructionToolName(
  port: SubagentPort,
  taskId: string,
  instruction: string,
): Promise<{ ok: boolean; content: string }> {
  const tool = subagentTools(port).find((candidate) => candidate.definition.name === "send_subagent_instruction");
  if (tool === undefined) throw new Error("send_subagent_instruction is not offered to the foreground");
  return await tool.run({ task_id: taskId, instruction }, context(port));
}

describe("the acceptance criterion, clause by clause", () => {
  it("one foreground agent delegates multiple independent tasks, concurrently, in isolated worktrees", async () => {
    const git = fakeRepository();
    const runner = recordingRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 3,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    const port: SubagentPort = { host, waitMs: 5000, integration: facts };

    // The foreground agent's act: one tool call delegating three independent tasks, as a model would send.
    const spawn = await spawnSubagentTool(port).run(
      {
        tasks: [
          { id: "auth", title: "Add authentication", instructions: "Implement a login form with tests." },
          { id: "users", title: "Add user list", instructions: "Render a user list with tests." },
          { id: "audit", title: "Add audit log", instructions: "Record actions with tests." },
        ],
      },
      context(port),
    );

    expect(spawn.ok).toBe(true);
    expect(runner.runs).toHaveLength(3);

    // ... "in isolated Git worktrees"
    const paths = runner.runs.map((run) => run.worktreePath);
    expect(new Set(paths).size).toBe(3);
    for (const path of paths) expect(path).toMatch(/^\/workspace\/\.worktrees\//);
    // ... and each on its own branch, named deterministically from its task (§8.2).
    // Named from the title (§8.2), not from every sentence of the instructions -- which is what the first
    // version of this test caught: `agent/auth-add-authentication-implement-a-login-form-with-tests`.
    expect(runner.runs.map((run) => run.worktreeBranch).sort()).toEqual([
      "agent/audit-add-audit-log",
      "agent/auth-add-authentication",
      "agent/users-add-user-list",
    ]);

    // ... "within one shared Unkernel workspace": every git command ran in the same root, and no second
    // workspace was created. This is the §22 "do not create independent Unkernel workspaces" check.
    const cwds = new Set(git.commands.map((command) => command.cwd));
    expect(cwds).toEqual(new Set(["/workspace"]));

    // ... "concurrently": each task started before the previous one finished, so at some instant more than
    // one was in flight. Counted rather than assumed.
    const overlaps = runner.runs.some((run, index) =>
      runner.runs.slice(index + 1).some((other) => other.startedAt < (run.finishedAt ?? Number.POSITIVE_INFINITY)),
    );
    expect(overlaps).toBe(true);

    // ... all three finished cleanly, and the tool reported each with its evidence.
    expect(host.tree().every((task) => task.status === "completed")).toBe(true);
    expect(spawn.content).toContain("auth");
    expect(spawn.content).toContain("commits: commit-src/auth.ts");
  });

  it("reliably integrates: the review names each branch and holds nothing that completed", async () => {
    const git = fakeRepository();
    const host = createSubagentHost({
      runner: recordingRunner(),
      maxConcurrent: 3,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    const port: SubagentPort = { host, waitMs: 5000, integration: facts };

    await spawnSubagentTool(port).run(
      {
        tasks: [
          { id: "auth", title: "Auth", instructions: "Add auth." },
          { id: "users", title: "Users", instructions: "Add users." },
        ],
      },
      context(port),
    );

    const review = await reviewIntegrationTool({ ...port, facts }).run({ approved: ["auth", "users"] }, context(port));
    expect(review.ok).toBe(true);
    // The join that matters: the review can name the branches the host allocated. Before host.branches()
    // existed this review had nothing to advise merging.
    expect(review.content).toContain("agent/auth-auth");
    expect(review.content).toContain("agent/users-users");
    // Nothing completed is held, so the plan is about integrating rather than about problems.
    expect(review.content).not.toContain("Held (do not integrate)");
    // And it merged nothing, because §11 forbids it.
    expect(review.content).toContain("This tool merged nothing.");
  });

  it("respects the §7 limit while doing all of the above, and the queue still finishes", async () => {
    // The limit is the part most likely to be mis-wired under a real workload: five tasks at a limit of two
    // must produce two at a time, not five.
    const git = fakeRepository();
    const runner = recordingRunner();
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    const port: SubagentPort = { host, waitMs: 5000, integration: facts };

    await spawnSubagentTool(port).run(
      {
        tasks: ["a", "b", "c", "d", "e"].map((id) => ({ id, title: id, instructions: `do ${id}` })),
      },
      context(port),
    );

    expect(host.tree()).toHaveLength(5);
    expect(host.tree().every((task) => task.status === "completed")).toBe(true);
    expect(new Set(runner.runs.map((run) => run.worktreePath)).size).toBe(5);
  });

  it("does not let a failed task stop the others, and the review holds it (§13.3, §11)", async () => {
    const git = fakeRepository();
    let call = 0;
    const runner: SubagentRunner = {
      run: async ({ task }) => {
        call += 1;
        if (task.id === "broken") throw new Error("provider exploded");
        return outcome([`src/${task.id}.ts`]);
      },
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 3,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    const port: SubagentPort = { host, waitMs: 5000, integration: facts };

    const spawn = await spawnSubagentTool(port).run(
      {
        tasks: [
          { id: "broken", title: "Broken", instructions: "will fail" },
          { id: "fine", title: "Fine", instructions: "will work" },
        ],
      },
      context(port),
    );

    expect(spawn.ok).toBe(true);
    expect(call).toBe(2);
    // The sibling completed despite its sibling's failure.
    expect(host.tree().find((task) => task.id === "fine")?.status).toBe("completed");
    expect(host.tree().find((task) => task.id === "broken")?.status).toBe("failed");

    const review = await reviewIntegrationTool({ ...port, facts }).run({ approved: ["broken", "fine"] }, context(port));
    // The failed one is held with a reason, so a foreground agent cannot merge it by accident.
    expect(review.content).toContain("broken");
    expect(review.content).toMatch(/Held|failed/);
  });

  it("degrades honestly in a guest with no git, and the parent's tool output says NOT ISOLATED", async () => {
    // The measured shipped-guest condition (docs/evidence/prd09-agents-panel.md §8 defect 2): no git binary,
    // so `git --version` cannot run and `/workspace` is not a repository. Before this deviation every task
    // settled FAILED and the parent got nothing; now the task runs unisolated and the parent is told so in
    // the text of the tool it actually called — not only in a field that tool does not print.
    const noGit: GitPort = {
      run: async (args) => {
        throw new Error(`Could not run \`git ${args.join(" ")}\`: kwtty: exec git: No such file or directory`);
      },
    };
    const runs: { id: string; worktree: string | null }[] = [];
    const runner: SubagentRunner = {
      run: async ({ task, worktree }) => {
        runs.push({ id: task.id, worktree: worktree?.path ?? null });
        return outcome(["hello.txt"]);
      },
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git: noGit },
    });
    const port: SubagentPort = { host, waitMs: 5000 };

    const spawn = await spawnSubagentTool(port).run(
      { tasks: [{ id: "hello", title: "Write hello.txt", instructions: "Create hello.txt containing hello." }] },
      context(port),
    );

    expect(spawn.ok).toBe(true);
    // It really ran, in the shared tree.
    expect(runs).toEqual([{ id: "hello", worktree: null }]);
    // And the parent cannot miss it: the exact phrase, in the tool's own output text.
    expect(spawn.content).toContain("NOT ISOLATED");
    expect(spawn.content).toContain("shared tree");
    expect(spawn.content).toContain("§8");
    // The result is not a bare failure — the subagent's own evidence was classified as usual.
    expect(host.tree()[0]?.status).toBe("completed");

    // The downstream consequence, measured with the production probe: with no repository it cannot read HEAD,
    // so it refuses to review at all rather than reporting a clean bill of health. (An earlier version of
    // this test scripted a probe that *did* return HEAD, and found a separate pre-existing defect: a result
    // with no branch is then planned as a merge of an empty ref. That is not this change's to fix — see the
    // report — so this test measures the real no-git path, where the review refuses honestly.)
    const review = await reviewIntegrationTool({
      ...port,
      facts: async () => null,
    }).run({ approved: ["hello"] }, context(port));
    expect(review.ok).toBe(false);
    expect(review.content).toContain("Could not read the repository");
    // And nothing anywhere tells the parent to merge a branch that does not exist.
    expect(review.content).not.toContain("merge agent/");
  });

  it("keeps the tree visible after the wait, so a slow task is never silently lost (§16)", async () => {
    const git = fakeRepository();
    let release: (() => void) | null = null;
    const runner: SubagentRunner = {
      run: async ({ task }) => {
        if (task.id === "slow") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return outcome([`src/${task.id}.ts`]);
      },
    };
    const host = createSubagentHost({
      runner,
      maxConcurrent: 2,
      worktrees: { workspaceRoot: "/workspace", baseRef: "HEAD", git },
    });
    const port: SubagentPort = { host, waitMs: 30, integration: facts };

    const spawn = await spawnSubagentTool(port).run(
      { tasks: [{ id: "slow", title: "Slow", instructions: "takes a while" }] },
      context(port),
    );

    // The tool returned while the task still runs, and said so rather than implying completion.
    expect(spawn.content).toContain("Still running");
    // The task is still in the registry, discoverable through the other tool -- not lost.
    const listed = await listSubagentsTool(port).run({}, context(port));
    expect(listed.content).toContain("slow");

    // `release` is assigned inside the runner's promise executor, which TypeScript's control-flow analysis
    // does not see, so it is narrowed to `null` — and `null?.()` is `never`. Read it through a variable of
    // the declared type to call it. (The assertion below is what proves it was really assigned.)
    const resume = release as (() => void) | null;
    expect(resume).not.toBeNull();
    resume?.();
    await host.settled();
    expect(host.tree()[0]?.status).toBe("completed");
  });

  it("§12: a delegated task's question reaches the foreground and its answer resumes the task", async () => {
    // The clause §12 actually asks for: "Requests for clarification" that the foreground can see and answer.
    // Every part of this was already tested in isolation; what is asserted here is the *join* — a real host, the
    // real ask tool built the way the runner builds it, the real `list_subagents`, and the real instruction
    // channel as the answer path. If any one of those is not wired, this fails.
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    const port: SubagentPort = { host, waitMs: 0 };

    const spawned = await spawnSubagentTool(port).run(
      { tasks: [{ id: "asks", title: "Asks", instructions: "Pick a database." }] },
      context(port),
    );
    expect(spawned.ok).toBe(true);
    await Promise.resolve();

    const run = runner.runs[0]!;
    expect(run.inbox).not.toBeNull();
    // Built the way `subagent-runner.ts` builds it: bound to this run's inbox, announced through it.
    const ask = askForegroundTool({
      inbox: run.inbox!,
      announce: (question) => run.inbox!.announceQuestion?.(question) ?? ((): void => undefined),
    });
    const waiting = ask.run({ question: "Postgres or SQLite?" }, context(port));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The foreground's own view of the tree now carries the question rather than "running, making progress".
    const listed = await listSubagentsTool(port).run({}, context(port));
    expect(listed.content).toContain("ASKS: Postgres or SQLite?");
    expect(listed.content.toLowerCase()).toContain("waiting for an answer");

    // And the foreground can answer it with the tool it is given, which is what resumes the task.
    const sent = await sendInstructionToolName(port, "asks", "Postgres.");
    expect(sent.ok).toBe(true);
    const answered = await waiting;
    expect(answered.ok).toBe(true);
    expect(answered.content).toContain("Postgres.");

    run.resolve();
    await host.settled();
    expect(host.tree()[0]?.status).toBe("completed");
  });
});
