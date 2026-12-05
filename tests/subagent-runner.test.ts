/**
 * The real subagent runner: the thing that finally runs an agent loop per task (PRD 09 §4, §8, §10).
 *
 * What is real here: `runAgentLoop`, the tool set and its filtering, the loop's own cancellation, the
 * mapping of loop events onto the host's `report`, and the parsing of git's output. What is scripted: the
 * model (a `MockProvider`) and git (a `GitPort` double). The guest is `FakeEnvironment`, so a `write_file`
 * really lands in the fake filesystem and the test can read it back — which is how "the worktree is the
 * root" is proven rather than asserted about an argument.
 *
 * The git cases are deliberately paired: every "a failure produces an empty array plus a finding" has a
 * success beside it that produces the parsed values, so a runner that always returned `[]` could not pass.
 */

import { describe, expect, it } from "vitest";

import {
  collectGitFacts,
  createLoopSubagentRunner,
  environmentGitPort,
  parseCommitList,
  parseNameList,
  parsePorcelainChanges,
  subagentToolsFor,
  summariseToolCall,
  testsFrom,
} from "../src/agent/subagent-runner";
import { MockProvider } from "../src/llm/mock";
import { FakeEnvironment } from "../src/env/fake-environment";
import { DEPENDENCIES_NOT_ATTEMPTED, type GitPort, type WorktreePlan } from "../src/agent/worktree";
import type { InstructionInbox, SubagentProgress, SubagentTask } from "../src/agent/subagent-host";
import { createSubagentHost, type SubagentHost } from "../src/agent/subagent-host";
import { MAX_EVENT_TEXT } from "../src/agent/worker-protocol";
import { toolsFor } from "../src/agent/tools";
import type { SubagentPort, ToolContext } from "../src/agent/tools/types";
import type { ConversationMessage, GenerateOptions, LLMProvider, LLMResponse, ToolDefinition } from "../src/llm/types";

const WORKSPACE = "/workspace";

function task(overrides: Partial<SubagentTask> = {}): SubagentTask {
  return { id: "task1", prompt: "Add a heading to src/App.tsx", worktree: null, ...overrides };
}

function worktree(path = `${WORKSPACE}/.worktrees/task1-add-a-heading`): WorktreePlan {
  return {
    path,
    branch: `agent/task1-add-a-heading`,
    baseRef: "HEAD",
    command: ["worktree", "add", "-b", "agent/task1-add-a-heading", path, "HEAD"],
    // §8.5 sharing is a required field on the plan so "not provisioned" cannot be spelled as "absent".
    // These tests are about the runner, not provisioning, so the honest value is "nothing was attempted".
    dependencies: DEPENDENCIES_NOT_ATTEMPTED,
  };
}

