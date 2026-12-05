/**
 * The boot-time git acquisition, and the gate that stops delegation racing it.
 *
 * Two facts, and the second is the defect this file exists to prevent:
 *
 * 1. **`initialize()` starts the acquisition but does not wait for it.** A cold install is ~5
 *    minutes (`src/env/git-provision.ts`); awaiting it would make every first boot five minutes
 *    slower to acquire a tool the session may never call.
 * 2. **That creates a race, so the first git command waits.** A user can ask for a subagent while
 *    git is still installing. Without the gate every `git` call fails during the window, the task
 *    is classified as "there is no git here", and delegation degrades to an unisolated run on a
 *    machine that is about to have a perfectly good git. `environmentGitPort` therefore awaits
 *    `ensureGit()` before its first command.
 */

import { describe, expect, it, vi } from "vitest";

import { GitProvisioner } from "../src/env/git-provision";
import { environmentGitPort } from "../src/agent/subagent-runner";
import type { ExecutionEnvironment } from "../src/env/execution";
import { FakeEnvironment } from "../src/env/fake-environment";

const INSTALL = "sudo -n apt-get update && sudo -n apt-get install -y git";
const PROBE = "git --version 2>/dev/null || echo GIT_MISSING";

/** A fake guest whose git appears only after the install command runs. */
async function guest(): Promise<FakeEnvironment> {
  let installed = false;
  const env = new FakeEnvironment({
    handlers: {
      [INSTALL]: () => {
        installed = true;
        return { stdout: "installed\n", exitCode: 0 };
      },
    },
  });
  env.script(PROBE, () => ({
    stdout: installed ? "git version 2.47.3" : "GIT_MISSING",
    exitCode: 0,
  }));
  // `executeArgv` joins its argv into one command string, so the port's calls need handlers of
  // their own — a script for `git --version` does not answer `git status`.
  for (const command of [
    "git rev-parse --show-toplevel",
    "git status",
    "git log",
  ]) {
    env.script(command, () => ({ stdout: "/workspace\n", exitCode: 0 }));
  }
  await env.initialize();
  return env;
}

describe("environmentGitPort waits for the boot-time install", () => {
  it("does not report 'no git' for the window while git is still installing", async () => {
    const env = await guest();
    let release: (() => void) | null = null;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    // TypeScript's control-flow analysis cannot see the assignment inside the executor, so `release`
    // is narrowed to `null` there; read it through a variable of the declared type to call it.
    const resume = release as (() => void) | null;

    // An environment whose `ensureGit` is still running: exactly the state a user is in during the
    // first five minutes.
    const slow: ExecutionEnvironment & { ensureGit: () => Promise<unknown> } = Object.assign(env, {
      ensureGit: async () => {
        await blocked;
        // The install finished while the first command waited for it.
        await new GitProvisioner(env).ensure();
        return null;
      },
    });

    const git = environmentGitPort(slow);
    let settled = false;
    const run = git.run(["rev-parse", "--show-toplevel"], { cwd: "/workspace" }).then((result) => {
      settled = true;
      return result;
    });

    // Give the call a turn to reach the gate; it must still be waiting.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    resume?.();
    const result = await run;

    // And then it succeeds, because the gate waited instead of racing.
    expect(result.code).toBe(0);
  });

  it("calls ensureGit once, not once per command", async () => {
    const env = await guest();
    const ensureGit = vi.fn(async () => null);
    const port = environmentGitPort(Object.assign(env, { ensureGit }));

    await port.run(["status"], { cwd: "/workspace" });
    await port.run(["status"], { cwd: "/workspace" });
    await port.run(["log"], { cwd: "/workspace" });

    // A version that awaited per call would be correct but would re-enter a settled promise on
    // every git command in the run.
    expect(ensureGit).toHaveBeenCalledTimes(1);
  });

  it("still runs the command when the acquisition failed, so the real error is reported", async () => {
    const env = await guest();
    const port = environmentGitPort(
      Object.assign(env, {
        ensureGit: async () => {
          throw new Error("apt could not reach the mirror");
        },
      }),
    );

    // The gate swallows the acquisition failure on purpose: the git command then reports git's own
    // error, and `isMissingRepository` decides what to do. Swallowing it silently would be a bug,
    // so this asserts the *command still ran* rather than that nothing happened.
    const result = await port.run(["rev-parse", "--show-toplevel"], { cwd: "/workspace" });
    expect(result.code).not.toBeNull();
    expect(
      env.calls.some((call) => call.method === "execute" && call.command === "git rev-parse --show-toplevel"),
    ).toBe(true);
  });

  it("works with an environment that has no ensureGit at all (a test double)", async () => {
    const env = await guest();
    // No `ensureGit`: the port must not require a capability the interface does not have.
    const result = await environmentGitPort(env).run(["status"], { cwd: "/workspace" });
    expect(result.code).toBe(0);
  });
});
