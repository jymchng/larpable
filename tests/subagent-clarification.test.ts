/**
 * §12 clarification requests: a subagent asks, the foreground answers, the run resumes.
 *
 * This is the last piece of PRD 09 that was missing. Before it, a subagent that needed a decision had one
 * option — put the question in its final summary and end — which is not a request for clarification, it is a
 * finished task with a question in it: the work stops, the branch is half-done, and the foreground has to
 * start again to answer. §12 lists "Requests for clarification" and "Requests for additional instructions"
 * as supported, so a question that does not *wait* does not satisfy it.
 *
 * The tests are written against the real host and the real tool, wired together the way `session.ts` wires
 * them, because every claim here is about a call path. A unit test of the inbox would prove the buffer works
 * and nothing about whether a question can reach the foreground at all — which was exactly the gap.
 */

import { describe, expect, it, vi } from "vitest";

import { createSubagentHost, type InstructionInbox, type RunnerOutcome, type SubagentRunner } from "../src/agent/subagent-host";
import { askForegroundTool } from "../src/agent/tools/ask-foreground";
import { subagentToolsFor } from "../src/agent/subagent-runner";
import { FakeEnvironment } from "../src/env/fake-environment";
import type { ToolContext } from "../src/agent/tools/types";
import type { RegistryTask } from "../src/agent/task-registry";

function completedOutcome(): RunnerOutcome {
  return {
    summary: "Done.",
    changedFiles: ["src/a.ts"],
    commits: ["abc"],
    tests: { executed: [], passed: 0, failed: 0 },
    findings: [],
    blockers: [],
    suggestedIntegration: "Merge it.",
  };
}