/** A git port that answers each command from a map, recording what was asked. */
function fakeGit(answers: Record<string, { code?: number; stdout?: string; stderr?: string }>): GitPort & {
  commands: { args: readonly string[]; cwd: string }[];
} {
  const commands: { args: readonly string[]; cwd: string }[] = [];
  return {
    commands,
    async run(args, options) {
      commands.push({ args, cwd: options.cwd });
      const key = args.join(" ");
      const answer = answers[key];
      if (answer === undefined) return { code: 128, stdout: "", stderr: `fatal: no answer for ${key}` };
      return { code: answer.code ?? 0, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
    },
  };
}

async function environment(tree: Record<string, string> = {}): Promise<FakeEnvironment> {
  const env = new FakeEnvironment({ workspacePath: WORKSPACE, tree });
  await env.initialize();
  return env;
}

/** A provider that runs `onGenerate` for each request, so a test can script or drive the loop by hand. */
function scriptedProvider(
  turns: { text?: string; toolCalls?: { id?: string; name: string; arguments?: Record<string, unknown> }[] }[],
): LLMProvider & { requests: number; seen: ConversationMessage[][] } {
  let index = 0;
  const provider = {
    id: "scripted",
    model: "scripted",
    requests: 0,
    /** The messages each request carried, so a test can assert what the *model* was told, not just that it ran. */
    seen: [] as ConversationMessage[][],
    async generate(
      messages: readonly ConversationMessage[],
      _tools: readonly ToolDefinition[],
      options: GenerateOptions = {},
    ): Promise<LLMResponse> {
      provider.requests += 1;
      provider.seen.push([...messages]);
      const turn = turns[Math.min(index, turns.length - 1)];
      index += 1;
      if (options.signal?.aborted === true) throw new Error("aborted");
      const calls = (turn?.toolCalls ?? []).map((call, position) => ({
        id: call.id ?? `call-${String(index)}-${String(position)}`,
        name: call.name,
        arguments: JSON.stringify(call.arguments ?? {}),
      }));
      const text = turn?.text ?? "";
      if (text.length > 0) options.onText?.(text);
      return { text, toolCalls: calls, finishReason: calls.length > 0 ? "tool_calls" : "stop", raw: {} };
    },
  };
  return provider;
}

/** Collect reports in order, so an assertion can read what the host would have streamed. */
function recorder(): { reports: SubagentProgress[]; report: (progress: SubagentProgress) => void } {
  const reports: SubagentProgress[] = [];
  return { reports, report: (progress) => reports.push(progress) };
}

describe("createLoopSubagentRunner: event mapping (§12)", () => {
  it("reports each tool start with its identifying argument and each assistant message", async () => {
    const env = await environment({ "src/App.tsx": "<h1>hello</h1>" });
    const provider = new MockProvider({
      turns: [
        { text: "Let me look.", toolCalls: [{ name: "read_file", arguments: { path: "src/App.tsx" } }] },
        { text: "I added nothing; the file already has a heading." },
      ],
    });
    const runner = createLoopSubagentRunner({
      provider,
      environment: env,
      root: WORKSPACE,
      git: fakeGit({}),
    });
    const { reports, report } = recorder();

    const outcome = await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report,
    });

    const tools = reports.filter((entry) => entry.kind === "tool");
    expect(tools).toEqual([{ kind: "tool", name: "read_file", summary: "src/App.tsx" }]);
    const messages = reports.filter((entry) => entry.kind === "message").map((entry) => entry.text);
    expect(messages).toContain("Let me look.");
    expect(messages.some((text) => text.includes("already has a heading"))).toBe(true);
    // `started` is the host's own fact, not the runner's: the runner must not report it twice.
    expect(reports.some((entry) => entry.kind === "started")).toBe(false);
    expect(outcome.summary).toContain("already has a heading");
  });

  it("offers ask_foreground only when the run was given an inbox (§12)", async () => {
    // The gate is the inbox's *presence*, and this asserts it on the tools the provider was actually offered —
    // not on `subagentToolsFor`, which knows nothing about inboxes. A tool that can only fail (because nobody
    // can answer) would make the model wait ten minutes to learn that, so it must not be in the list at all.
    const env = await environment({ "src/App.tsx": "x" });
    const offered = async (openInstructions: (() => InstructionInbox) | undefined): Promise<string[]> => {
      const provider = new MockProvider({ turns: [{ text: "Nothing to do." }] });
      const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
      await runner.run({
        task: task(),
        worktree: null,
        signal: new AbortController().signal,
        report: () => undefined,
        ...(openInstructions === undefined ? {} : { openInstructions }),
      });
      return provider.requests[0]!.tools.map((tool) => tool.name);
    };

    const inbox: InstructionInbox = {
      drain: () => [],
      ask: async () => null,
      announceQuestion: () => () => undefined,
    };
    const withInbox = await offered(() => inbox);
    expect(withInbox).toContain("ask_foreground");
    // The positive control: the ordinary tools are still there, so this is not an empty list passing by luck.
    expect(withInbox).toContain("read_file");

    const without = await offered(undefined);
    expect(without).not.toContain("ask_foreground");
    expect(without).toContain("read_file");
  });

  it("does not offer ask_foreground when the inbox has no ask (§12)", async () => {
    // A host that implements `drain` alone cannot answer. Offering the tool there would be the same lie one
    // level down, so the gate is on `ask`, not just on the inbox object existing.
    const env = await environment({ "src/App.tsx": "x" });
    const provider = new MockProvider({ turns: [{ text: "Nothing to do." }] });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
    await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report: () => undefined,
      openInstructions: () => ({ drain: () => [] }),
    });
    expect(provider.requests[0]!.tools.map((tool) => tool.name)).not.toContain("ask_foreground");
  });

  it("carries a real ask_foreground call through the loop and feeds the answer back (§12)", async () => {
    /**
     * The round trip, driven through the **real runner** rather than a hand-written one.
     *
     * The other tests in this file check the *gate* (is the tool offered?) and `subagent-clarification` checks
     * the host's waiting machinery. Neither proves the two are joined: that a model calling `ask_foreground`
     * actually parks the run, that the answer arrives as the tool's result, and that the loop carries on from
     * there. This does, with a scripted provider standing in for the model — the strongest check available
     * while the OpenRouter key is exhausted.
     */
    const env = await environment({ "src/App.tsx": "x" });
    const provider = scriptedProvider([
      {
        text: "I need to know which heading.",
        toolCalls: [{ name: "ask_foreground", arguments: { question: "H1 or H2?" } }],
      },
      { text: "Answer received; I will use H2." },
    ]);

    let announced = 0;
    let sawQuestionWhileWaiting: string | null = null;
    const inbox: InstructionInbox = {
      drain: () => [],
      // The host's real implementation waits; here the answer is supplied immediately, which is the only
      // difference from a live session and does not weaken the join: the runner has no idea which it is.
      ask: async (question) => {
        expect(question).toBe("H1 or H2?");
        return "Use H2.";
      },
      announceQuestion: () => {
        announced += 1;
        sawQuestionWhileWaiting = "H1 or H2?";
        return () => undefined;
      },
    };

    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
    const { reports, report } = recorder();
    const outcome = await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report,
      openInstructions: () => inbox,
    });

    // The question reached the parent as activity *before* the wait, so a panel shows it while blocking.
    expect(announced).toBe(1);
    expect(sawQuestionWhileWaiting).toBe("H1 or H2?");
    expect(reports.some((entry) => entry.kind === "message" && entry.text.includes("asks: H1 or H2?"))).toBe(true);

    // The loop continued for a second turn — and the answer is what the model was *given* there.
    //
    // This assertion is the whole test. An earlier version checked `outcome.summary` contained "H2", which was
    // satisfied by the second turn's own scripted text: it passed even with the tool discarding the answer
    // entirely (caught by mutation). Reading the tool-result message is the only way to prove the answer
    // travelled from the inbox, through the tool, into the conversation the model saw.
    expect(provider.requests).toBe(2);
    const second = provider.seen[1]!;
    const answer = second.find((message) => message.role === "tool" && message.name === "ask_foreground");
    expect(answer).toBeDefined();
    expect(answer?.role === "tool" ? answer.content : "").toContain("Use H2.");
    expect(answer?.role === "tool" ? answer.isError : true).toBe(false);
    expect(outcome.summary).toContain("H2");
  });

  it("summarises a call by its most identifying argument, and refuses to echo broken JSON", () => {
    expect(summariseToolCall({ id: "1", name: "execute_command", arguments: JSON.stringify({ command: "bun test" }) })).toBe(
      "bun test",
    );
    expect(summariseToolCall({ id: "1", name: "read_file", arguments: JSON.stringify({ path: "a/b.ts" }) })).toBe("a/b.ts");
    // A model can emit unparseable arguments; the loop refuses the call, and the summary stays empty.
    expect(summariseToolCall({ id: "1", name: "read_file", arguments: "{not json" })).toBe("");
    expect(summariseToolCall({ id: "1", name: "read_file", arguments: JSON.stringify({}) })).toBe("");
  });
});

