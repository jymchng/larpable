/**
 * A session with a real subagent host behind it (PRD 09 §4, §7, §8, §10, §22 "acceptance").
 *
 * The point of this file is the call path, not the libraries. `spawn_subagent` and the host have their own
 * tests; what was missing until now was a session that *builds* the host, offers the tool, and actually runs
 * an agent loop per task. So the headline test drives one end to end: a foreground conversation calls
 * `spawn_subagent`, a subagent works in its worktree through real tools, and the foreground's tool result
 * carries what git said about it.
 *
 * Two things are doubles and both are named in the test that uses them:
 * - **git** — a `GitPort` answering `rev-parse`, `worktree add`, `status`, `diff` and `log`, because a real
 *   repository is not what proves the wiring.
 * - **the model** — one provider that answers foreground requests and subagent requests from separate
 *   scripts, told apart by the system prompt. That is the only way to drive two conversations through one
 *   session in a deterministic test.
 */

import { describe, expect, it } from "vitest";

import { createAgentSession } from "../src/agent/session";
import { subagentDelegationFor } from "../src/ui/delegation";
import { DEFAULT_SUBAGENT_PREFERENCES } from "../src/ui/preferences";
import { toolsFor } from "../src/agent/tools";
import type { DeviceFix, DeviceLocationPort } from "../src/agent/tools/types";
import { ProcessRegistry } from "../src/agent/tools/processes";
import { FakeEnvironment } from "../src/env/fake-environment";
import type { GitPort } from "../src/agent/worktree";
import type { HostEvent, RunnerOutcome, SubagentRunner } from "../src/agent/subagent-host";
import type {
  ConversationMessage,
  GenerateOptions,
  LLMProvider,
  LLMResponse,
  ToolDefinition,
} from "../src/llm/types";

const WORKSPACE = "/workspace";
const BRANCH = "agent/auth-add-a-login-form";
const WORKTREE_PATH = `${WORKSPACE}/.worktrees/auth-add-a-login-form`;