/** A runner that keeps its run open and exposes the inbox and the ask tool the run was given. */
function askingRunner(): SubagentRunner & {
  runs: { id: string; inbox: InstructionInbox | null; resolve: (outcome: RunnerOutcome) => void }[];
} {
  const runs: { id: string; inbox: InstructionInbox | null; resolve: (outcome: RunnerOutcome) => void }[] = [];
  return {
    runs,
    run({ task, signal, report, openInstructions }) {
      const inbox = openInstructions?.() ?? null;
      return new Promise<RunnerOutcome>((resolve) => {
        runs.push({ id: task.id, inbox, resolve });
        // Report once so the host has an activity record, like a real run.
        report({ kind: "message", text: "started" });
        void signal;
      });
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The tool as the runner builds it: bound to this run's inbox and to the host's announcement hook. */
function toolFor(inbox: InstructionInbox, questions: { asked: string[] } = { asked: [] }) {
  return askForegroundTool({
    inbox,
    announce: (question) => {
      questions.asked.push(question);
      const withdraw = inbox.announceQuestion?.(question) ?? ((): void => undefined);
      return withdraw;
    },
  });
}

/** A minimal context: the tool touches nothing but the signal, but the type is wide. */
async function contextFor(): Promise<ToolContext> {
  const environment = new FakeEnvironment();
  await environment.initialize();
  return {
    environment,
    root: environment.workspacePath,
    build: null,
    netlify: null,
    preview: null,
    processes: { register: vi.fn(), list: () => [] } as unknown as ToolContext["processes"],
  };
}

describe("§12 a subagent asks and waits", () => {
  it("reaches the foreground's list_subagents as a question while it is still waiting", async () => {
    // The property that makes this useful rather than decorative: the question is visible *during* the wait.
    // A question that only appears once answered is invisible exactly while it is blocking the run.
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const inbox = runner.runs[0]!.inbox!;
    const tool = toolFor(inbox);
    const running = tool.run({ question: "Should the form use email or username?" }, await contextFor());
    await flush();

    expect(host.pendingQuestions().get("t1")).toBe("Should the form use email or username?");
    // And through the port the foreground agent actually reads.
    const listed = host.tree().map((task: RegistryTask) => task.id);
    expect(listed).toContain("t1");

    host.instruct("t1", "Email.");
    const result = await running;
    expect(result.ok).toBe(true);
  });

  it("resumes with the answer as the tool result", async () => {
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const tool = toolFor(runner.runs[0]!.inbox!);
    const running = tool.run({ question: "Which database?" }, await contextFor());
    await flush();

    // `instruct` is the foreground's answer path — the same one the panel's field uses.
    expect(host.instruct("t1", "Postgres, not SQLite.").ok).toBe(true);
    const result = await running;
    expect(result.ok).toBe(true);
    expect(result.content).toContain("Postgres, not SQLite.");
    expect((result.data as { answered?: boolean }).answered).toBe(true);
    // Withdrawn once answered: a question left pending would have the foreground waiting on itself.
    expect(host.pendingQuestions().has("t1")).toBe(false);
  });

  it("withdraws the question even when it is never answered in time", async () => {
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const tool = askForegroundTool(
      {
        inbox: runner.runs[0]!.inbox!,
        announce: (question) => runner.runs[0]!.inbox!.announceQuestion?.(question) ?? ((): void => undefined),
      },
      // A short budget so the test does not wait ten minutes for a decision nobody is making.
      { timeoutMs: 5 },
    );
    const result = await tool.run({ question: "Anyone?" }, await contextFor());

    expect(result.ok).toBe(false);
    expect((result.data as { timedOut?: boolean }).timedOut).toBe(true);
    // The wording matters: "not answered" must not read to the model as approval.
    expect(result.content).toContain("unanswered");
    expect(result.content).not.toMatch(/approved|go ahead/i);
    expect(host.pendingQuestions().has("t1")).toBe(false);
  });

  it("does not mistake an instruction sent before the question for its answer", async () => {
    // A run that was told something earlier and then asked a question must not read the earlier text as the
    // answer. Otherwise it "gets an answer" carrying a different subject entirely, and acts on it.
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const inbox = runner.runs[0]!.inbox!;
    expect(host.instruct("t1", "Also add tests.").ok).toBe(true);

    const tool = askForegroundTool({ inbox, announce: () => (): void => undefined }, { timeoutMs: 5 });
    const result = await tool.run({ question: "Which database?" }, await contextFor());

    // It must have timed out, not answered with "Also add tests.".
    expect(result.ok).toBe(false);
    expect(result.content).not.toContain("Also add tests.");
    // **Drained first**, before the assertion about what is left. A mutation that treats the queued text as
    // the answer *consumes* it, so the earlier version of this test — which only checked the leftover queue —
    // passed either way once the text had been taken out. Draining first makes "it was not consumed" the
    // assertion, which is the actual requirement.
    expect(inbox.drain()).toEqual(["Also add tests."]);
  });

  it("refuses an empty question rather than parking the run", async () => {
    // An empty ask would wait for the timeout and then report "no answer", which reads as "the foreground
    // declined" rather than "you sent nothing".
    const inbox = { drain: () => [], ask: vi.fn(async () => null) } as unknown as InstructionInbox;
    const tool = askForegroundTool({ inbox, announce: () => ((): void => undefined) });
    const result = await tool.run({ question: "   " }, await contextFor());
    expect(result.ok).toBe(false);
    expect(result.content).toContain("empty");
    expect(inbox.ask).not.toHaveBeenCalled();
  });

  it("says the run was cancelled, not that the question timed out", async () => {
    // The two facts lead to opposite next moves: a cancelled run must stop, a timed-out one may continue.
    const controller = new AbortController();
    const inbox = {
      drain: () => [],
      ask: vi.fn(async () => {
        controller.abort();
        return null;
      }),
    } as unknown as InstructionInbox;
    // The signal arrives on the tool's *context*, which is what a real tool call is given — not as a third
    // argument to `run`. Asserting it this way is what caught this test passing a signal the tool never read.
    const tool = askForegroundTool({ inbox, announce: () => ((): void => undefined) });
    const context = { ...(await contextFor()), signal: controller.signal };
    const result = await tool.run({ question: "Which?" }, context);
    expect(result.ok).toBe(false);
    expect(result.content).toContain("cancelled");
    expect((result.data as { cancelled?: boolean }).cancelled).toBe(true);
  });
});

describe("§12 cancellation and shutdown do not leave a run parked", () => {
  it("ends the wait when the task is cancelled", async () => {
    // Without this the run waits for an answer to a question nobody will answer, and `shutdown` — which awaits
    // the runs — never returns. That is the worst thing a teardown can do.
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const inbox = runner.runs[0]!.inbox!;
    const pending = inbox.ask?.("Which database?") ?? Promise.resolve(null);
    await flush();

    host.cancel("t1");
    await expect(pending).resolves.toBeNull();
  });

  it("ends the wait when the host shuts down", async () => {
    const runner = askingRunner();
    const host = createSubagentHost({ runner, maxConcurrent: 2 });
    host.submit(null, [{ id: "t1", prompt: "Do a thing" }]);
    await flush();

    const inbox = runner.runs[0]!.inbox!;
    let settled = false;
    const pending = (inbox.ask?.("Which database?") ?? Promise.resolve(null)).then((answer) => {
      settled = true;
      return answer;
    });
    await flush();

    // **The question must still be parked when shutdown is called.** Without this, a run that had already
    // finished its wait would make the assertion below pass while `shutdown`'s `close()` did nothing — which is
    // exactly how the first version of this test failed to catch the mutation.
    expect(settled).toBe(false);

    runner.runs[0]!.resolve(completedOutcome());
    const done = host.shutdown();
    // Waited on with a real timer, so a hang is a failure rather than a test that never returns. The wait must
    // end before `shutdown` resolves: `shutdown` awaits the runs, and a run parked on a question never ends.
    const timeout = new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1000));
    const raced = await Promise.race([pending, timeout]);
    expect(raced).toBeNull();
    await done;
  });
});

describe("§12 the tool is only offered when somebody can answer", () => {
  it("is absent from a subagent's tools when the run has no inbox", async () => {
    // A tool that can only fail is worse than no tool: the model would call it, wait ten minutes, and learn
    // nothing. The gate is the inbox's own presence.
    const context = await contextFor();
    const withoutInbox = subagentToolsFor(context).map((tool) => tool.definition.name);
    expect(withoutInbox).not.toContain("ask_foreground");
    expect(withoutInbox.length).toBeGreaterThan(0); // positive control: the list is not empty
  });
});