describe("createLoopSubagentRunner: instructions reach the running loop (§12)", () => {
  /**
   * A provider that lets the test act *while* a turn is in flight.
   *
   * That is the only moment `instruct` is meaningful: the first request has been sent, so the only place
   * the text can appear is the next one. Driving it from `generate` is what makes "next turn, not this
   * one" a fact rather than an assumption about ordering.
   */
  function providerThatActsOnTurn(
    turns: { text?: string; toolCalls?: { name: string; arguments?: Record<string, unknown> }[] }[],
    act: (turn: number) => void,
  ): LLMProvider & { requests: readonly ConversationMessage[][] } {
    const requests: ConversationMessage[][] = [];
    let index = 0;
    return {
      id: "acting",
      model: "acting",
      requests,
      async generate(messages, _tools, options: GenerateOptions = {}) {
        requests.push([...messages]);
        if (options.signal?.aborted === true) throw new Error("aborted");
        const turn = turns[Math.min(index, turns.length - 1)];
        const position = index;
        index += 1;
        act(position);
        const calls = (turn?.toolCalls ?? []).map((call, position_) => ({
          id: `call-${String(position)}-${String(position_)}`,
          name: call.name,
          arguments: JSON.stringify(call.arguments ?? {}),
        }));
        const text = turn?.text ?? "";
        if (text.length > 0) options.onText?.(text);
        return { text, toolCalls: calls, finishReason: calls.length > 0 ? "tool_calls" : "stop", raw: {} };
      },
    };
  }

  it("drains an instruction onto the next turn only, and reports it as progress", async () => {
    const env = await environment({ "src/App.tsx": "<h1>hi</h1>" });
    /** Stands in for the host's inbox: draining removes, exactly as the real one does. */
    const queue: string[] = [];
    const inbox = { drain: (): readonly string[] => queue.splice(0, queue.length) };
    const instruction = "Also handle the empty state.";

    const provider = providerThatActsOnTurn(
      [
        { toolCalls: [{ name: "read_file", arguments: { path: "src/App.tsx" } }] },
        { toolCalls: [{ name: "read_file", arguments: { path: "src/App.tsx" } }] },
        { text: "Done." },
      ],
      (turn) => {
        // The foreground types while the subagent is on its first turn.
        if (turn === 0) queue.push(instruction);
      },
    );
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
    const { reports, report } = recorder();

    const outcome = await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report,
      openInstructions: () => inbox,
    });

    const contains = (index: number): number =>
      (provider.requests[index] ?? []).filter((message) => message.content.includes(instruction)).length;

    // The first request had already gone when the instruction was typed: it cannot be there.
    expect(contains(0)).toBe(0);
    // The second sees it once — this is the whole of §12 delivery.
    expect(contains(1)).toBe(1);
    // And the third still sees exactly one copy: draining removed it, so the loop did not re-append it.
    expect(contains(2)).toBe(1);
    // The conversation the run produces carries it too, so a parent reading the transcript sees why the
    // subagent changed course.
    expect(outcome.summary).toContain("Done.");
    expect(queue).toEqual([]);
    // The parent learns an instruction arrived, not only what the subagent did next.
    const messages = reports.filter((entry) => entry.kind === "message").map((entry) => entry.text);
    expect(messages.some((text) => text.includes(`Instruction from the foreground agent: ${instruction}`))).toBe(true);
  });

  it("bounds the progress note for a long instruction, so the registry does not refuse it", async () => {
    const env = await environment();
    const long = "z".repeat(MAX_EVENT_TEXT + 500);
    const queue = [long];
    const inbox = { drain: (): readonly string[] => queue.splice(0, queue.length) };
    const provider = providerThatActsOnTurn([{ text: "ok" }], () => undefined);
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
    const { reports, report } = recorder();

    await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report,
      openInstructions: () => inbox,
    });

    const note = reports
      .filter((entry) => entry.kind === "message")
      .map((entry) => entry.text)
      .find((text) => text.startsWith("Instruction from the foreground agent:"));
    expect(note).toBeDefined();
    // The host turns `report` into a `PROGRESS` event, which `worker-protocol.ts` rejects above
    // `MAX_EVENT_TEXT`; an over-long note would show up as a refused message about a delivery that worked.
    expect((note ?? "").length).toBeLessThanOrEqual(MAX_EVENT_TEXT);
  });

  it("delivers a host instruction end to end through the real host and runner (§12)", async () => {
    // The integration that matters: the host queues, the runner drains, the model sees it. Every other test
    // here fixes one side of that and would pass while the seam between them was missing.
    const env = await environment({ "src/App.tsx": "<h1>hi</h1>" });
    const instruction = "Stop; the design changed.";
    let host: SubagentHost | null = null;
    const provider = providerThatActsOnTurn(
      [
        { toolCalls: [{ name: "read_file", arguments: { path: "src/App.tsx" } }] },
        { text: "Acknowledged." },
      ],
      (turn) => {
        if (turn !== 0) return;
        const outcome = host?.instruct("task1", instruction);
        // Recorded, not thrown: a throw here is swallowed by the runner's catch and the test would read a
        // failed run as evidence about instructions.
        delivered.push(outcome);
      },
    );
    const delivered: unknown[] = [];
    host = createSubagentHost({
      runner: createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) }),
      maxConcurrent: 1,
    });
    host.submit(null, [{ id: "task1", prompt: "Add a heading", slug: "add-a-heading" }]);
    await host.settled();

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ ok: true, command: { type: "INSTRUCTION", taskId: "task1" } });
    const second = provider.requests[1] ?? [];
    expect(second.filter((message) => message.content.includes(instruction))).toHaveLength(1);
    // The task still classified normally: an instruction is not a result.
    expect(host.tree()[0]?.status).not.toBe("running");
  });
});

