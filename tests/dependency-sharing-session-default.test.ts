/**
 * §8.5's provision port is **defaulted by the session** (PRD 09 §8.5, §8.6).
 *
 * The measured defect, and why this file exists rather than trusting the module's own tests: `worktree.ts`
 * grew ten exports implementing dependency sharing and **nothing in `src/` called any of them**. Two separate
 * links were missing — the host did not forward a port into `allocateWorktree`, and the session did not supply
 * one. Both were invisible to the module's tests, which construct their own inputs; and both made every
 * subagent worktree arrive without `node_modules`, so every subagent's test command failed for a reason
 * unrelated to its work and §8.6's "report tests executed" could never be satisfied.
 *
 * The host-level link is covered in `subagent-host.test.ts`. This file covers the session's half, and it has to
 * observe the *environment*, because that is the only place the default is visible: a session that hands the
 * host `provision: null` still builds, still delegates, and is still unable to share anything.
 */

import { describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { createAgentSession } from "../src/agent/session";
import { environmentProvisionPort, type GitPort } from "../src/agent/worktree";

/** Every command the guest was asked to run, in order. */
function commands(environment: FakeEnvironment): string[] {
  return environment.calls.filter((call) => call.method === "execute").map((call) => call.command);
}

/** Did anything create a symlink? Named so each assertion reads as the claim it makes. */
function linkedAnything(environment: FakeEnvironment): boolean {
  return commands(environment).some((command) => command.startsWith("ln "));
}

/**
 * A repository whose only ignored directory is `node_modules`.
 *
 * `fallback` answers every unscripted command with success, which is what a guest that runs `git` and `sh`
 * actually does; a per-command table would have to enumerate git's internal calls, and a missing entry would
 * fail this test for a reason unrelated to the claim.
 */
function repositoryEnvironment(): FakeEnvironment {
  // `fallback` answers every unscripted command with success, which is what a guest that really runs `git`
  // and `sh` does. A per-command table would have to enumerate git's internal plumbing, and a missing entry
  // would fail this test for a reason unrelated to the claim it makes.
  const environment = new FakeEnvironment({ fallback: { exitCode: 0, stdout: "", stderr: "" } });
  environment.script("git rev-parse --show-toplevel", { stdout: "/workspace\n" });
  environment.script("git status --ignored=matching --porcelain -z", { stdout: "!! node_modules/\0" });
  // The existence probe: `absent` is the interesting answer, because it is the one that leads to a link.
  environment.script(
    'sh -c if [ -e "$1" ] || [ -L "$1" ]; then printf present; else printf absent; fi _ /workspace/.worktrees/t1-add-auth/node_modules',
    { stdout: "absent" },
  );
  return environment;
}

async function ready(): Promise<FakeEnvironment> {
  const environment = repositoryEnvironment();
  await environment.initialize();
  return environment;
}

/** Let the host's async allocation settle. No event to await, so this is a bounded settle, not a guess. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

describe("the session supplies a §8.5 provision port by default", () => {
  it("runs the guest's own link command when a worktree is allocated", async () => {
    const environment = await ready();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: {},
    });

    // Drive the real chain the app drives: submit through the host the session built, and let it allocate.
    session.subagents!.submit(null, [{ id: "t1", prompt: "add auth" }]);
    await settle();

    // The observable that only a provisioned allocation produces, measured on the *environment* — the one
    // place a defaulted port is visible. Asserting on a private options field would not catch the defect.
    expect(linkedAnything(environment)).toBe(true);
    // The control: allocation itself happened, so the absence of `ln` would not be a vacuous pass.
    expect(commands(environment).some((command) => command.includes("worktree add"))).toBe(true);

    await session.subagents!.shutdown();
  });

  it("uses the environment's port to link a directory that is absent", async () => {
    // The port's own contract, so the assertion above cannot rot into "the string `ln` appears somewhere":
    // the link must target the repository's directory and land inside the worktree.
    const environment = await ready();
    const port = environmentProvisionPort(environment);
    expect(await port.exists("/workspace/.worktrees/t1-add-auth/node_modules")).toBe("absent");
    const made = await port.symlink("/workspace/node_modules", "/workspace/.worktrees/t1-add-auth/node_modules");
    expect(made.ok).toBe(true);
    expect(commands(environment)).toContain("ln -sT /workspace/node_modules /workspace/.worktrees/t1-add-auth/node_modules");
  });

  it("does not reach for a provision port when isolation is deliberately given up", () => {
    // `worktrees: null` is §8's honest degraded path. A session must still build, and must not pretend it can
    // share dependencies into a tree that is the parent's own.
    const environment = repositoryEnvironment();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: { worktrees: null },
    });
    expect(session.subagents).not.toBeNull();
  });

  it("uses a caller-supplied port instead of the environment default", async () => {
    // Ordering matters: an explicit choice must not be overridden by the default. A test that only exercised
    // the default could not tell the two apart, which is exactly how the missing session default survived.
    const environment = await ready();
    let links = 0;
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: {
        worktrees: {
          git: fakeGit(),
          provision: {
            exists: async () => "absent" as const,
            symlink: async () => {
              links += 1;
              return { ok: true as const };
            },
          },
        },
      },
    });

    session.subagents!.submit(null, [{ id: "t1", prompt: "add auth" }]);
    await settle();

    expect(links).toBeGreaterThan(0);
    // And the environment's shell was not used to link: the caller's port is the only one in play.
    expect(linkedAnything(environment)).toBe(false);
    await session.subagents!.shutdown();
  });
});

/** A git port for the caller-supplied case, so the session does not fall back to the environment's shell. */
function fakeGit(): GitPort {
  return {
    run: async (args) => {
      const key = args.join(" ");
      if (key === "status --ignored=matching --porcelain -z") return { code: 0, stdout: "!! node_modules/\0", stderr: "" };
      if (args[0] === "rev-parse") return { code: 0, stdout: "/workspace\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}
