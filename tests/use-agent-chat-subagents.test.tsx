// @vitest-environment jsdom

/**
 * The subagent surface of `useAgentChat` (PRD 09 §14).
 *
 * The panel renders from `subagentTree`/`subagentWorktrees`/`subagentCounts`, and it must be the *host's*
 * data: the session builds the host lazily on the first turn, so anything captured before that is the null
 * from before a session existed. These tests pin the three properties the panel depends on:
 *
 *   1. the host is read from the session, not from the `subagents` port option (a common mix-up, because
 *      both are called `subagents` in different places);
 *   2. the tree is re-read when the host reports a change — not once at mount;
 *   3. there is no host before a session exists, and the pane gets an empty but usable value rather than a
 *      throw or `undefined`.
 */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { defaultSettings } from "../src/llm/settings";
import { useAgentChat, type AgentChatControl } from "../src/ui/use-agent-chat";
import type { RegistryTask } from "../src/agent/task-registry";

/**
 * A fake host, exactly as wide as the hook uses it.
 *
 * `subscribe` is recorded rather than stored on the session mock so a test can fire a change *after* mount
 * and assert the hook re-read. Without that, a synchronous `tree()` read at mount passes and a frozen panel
 * still looks correct.
 */
function fakeHost(tasks: RegistryTask[] = []) {
  const listeners = new Set<() => void>();
  let current = tasks;
  return {
    tree: vi.fn(() => current),
    counts: vi.fn(() => ({ running: 1, queued: 2, max: 4 })),
    worktrees: vi.fn(() => new Map([["t1", { branch: "agent/t1-a", path: "/w/.worktrees/t1" }]])),
    activity: vi.fn(() => new Map([["t1", { entries: [{ kind: "tool", name: "read_file", summary: "src/a.ts" }], dropped: 0 }]])),
    cancel: vi.fn(async () => undefined),
    // §14.5: the hook reads these two to build the git command. The branch is what makes a task diffable at
    // all, and the base commit is the other end of the range.
    branches: vi.fn(() => new Map([["t1", "agent/t1-a"]])),
    baseCommitOf: vi.fn((taskId: string) => (taskId === "t1" ? "abc1234" : null)),
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    /** Replace the tree and notify, the way the real host does on a lifecycle change. */
    update(next: RegistryTask[]) {
      current = next;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

/** A session built by the mock, with a host attached when the test asked for one. */
type FakeSession = {
  /** The real `AgentSession` calls this field `subagents`; the hook reads exactly that name. */
  subagents: ReturnType<typeof fakeHost> | null;
  send: () => Promise<unknown>;
  tools: readonly unknown[];
  messages: () => readonly unknown[];
  reset: () => void;
};

const built: FakeSession[] = [];
/** Every options object `createAgentSession` was called with, so a test can assert the key's presence. */
const sessionOptions: { subagents?: unknown }[] = [];

vi.mock("../src/agent/session", () => ({
  createAgentSession: vi.fn((options: { delegation?: unknown; subagents?: unknown }) => {
    sessionOptions.push(options);
    // Only a session that was *given* delegation gets a host — the same rule as the real one.
    const host = options.delegation === undefined || options.delegation === null ? null : fakeHost();
    const session: FakeSession = {
      subagents: host,
      send: vi.fn(async () => ({ stop: "complete", reason: "Done", claims: { ok: true } })),
      tools: [],
      messages: () => [],
      reset: vi.fn(),
    };
    built.push(session);
    return session;
  }),
}));

vi.mock("../src/llm/settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/llm/settings")>();
  return { ...actual, createProvider: vi.fn(() => ({})) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let control: AgentChatControl | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  control = null;
  built.length = 0;
  sessionOptions.length = 0;
});

function Probe({
  environment,
  delegation,
  port,
}: {
  environment: FakeEnvironment;
  delegation?: unknown;
  port?: unknown;
}) {
  control = useAgentChat({
    environment,
    settings: { ...defaultSettings(), apiKey: "test-key" },
    ...(delegation === undefined ? {} : { delegation: delegation as never }),
    ...(port === undefined ? {} : { subagents: port as never }),
  });
  return null;
}

async function mount(environment: FakeEnvironment, delegation?: unknown, port?: unknown): Promise<void> {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <Probe
        environment={environment}
        {...(delegation === undefined ? {} : { delegation })}
        {...(port === undefined ? {} : { port })}
      />,
    );
    await Promise.resolve();
  });
}