describe("createLoopSubagentRunner: the worktree is the context root (§8)", () => {
  it("writes into the worktree, not the shared tree, when one was allocated", async () => {
    const env = await environment();
    const plan = worktree();
    const provider = new MockProvider({
      turns: [
        { text: "Writing.", toolCalls: [{ name: "write_file", arguments: { path: "src/new.ts", content: "export const x = 1;" } }] },
        { text: "Wrote src/new.ts." },
      ],
    });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });

    const outcome = await runner.run({
      task: task(),
      worktree: plan,
      signal: new AbortController().signal,
      report: () => undefined,
    });

    // It landed inside the worktree…
    // The fake filesystem is mounted *at* the workspace root, so this is the worktree-relative path.
    const written = new TextDecoder().decode(env.workspace().readFile(`/.worktrees/task1-add-a-heading/src/new.ts`));
    expect(written).toBe("export const x = 1;");
    // …and not in the parent's tree. Both halves are needed: a runner that wrote to both would pass the first.
    expect(() => env.workspace().readFile("/src/new.ts")).toThrow();
    expect(outcome.summary).toContain(plan.branch);

    // The prompt tells the model where it is, and the tools it was offered are the narrowed set.
    const system = provider.requests[0]?.messages[0];
    expect(system?.role).toBe("system");
    expect(String(system?.content)).toContain(plan.path);
    const names = (provider.requests[0]?.tools ?? []).map((definition) => definition.name);
    expect(names).toContain("write_file");
  });

  it("uses the parent root when no worktree was allocated, and says so in the outcome", async () => {
    const env = await environment();
    const provider = new MockProvider({
      turns: [{ text: "Writing.", toolCalls: [{ name: "write_file", arguments: { path: "src/new.ts", content: "x" } }] }, { text: "done" }],
    });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });

    const outcome = await runner.run({
      task: task(),
      worktree: null,
      signal: new AbortController().signal,
      report: () => undefined,
    });

    expect(new TextDecoder().decode(env.workspace().readFile("/src/new.ts"))).toBe("x");
    expect(outcome.findings.join(" ")).toContain("shared tree");
  });
});