/** A git port answering the commands the host and the runner ask, recording what was asked. */
function fakeGit(): GitPort & { commands: string[] } {
  const commands: string[] = [];
  return {
    commands,
    async run(args, options) {
      const key = args.join(" ");
      commands.push(`${key} @ ${options.cwd}`);
      if (key === "rev-parse --show-toplevel") return { code: 0, stdout: `${WORKSPACE}\n`, stderr: "" };
      if (key.startsWith("worktree add")) return { code: 0, stdout: "", stderr: "" };
      if (key === "status --porcelain") return { code: 0, stdout: " M src/auth.ts\n", stderr: "" };
      if (key === `diff --name-only HEAD ${BRANCH}`) return { code: 0, stdout: "src/auth.ts\n", stderr: "" };
      if (key === `log --format=%H HEAD..${BRANCH}`) {
        return { code: 0, stdout: "0123456789abcdef0123456789abcdef01234567\n", stderr: "" };
      }
      // `git worktree list` and anything else the test does not care about.
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}

interface Turn {
  text?: string;
  toolCalls?: { id?: string; name: string; arguments?: Record<string, unknown> }[];
}

/**
 * A provider with one script per speaker.
 *
 * The foreground's system prompt does not contain the word "subagent"; the subagent's does (it is told it is
 * one). That is a real property of the two prompts, not a test-only flag, so the dispatch is honest — and the
 * assertion that both scripts were consumed proves both conversations actually ran.
 */
function twoConversations(options: {
  foreground: readonly Turn[];
  subagent: readonly Turn[];
}): LLMProvider & { foregroundCalls: number; subagentCalls: number } {
  let foregroundIndex = 0;
  /**
   * Per-conversation counters for subagents, keyed by the task's own instruction.
   *
   * A single counter would break the moment two subagents ran: the second one's first turn would land on the
   * previous conversation's last scripted turn, so it would never ask for a tool and the test would be
   * measuring the harness rather than the code. The key is the user message the host built from the task,
   * which is exactly one conversation's identity.
   */
  const subagentIndexes = new Map<string, number>();
  const provider = {
    id: "two-conversations",
    model: "two-conversations",
    foregroundCalls: 0,
    subagentCalls: 0,
    async generate(
      messages: readonly ConversationMessage[],
      _tools: readonly ToolDefinition[],
      generateOptions: GenerateOptions = {},
    ): Promise<LLMResponse> {
      const system = messages.find((message) => message.role === "system");
      const isSubagent = typeof system?.content === "string" && system.content.includes("You are a subagent");
      const script = isSubagent ? options.subagent : options.foreground;
      const key = isSubagent ? String(messages.find((message) => message.role === "user")?.content ?? "") : "";
      const index = isSubagent ? (subagentIndexes.get(key) ?? 0) : foregroundIndex++;
      if (isSubagent) subagentIndexes.set(key, index + 1);
      if (isSubagent) provider.subagentCalls += 1;
      else provider.foregroundCalls += 1;
      const turn = script[Math.min(index, script.length - 1)];
      if (generateOptions.signal?.aborted === true) throw new Error("cancelled");
      const calls = (turn?.toolCalls ?? []).map((call, position) => ({
        id: call.id ?? `${isSubagent ? "sub" : "fg"}-${String(index)}-${String(position)}`,
        name: call.name,
        arguments: JSON.stringify(call.arguments ?? {}),
      }));
      const text = turn?.text ?? "";
      if (text.length > 0) generateOptions.onText?.(text);
      return { text, toolCalls: calls, finishReason: calls.length > 0 ? "tool_calls" : "stop", raw: {} };
    },
  };
  return provider;
}

async function readyEnvironment(): Promise<FakeEnvironment> {
  const env = new FakeEnvironment({ workspacePath: WORKSPACE, tree: { "package.json": "{}" } });
  await env.initialize();
  return env;
}

function names(session: { tools: readonly { definition: { name: string } }[] }): string[] {
  return session.tools.map((tool) => tool.definition.name);
}

describe("a session with delegation built in", () => {
  it("offers spawn_subagent by default, and the agent can actually run a subagent end to end", async () => {
    const environment = await readyEnvironment();
    const git = fakeGit();
    const provider = twoConversations({
      foreground: [
        {
          text: "I will delegate the login form.",
          toolCalls: [
            {
              id: "spawn-1",
              name: "spawn_subagent",
              arguments: {
                tasks: [{ id: "auth", title: "Add a login form", instructions: "Create src/auth.ts with a login helper." }],
              },
            },
          ],
        },
        { text: "The subagent added src/auth.ts." },
      ],
      subagent: [
        {
          text: "Creating src/auth.ts.",
          toolCalls: [
            { name: "write_file", arguments: { path: "src/auth.ts", content: "export const login = (): void => undefined;" } },
          ],
        },
        { text: "Created src/auth.ts." },
      ],
    });

    const session = createAgentSession({
      provider,
      environment,
      delegation: { worktrees: { git }, waitMs: 5_000, maxConcurrent: 2 },
    });

    // The capability is in the tool list the model is given — the half `subagent-tools.test.ts` cannot prove,
    // because it tests `toolsFor` against a hand-built context rather than a session.
    expect(names(session)).toContain("spawn_subagent");
    expect(names(session)).toContain("list_subagents");
    expect(session.subagents).not.toBeNull();

    const result = await session.send("Add a login form, delegating it.");

    // The foreground's tool result carries the settlement, which is what the model reads next.
    const spawnExecution = result.executions.find((execution) => execution.name === "spawn_subagent");
    expect(spawnExecution?.ok).toBe(true);
    expect(spawnExecution?.content).toContain("auth");
    expect(spawnExecution?.content).toContain("src/auth.ts");
    // §10: evidence, not prose. The commit came from git's log, and the test report says nothing passed.
    expect(spawnExecution?.content).toContain("0123456789ab");

    // The subagent really ran: its own scripted turns were consumed, and its file landed in its worktree.
    expect(provider.subagentCalls).toBeGreaterThan(0);
    expect(new TextDecoder().decode(environment.workspace().readFile("/.worktrees/auth-add-a-login-form/src/auth.ts"))).toBe(
      "export const login = (): void => undefined;",
    );

    // The worktree was asked for through the git port, and the branch is the one §8.2 derives.
    expect(git.commands.some((command) => command.startsWith("worktree add -b agent/auth-add-a-login-form"))).toBe(true);

    // The tree is settled and terminal, and the host reports one task rather than two.
    expect(session.subagents?.tree()).toHaveLength(1);
    expect(session.subagents?.tree()[0]?.status).not.toBe("running");
    expect(session.subagents?.counts().running).toBe(0);
  });

  it("runs two delegated tasks as two worktrees, so neither writes into the other's tree", async () => {
    const environment = await readyEnvironment();
    const provider = twoConversations({
      foreground: [
        {
          text: "Delegating both.",
          toolCalls: [
            {
              id: "spawn-2",
              name: "spawn_subagent",
              arguments: {
                tasks: [
                  { id: "one", title: "Write one", instructions: "Create src/one.ts." },
                  { id: "two", title: "Write two", instructions: "Create src/two.ts." },
                ],
              },
            },
          ],
        },
        { text: "Both delegated." },
      ],
      subagent: [
        // Every subagent gets this same script; the task id is not in the prompt it can read, so both write
        // both files. That is fine: what is asserted is that each wrote inside its own worktree.
        {
          text: "Writing.",
          toolCalls: [
            { name: "write_file", arguments: { path: "one.ts", content: "one" } },
            { name: "write_file", arguments: { path: "two.ts", content: "two" } },
          ],
        },
        { text: "Wrote both." },
      ],
    });

    const session = createAgentSession({
      provider,
      environment,
      delegation: { worktrees: { git: fakeGit() }, waitMs: 5_000, maxConcurrent: 2 },
    });

    await session.send("Write two small files in parallel.");

    const tree = session.subagents?.tree() ?? [];
    expect(tree).toHaveLength(2);
    const branches = session.subagents?.branches() ?? new Map<string, string>();
    expect(new Set(branches.values()).size).toBe(2);
    for (const branch of branches.values()) {
      const directory = branch.replace("agent/", "");
      expect(new TextDecoder().decode(environment.workspace().readFile(`/.worktrees/${directory}/one.ts`))).toBe("one");
      expect(new TextDecoder().decode(environment.workspace().readFile(`/.worktrees/${directory}/two.ts`))).toBe("two");
    }
  });

  it("is off when delegation is null, and then spawn_subagent is not offered at all (§15)", async () => {
    const environment = await readyEnvironment();
    const provider = twoConversations({ foreground: [{ text: "Hello." }], subagent: [{ text: "unused" }] });

    const session = createAgentSession({ provider, environment, delegation: null });

    expect(names(session)).not.toContain("spawn_subagent");
    expect(names(session)).not.toContain("list_subagents");
    expect(session.subagents).toBeNull();
    // The positive control for "not offered": the rest of the tool set is still there.
    expect(names(session)).toContain("write_file");
    // And the prompt agrees with the tool list, which is the rule `session.ts` opens with.
    expect(session.systemPrompt).not.toContain("`spawn_subagent`");
  });

  it("does not offer delegation when the user's switch is off, even though a host could exist", async () => {
    const environment = await readyEnvironment();
    const provider = twoConversations({ foreground: [{ text: "Hello." }], subagent: [{ text: "unused" }] });

    // How the app says "off": `subagents: null` from `subagentPortFor` (§15). The `delegation` config is
    // still supplied here on purpose — an explicit off must win over a configured host, and the earlier
    // version of this test passed `subagents: null` with no host at all, so it could not have noticed.
    const session = createAgentSession({
      provider,
      environment,
      subagents: null,
      delegation: { worktrees: { git: fakeGit() } },
    });

    expect(names(session)).not.toContain("spawn_subagent");
    expect(names(session)).not.toContain("list_subagents");
    expect(session.subagents).not.toBeNull();
    expect(session.context.subagents).toBeNull();
    expect(session.systemPrompt).not.toContain("`spawn_subagent`");
  });

  it("adds the delegation tools to an explicit tool list the caller computed before the host existed", async () => {
    // The app's shape: `useAgentChat` passes a `selectedTools`-filtered list, and it computes that list *before*
    // the session builds the host — so the list cannot contain `spawn_subagent`. Without this, the one real
    // caller would offer no delegation at all, which is the bug this whole change exists to fix.
    const environment = await readyEnvironment();
    const provider = twoConversations({ foreground: [{ text: "Hello." }], subagent: [{ text: "unused" }] });
    const explicit = toolsFor({
      environment,
      root: WORKSPACE,
      build: null,
      netlify: null,
      preview: null,
      browser: null,
      processes: new ProcessRegistry(),
    }).filter((tool) => tool.definition.name !== "spawn_subagent");

    const withHost = createAgentSession({
      provider,
      environment,
      tools: explicit,
      delegation: { worktrees: { git: fakeGit() }, waitMs: 100 },
    });
    expect(names(withHost)).toContain("spawn_subagent");
    expect(names(withHost)).toContain("list_subagents");
    // The caller's own selection is still respected for everything else.
    expect(names(withHost).filter((name) => name === "spawn_subagent")).toHaveLength(1);
    expect(withHost.systemPrompt).toContain("`spawn_subagent`");

    // And with delegation off, the same list gains nothing.
    const off = createAgentSession({ provider, environment, tools: explicit, delegation: null });
    expect(names(off)).not.toContain("spawn_subagent");
  });

  it("shuts the host down on reset, cancelling work that is genuinely running (§13.2)", async () => {
    const environment = await readyEnvironment();
    const events: HostEvent[] = [];

    /**
     * A runner whose one run never settles, so a task is *really* running when `reset()` is called.
     *
     * An earlier version of this test had no task at all and asserted `counts().running === 0` — which was
     * true with and without the shutdown, so it passed against a `reset()` that did nothing. The observable
     * here is the abort signal the runner was handed, which only `shutdown()` reaches.
     */
    let seenSignal: AbortSignal | null = null;
    const runner: SubagentRunner = {
      run({ signal }) {
        seenSignal = signal;
        return new Promise<RunnerOutcome>(() => {
          // Deliberately never resolves: the point is that it is still running at `reset()`.
        });
      },
    };

    const session = createAgentSession({
      provider: twoConversations({ foreground: [{ text: "Hello." }], subagent: [{ text: "unused" }] }),
      environment,
      delegation: { worktrees: { git: fakeGit() }, onEvent: (event) => events.push(event), runner },
    });
    expect(session.subagents).not.toBeNull();

    session.subagents!.submit(null, [{ id: "slow", prompt: "Takes for ever" }]);
    // The host allocates the worktree before it calls the runner, so this awaits real microtasks and a tick.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.subagents!.counts().running).toBe(1);
    expect(seenSignal).not.toBeNull();
    expect(seenSignal!.aborted).toBe(false);

    session.reset();

    // `shutdown` aborts before it returns its promise, so the signal is already aborted here…
    expect(seenSignal!.aborted).toBe(true);
    // …and the registry records the decision. The run's own promise never settles (the runner above ignores
    // its signal on purpose), so the status — not the gate's count — is the fact `reset()` can guarantee
    // synchronously, and the one a UI reads.
    expect(session.subagents!.tree().map((entry) => entry.status)).toEqual(["cancelled"]);
  });
});

/**
 * The join that no other file covers: `subagentDelegationFor` is what the *app* uses to turn the
 * Settings → Agents switch into session options (`App.tsx:363`, passed at `App.tsx:388`), and
 * `createAgentSession` is what consumes it. Each was tested alone — `subagent-preferences.test.ts`
 * for the derivation, the tests above for the session given a hand-written `delegation` literal —
 * which is exactly the shape that let PRD 09 sit as a library for months: every part green, the
 * seam untested. These two tests close it by feeding the derivation's *output* straight in.
 */
describe("the app's own derivation, fed into a real session", () => {
  it("offers the delegation tools when the switch is on, without a hand-written delegation literal", async () => {
    const environment = await readyEnvironment();
    const provider = twoConversations({ foreground: [{ text: "Nothing to do." }], subagent: [] });

    // Exactly what `App.tsx` computes from `preferences.subagents`.
    // Deliberately NOT `DEFAULT_MAX_CONCURRENT` (3). A first version asserted 3 and the mutation that
    // dropped the caller's limit altogether still passed, because 3 is the gate's own default — the
    // assertion could not tell "passed through" from "absent". 5 can only come from the caller.
    const delegation = subagentDelegationFor({ ...DEFAULT_SUBAGENT_PREFERENCES, enabled: true, maxConcurrent: 5 });
    expect(delegation).not.toBeNull();

    const session = createAgentSession({ provider, environment, delegation: { ...delegation!, worktrees: { git: fakeGit() } } });

    expect(names(session)).toContain("spawn_subagent");
    expect(names(session)).toContain("list_subagents");
    expect(session.subagents).not.toBeNull();
    // §7: the limit the user chose is the one the gate got, not the default.
    expect(session.subagents?.counts().max).toBe(5);
    session.reset();
  });

  it("offers neither tool when the user turns the switch off, because the derivation returns null", async () => {
    const environment = await readyEnvironment();
    const provider = twoConversations({ foreground: [{ text: "Nothing to do." }], subagent: [] });

    const delegation = subagentDelegationFor({ ...DEFAULT_SUBAGENT_PREFERENCES, enabled: false });
    expect(delegation).toBeNull();

    const session = createAgentSession({ provider, environment, delegation });

    // §15: off means the model is never told the tools exist — not "offered and then refused".
    expect(names(session)).not.toContain("spawn_subagent");
    expect(names(session)).not.toContain("list_subagents");
    expect(session.subagents).toBeNull();
  });
});

describe("device_location reaches a real session (user goal: the agent can ask for the device's location)", () => {
  /**
   * The point of these two is that `device_location` is not merely *defined*: the path the app takes
   * (`createAgentSession` → `toolsFor` → the prompt) has to carry it, and the port's absence has to
   * remove it. A tool that exists but is never offered to the model is the failure mode this file
   * exists to rule out.
   */
  const fix: DeviceFix = {
    ok: true,
    latitude: 51.5,
    longitude: -0.12,
    accuracyMetres: 100,
    precision: "coarse",
    timestamp: 1_700_000_000_000,
  };
  const locationPort: DeviceLocationPort = { currentPosition: async () => fix };

  it("offers the tool and announces it in the prompt once location is wired", async () => {
    const environment = await readyEnvironment();
    const session = createAgentSession({
      provider: twoConversations({ foreground: [{ text: "Hi." }], subagent: [] }),
      environment,
      deviceLocation: locationPort,
    });

    expect(names(session)).toContain("device_location");
    // The prompt must warn about the permission dialog: it is the one tool whose cost lands on the
    // user. Asserting the *warning*, not just the name — a mutation that dropped the whole
    // announcement survived an earlier version of this test that only looked for "`device_location`",
    // because the name also appears in the tools list the prompt is built from.
    expect(session.systemPrompt).toMatch(/\*\*permission prompt\*\*/);
    expect(session.systemPrompt).toMatch(/do not ask again/i);
  });

  it("does not offer it when the caller has no way to prompt", async () => {
    const environment = await readyEnvironment();
    const session = createAgentSession({
      provider: twoConversations({ foreground: [{ text: "Hi." }], subagent: [] }),
      environment,
      deviceLocation: null,
    });

    expect(names(session)).not.toContain("device_location");
    // And the prompt says nothing about asking, so the model is never told it can.
    expect(session.systemPrompt).not.toContain("`device_location`");
  });

  it("runs the tool through the session's own context, so the prompt and the tool agree", async () => {
    const environment = await readyEnvironment();
    const calls: string[] = [];
    const session = createAgentSession({
      provider: twoConversations({ foreground: [{ text: "Hi." }], subagent: [] }),
      environment,
      deviceLocation: {
        currentPosition: async ({ precision }) => {
          calls.push(precision);
          return fix;
        },
      },
    });

    const tool = session.tools.find((candidate) => candidate.definition.name === "device_location");
    expect(tool).toBeDefined();
    const result = await tool!.run({ precision: "coarse" }, session.context ?? ({} as never));
    expect(calls).toEqual(["coarse"]);
    expect(result.ok).toBe(true);
  });
});