async function send(): Promise<void> {
  await act(async () => {
    control!.send("hello");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function task(id: string): RegistryTask {
  // The panel only reads these fields, so a minimal object is enough and avoids inventing a real lifecycle.
  return { id, parentId: null, title: id, status: "running", prompt: id, result: null, lastProblem: null } as unknown as RegistryTask;
}

describe("useAgentChat subagent surface", () => {
  it("has no host before a session exists, and still offers a usable empty tree", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mount(environment);

    // No turn has run, so nothing has built a session: the panel must not crash or see `undefined`.
    expect(control!.subagents).toBeNull();
    expect(control!.subagentTree).toEqual([]);
    expect(control!.subagentCounts).toEqual({ running: 0, queued: 0, max: 0 });
    expect(control!.subagentWorktrees.size).toBe(0);
    expect(control!.subagentActivity.size).toBe(0);
  });

  it("exposes the host the session built", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mount(environment, { maxConcurrent: 4 });
    await send();

    expect(built).toHaveLength(1);
    // Not merely non-null: it must be the session's own host, or cancel and tree would disagree.
    expect(control!.subagents).toBe(built[0]!.subagents as never);
    expect(control!.subagentCounts).toEqual({ running: 1, queued: 2, max: 4 });
    expect(control!.subagentWorktrees.get("t1")?.branch).toBe("agent/t1-a");
    // §14.2/§14.3: the events come from the same host and the same version counter as the tree.
    expect(control!.subagentActivity.get("t1")?.entries).toEqual([
      { kind: "tool", name: "read_file", summary: "src/a.ts" },
    ]);
  });

  it("re-reads the tree when the host reports a change", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mount(environment, { maxConcurrent: 4 });
    await send();

    const host = built[0]!.subagents!;
    // Empty at first, which is what a mount-time read would also produce — hence the change below.
    expect(control!.subagentTree).toEqual([]);
    expect(host.subscribe).toHaveBeenCalled();

    await act(async () => {
      host.update([task("t1")]);
      await Promise.resolve();
    });

    // The assertion that fails if the hook reads the tree once and never subscribes.
    expect(control!.subagentTree.map((entry) => entry.id)).toEqual(["t1"]);
    // The read count is deliberately not pinned: the effect re-seeds once on subscribe (a task may have
    // settled between the session being built and the listener attaching), so an exact count asserts an
    // implementation detail and would fail for a harmless extra pass. What matters is that a read happened
    // *after* the change, which is what the tree assertion above shows.
    expect(host.tree.mock.calls.length).toBeGreaterThan(1);
  });

  it("unsubscribes from the host on unmount", async () => {
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mount(environment, { maxConcurrent: 4 });
    await send();

    const host = built[0]!.subagents!;
    expect(host.listenerCount()).toBe(1);
    act(() => root!.unmount());
    root = null;

    expect(host.listenerCount()).toBe(0);
  });
});

describe("the app's own options reach the session (found in a real browser, not in jsdom)", () => {
  it("does not turn delegation off by coercing an absent port to null", async () => {
    // The bug this pins: `subagents: current.subagents ?? null` passed an explicit `null` when the app had
    // no port to give, and `session.ts` reads `options.subagents === null` as §15's "delegation off" — a
    // switch the user owns. So delegation was off for *every* app caller, `spawn_subagent` was never in the
    // tool set, and nothing anywhere looked wrong: an absent tool is indistinguishable from a tool the model
    // chose not to use. A real browser run is what found it (28 tools once fixed).
    const environment = new FakeEnvironment();
    await environment.initialize();
    await mount(environment); // no port, no delegation — exactly the app's shape
    await send();

    const options = sessionOptions[0]!;
    // The distinction that matters: the key must be ABSENT, not present-and-null.
    expect("subagents" in options).toBe(false);
  });

  it("still passes an explicit port through when one is supplied", async () => {
    // The other direction, so the fix cannot be "stop passing `subagents` altogether".
    const environment = new FakeEnvironment();
    await environment.initialize();
    const port = { host: {} as never };
    await mount(environment, undefined, port);
    await send();

    expect(sessionOptions[0]!.subagents).toBe(port);
  });
});

/**
 * §14.5 "inspect diffs", end to end through the hook.
 *
 * The panel test proves the diff *renders*; this proves it can be *obtained* — that `requestSubagentDiff` builds
 * a real `git diff` command from the host's branch and base commit, runs it on the guest, and turns stdout into
 * the shape the panel draws. Without this the panel's `diffs` prop had no producer, and the whole surface was
 * unreachable code.
 *
 * `FakeEnvironment` records every command it runs, so "did it reach the guest" is asserted on the actual argv
 * rather than on a spy placed where the bug would be.
 */