describe("createLoopSubagentRunner: cancellation (§13)", () => {
  it("does not call the model at all when the signal is already aborted", async () => {
    const env = await environment();
    const provider = new MockProvider({ turns: [{ text: "should never run" }], repeatLast: 5 });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });
    const controller = new AbortController();
    controller.abort();

    const outcome = await runner.run({ task: task(), worktree: null, signal: controller.signal, report: () => undefined });

    expect(provider.requests).toHaveLength(0);
    expect(outcome.summary).toContain("cancelled");
    expect(outcome.changedFiles).toEqual([]);
  });

  it("passes the signal to the loop, so an abort mid-run ends it as cancelled", async () => {
    const env = await environment({ "a.txt": "hi" });
    const controller = new AbortController();
    // The first turn asks for a tool and aborts before returning: the loop checks the signal after the batch.
    const provider = scriptedProvider([
      { toolCalls: [{ name: "read_file", arguments: { path: "a.txt" } }] },
      { text: "unreachable" },
    ]);
    const abortingProvider: LLMProvider = {
      id: "aborting",
      model: "aborting",
      async generate(messages, tools, options = {}) {
        const response = await provider.generate(messages, tools, options);
        controller.abort();
        return response;
      },
    };
    const runner = createLoopSubagentRunner({ provider: abortingProvider, environment: env, root: WORKSPACE, git: fakeGit({}) });

    const outcome = await runner.run({ task: task(), worktree: null, signal: controller.signal, report: () => undefined });

    expect(outcome.findings.join(" ")).toContain("cancelled");
    // The positive control for "the loop really stopped": the second scripted turn never ran.
    expect(outcome.summary).not.toContain("unreachable");
  });
});

describe("collectGitFacts: evidence from git, never from the model's prose (§10)", () => {
  it("parses status, diff and log into changed files and commits", async () => {
    const git = fakeGit({
      "status --porcelain -z": { stdout: " M src/a.ts\u0000?? src/b.ts\u0000R  src/new.ts\u0000src/old.ts\u0000" },
      "diff --name-only -z HEAD agent/task1-add-a-heading": { stdout: "src/committed.ts\u0000src/a.ts\u0000" },
      "log --format=%H HEAD..agent/task1-add-a-heading": { stdout: "0123456789abcdef0123456789abcdef01234567\n" },
    });

    const facts = await collectGitFacts({
      git,
      parentRoot: WORKSPACE,
      worktree: worktree(),
      baseRef: "HEAD",
    });

    // Deduplicated (src/a.ts is both modified and committed) and sorted.
    expect(facts.changedFiles).toEqual(["src/a.ts", "src/b.ts", "src/committed.ts", "src/new.ts"]);
    expect(facts.commits).toEqual(["0123456789abcdef0123456789abcdef01234567"]);
    expect(facts.findings).toEqual([]);
    // `status` runs in the worktree; the diff and the log name the branch explicitly from the parent repo.
    // `-z` on the two path-listing queries, because NUL-separated output is never quoted or escaped.
    expect(git.commands).toEqual([
      { args: ["status", "--porcelain", "-z"], cwd: expect.stringContaining("/.worktrees/") as unknown as string },
      { args: ["diff", "--name-only", "-z", "HEAD", "agent/task1-add-a-heading"], cwd: WORKSPACE },
      { args: ["log", "--format=%H", "HEAD..agent/task1-add-a-heading"], cwd: WORKSPACE },
    ]);
  });

  it("returns empty arrays and a finding when git fails, and does not throw", async () => {
    const git = fakeGit({
      "status --porcelain -z": { code: 128, stderr: "fatal: not a git repository" },
      "diff --name-only -z HEAD agent/task1-add-a-heading": { code: 128, stderr: "fatal: bad revision 'HEAD'" },
      "log --format=%H HEAD..agent/task1-add-a-heading": { code: 128, stderr: "fatal: bad revision" },
    });

    const facts = await collectGitFacts({ git, parentRoot: WORKSPACE, worktree: worktree(), baseRef: "HEAD" });

    expect(facts.changedFiles).toEqual([]);
    expect(facts.commits).toEqual([]);
    expect(facts.findings.length).toBe(3);
    expect(facts.findings.join(" ")).toContain("not a git repository");
  });

  it("survives a git port that throws, and keeps the queries that did work", async () => {
    const git: GitPort = {
      async run(args) {
        const key = args.join(" ");
        if (key === "status --porcelain -z") throw new Error("the guest went away");
        if (key.startsWith("diff")) return { code: 0, stdout: "src/kept.ts\u0000", stderr: "" };
        return { code: 0, stdout: "abcdef1\n", stderr: "" };
      },
    };

    const facts = await collectGitFacts({ git, parentRoot: WORKSPACE, worktree: worktree(), baseRef: "HEAD" });

    expect(facts.changedFiles).toEqual(["src/kept.ts"]);
    expect(facts.commits).toEqual(["abcdef1"]);
    expect(facts.findings.join(" ")).toContain("the guest went away");
  });

  it("parses porcelain paths, including renames and quoted names", () => {
    expect(parsePorcelainChanges(' M src/a.ts\nA  "src/with space.ts"\nR  old.ts -> new.ts\n')).toEqual([
      "src/a.ts",
      "src/with space.ts",
      "new.ts",
    ]);
    // No trimming: `git diff --name-only` prints a leading or trailing space *unquoted*, so `" b.ts "`
    // here is a real name with a space in it. Measured against git 2.53 — see the real-repository tests.
    expect(parseNameList("a.ts\n\n b.ts \na.ts\n")).toEqual(["a.ts", " b.ts "]);
    expect(parseCommitList("0123456789abcdef0123456789abcdef01234567\nnot a hash\nabcdef1\n")).toEqual([
      "0123456789abcdef0123456789abcdef01234567",
      "abcdef1",
    ]);
  });

  it("runs git through the guest with an argv, never a shell string (§17)", async () => {
    const env = await environment();
    env.script("git status --porcelain", { stdout: " M one.ts\n" });
    const port = environmentGitPort(env);

    const result = await port.run(["status", "--porcelain"], { cwd: WORKSPACE });

    expect(result).toEqual({ code: 0, stdout: " M one.ts\n", stderr: "" });
    // `executeArgv` goes through `execute` in the fake, but the argv is what matters: no quoting pass.
    const call = env.calls.filter((entry) => entry.method === "execute").at(-1);
    expect(call).toEqual({ method: "execute", command: "git status --porcelain", cwd: WORKSPACE });
  });
});