describe("useAgentChat §14.5 diff inspection", () => {
  /** A real `git diff -M --find-renames <base> <branch>` output, as measured from a scratch repository. */
  const REAL_DIFF = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,2 @@",
    " const a = 1;",
    "-const b = 2;",
    "+const b = 3;",
    "",
  ].join("\n");

  async function withProject(script: { stdout?: string; stderr?: string; exitCode?: number }): Promise<FakeEnvironment> {
    const environment = new FakeEnvironment();
    await environment.initialize();
    // `executeArgv("git", …)` funnels into `execute("git …")`, so one script covers the whole command.
    environment.script("git diff -M --find-renames abc1234 agent/t1-a", {
      stdout: script.stdout ?? "",
      stderr: script.stderr ?? "",
      exitCode: script.exitCode ?? 0,
    });
    return environment;
  }

  it("runs the diff on the guest, against the task's own base commit and branch", async () => {
    const environment = await withProject({ stdout: REAL_DIFF });
    await mount(environment, { maxConcurrent: 4 });
    await send();

    await act(async () => {
      control!.requestSubagentDiff("t1");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const command = "git diff -M --find-renames abc1234 agent/t1-a";
    expect(environment.calls.some((call) => call.method === "execute" && call.command === command)).toBe(true);

    const view = control!.subagentDiffs.get("t1");
    expect(view?.ok).toBe(true);
    if (view === null || view === undefined || !view.ok) return;
    expect(view.files).toHaveLength(1);
    expect(view.files[0]?.path).toBe("src/a.ts");
    expect(view.files[0]?.added).toBe(1);
    expect(view.files[0]?.removed).toBe(1);
    expect(view.truncated).toBe(false);
  });

  it("reports a git failure as a stated reason, never as an empty diff", async () => {
    // The failure a reviewer must not misread: "I could not look" and "nothing changed" lead to opposite
    // decisions, and an empty `files: []` would be read as the second.
    const environment = await withProject({ stderr: "fatal: bad revision 'agent/t1-a'", exitCode: 128 });
    await mount(environment, { maxConcurrent: 4 });
    await send();

    await act(async () => {
      control!.requestSubagentDiff("t1");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const view = control!.subagentDiffs.get("t1");
    expect(view?.ok).toBe(false);
    if (view === null || view === undefined || view.ok) return;
    expect(view.reason).toContain("128");
    expect(view.reason).toContain("bad revision");
  });

  it("says why it cannot diff a task with no branch instead of running git at all", async () => {
    // A branchless task (§8 cannot be honoured without a repository) has no branch to diff. Guessing one would
    // produce a diff of the wrong thing, so this is a stated gap.
    const environment = await withProject({ stdout: REAL_DIFF });
    await mount(environment, { maxConcurrent: 4 });
    await send();
    const before = environment.calls.length;

    await act(async () => {
      control!.requestSubagentDiff("not-in-the-host");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const view = control!.subagentDiffs.get("not-in-the-host");
    expect(view?.ok).toBe(false);
    if (view === null || view === undefined || view.ok) return;
    expect(view.reason).toContain("without its own branch");
    expect(environment.calls.length).toBe(before);
  });

  it("marks the diff truncated when the guest cut the output", async () => {
    // `truncated` is the guest's own report, forwarded rather than guessed: a bounded read that does not say it
    // is bounded lets a reviewer approve a part while believing it is the whole. This needs an environment that
    // *can* report truncation — the shared fake could not, which is why this assertion did not exist before.
    const environment = new FakeEnvironment();
    await environment.initialize();
    environment.script("git diff -M --find-renames abc1234 agent/t1-a", { stdout: REAL_DIFF, truncated: true });
    await mount(environment, { maxConcurrent: 4 });
    await send();

    await act(async () => {
      control!.requestSubagentDiff("t1");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const view = control!.subagentDiffs.get("t1");
    expect(view?.ok).toBe(true);
    if (view === null || view === undefined || !view.ok) return;
    expect(view.truncated).toBe(true);
  });

  it("does not claim truncation when the guest did not", async () => {
    // The contrasting case, so a hook that hard-coded `true` would fail too.
    const environment = await withProject({ stdout: REAL_DIFF });
    await mount(environment, { maxConcurrent: 4 });
    await send();
    await act(async () => {
      control!.requestSubagentDiff("t1");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const view = control!.subagentDiffs.get("t1");
    expect(view?.ok).toBe(true);
    if (view === null || view === undefined || !view.ok) return;
    expect(view.truncated).toBe(false);
  });

  it("does not start a second guest read for the same task while one is in flight", async () => {
    // A double click on a row, or a re-render with the pointer down, would otherwise race two reads and let an
    // arbitrary one win.
    const environment = await withProject({ stdout: REAL_DIFF });
    await mount(environment, { maxConcurrent: 4 });
    await send();

    await act(async () => {
      control!.requestSubagentDiff("t1");
      control!.requestSubagentDiff("t1");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const runs = environment.calls.filter(
      (call) => call.method === "execute" && call.command.includes("git diff -M --find-renames"),
    );
    expect(runs).toHaveLength(1);
  });
});