describe("tests: what actually ran, never a fabricated pass count (§10)", () => {
  it("counts nothing when no test command ran, and says the work is unverified", async () => {
    const env = await environment({ "a.txt": "hi" });
    const provider = new MockProvider({
      turns: [{ text: "Reading.", toolCalls: [{ name: "read_file", arguments: { path: "a.txt" } }] }, { text: "Done." }],
    });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });

    const outcome = await runner.run({ task: task(), worktree: null, signal: new AbortController().signal, report: () => undefined });

    expect(outcome.tests).toEqual({ executed: [], passed: 0, failed: 0 });
    expect(outcome.findings.join(" ")).toContain("unverified");
  });

  it("records the test command the loop ran, and claims no pass count for it", async () => {
    const env = await environment();
    env.script("bun test", { stdout: "3 pass\n" });
    const provider = new MockProvider({
      turns: [
        { text: "Testing.", toolCalls: [{ name: "execute_command", arguments: { command: "bun test" } }] },
        { text: "Ran the tests." },
      ],
    });
    const runner = createLoopSubagentRunner({ provider, environment: env, root: WORKSPACE, git: fakeGit({}) });

    const outcome = await runner.run({ task: task(), worktree: null, signal: new AbortController().signal, report: () => undefined });

    expect(outcome.tests.executed).toEqual(["bun test"]);
    // The output says "3 pass" and this runner still claims no count: it does not parse a reporter, and the
    // finding says so. `classifyResult` therefore calls the work `partial`, never `completed`.
    expect(outcome.tests.passed).toBe(0);
    expect(outcome.findings.join(" ")).toContain("does not parse a test reporter");
  });

  it("lets a caller that parses its reporter supply the counts", async () => {
    const env = await environment();
    env.script("bun test", { stdout: "3 pass\n" });
    const provider = new MockProvider({
      turns: [
        { text: "Testing.", toolCalls: [{ name: "execute_command", arguments: { command: "bun test" } }] },
        { text: "Ran the tests." },
      ],
    });
    const runner = createLoopSubagentRunner({
      provider,
      environment: env,
      root: WORKSPACE,
      git: fakeGit({}),
      tests: ({ executions }) => ({ executed: ["bun test"], passed: executions.length > 0 ? 3 : 0, failed: 0 }),
    });

    const outcome = await runner.run({ task: task(), worktree: null, signal: new AbortController().signal, report: () => undefined });

    expect(outcome.tests).toEqual({ executed: ["bun test"], passed: 3, failed: 0 });
    expect(outcome.findings.join(" ")).not.toContain("does not parse");
  });

  it("ignores a failed or non-test command when deriving `executed`", () => {
    const report = testsFrom({
      taskId: "t",
      root: WORKSPACE,
      executions: [
        { id: "1", name: "execute_command", parallel: false, ok: true, content: "", data: { command: "bun test" }, error: null, durationMs: 1 },
        { id: "2", name: "execute_command", parallel: false, ok: false, content: "", data: { command: "bun run test:unit" }, error: "tool-error", durationMs: 1 },
        { id: "3", name: "execute_command", parallel: false, ok: true, content: "", data: { command: "ls" }, error: null, durationMs: 1 },
        { id: "4", name: "read_file", parallel: false, ok: true, content: "", data: { path: "x" }, error: null, durationMs: 1 },
      ],
    });
    // The successful `bun test` is kept; the failed test command is not evidence of an execution, and `ls`
    // and `read_file` are not tests at all.
    expect(report.executed).toEqual(["bun test"]);
  });
});

describe("the subagent tool set is narrowed (§4.2, §8)", () => {
  /**
   * A context with **every** port present, not just the subagent one.
   *
   * That matters: with `build`/`netlify`/`preview`/`browser` null, `toolsFor` never offers those tools, so a
   * test asserting they are absent would pass against a filter that did nothing at all. Populating them means
   * the absence is caused by the narrowing under test. (This is the same trap `tests/subagent-host.test.ts`
   * records for its `started` probe.)
   */
  function contextWithPort(): ToolContext {
    const port: SubagentPort = {
      // Never called: the test asserts what the filter does with the *tool set*, not what the tool does.
      host: {} as SubagentPort["host"],
    };
    return {
      environment: new FakeEnvironment({ workspacePath: WORKSPACE }),
      root: WORKSPACE,
      build: { packageManager: "bun", runtimeNote: null } as unknown as ToolContext["build"],
      netlify: { ensure: async () => ({}) } as unknown as ToolContext["netlify"],
      preview: { refresh: async () => ({ kind: "idle" }), url: () => null, phase: () => ({ kind: "idle" }) } as unknown as ToolContext["preview"],
      browser: { snapshot: async () => null } as unknown as ToolContext["browser"],
      subagents: port,
      processes: { list: () => [] } as unknown as ToolContext["processes"],
    };
  }

  /** The positive control: `toolsFor` on this context really does offer the tools the filter must drop. */
  function unfilteredNames(): string[] {
    return toolsFor(contextWithPort()).map((tool) => tool.definition.name);
  }

  it("never offers spawn_subagent or list_subagents, even when the context has a host", () => {
    const names = subagentToolsFor(contextWithPort()).map((tool) => tool.definition.name);
    expect(names).not.toContain("spawn_subagent");
    expect(names).not.toContain("list_subagents");
    // The positive control: the filter is not returning nothing. It keeps the editing tools, which is what a
    // subagent is for, and it does keep `project_status` (read-only context, no worktree-specific port).
    expect(names).toContain("write_file");
    expect(names).toContain("edit_file");
    expect(names).toContain("execute_command");
    expect(names).toContain("project_status");
  });

  it("drops the tools bound to the parent's ports: build, deploy, preview, browser, scaffold", () => {
    // Proof that the ports are wired: without the filter, these tools *would* be offered.
    expect(unfilteredNames()).toEqual(expect.arrayContaining(["build_project", "publish_preview", "browser_snapshot"]));

    const names = subagentToolsFor(contextWithPort()).map((tool) => tool.definition.name);
    expect(names).not.toContain("build_project");
    expect(names).not.toContain("install_dependencies");
    expect(names).not.toContain("ensure_netlify_config");
    expect(names).not.toContain("publish_preview");
    expect(names).not.toContain("preview_status");
    expect(names).not.toContain("scaffold_project");
    expect(names.some((name) => name.startsWith("browser_"))).toBe(false);
    // And it kept something: a filter that returned nothing would satisfy every assertion above.
    expect(names).toContain("write_file");
  });
});
