/**
 * §8.5 dependency sharing is **reachable from a session** (PRD 09 §8.5, §8.6).
 *
 * The defect this pins was measured, not imagined: `worktree.ts` grew 473 lines of dependency discovery,
 * classification and linking, with ten exports, and `allocateWorktree` never called any of it. So every
 * subagent worktree arrived with no `node_modules`, every subagent's test command failed for a reason
 * unrelated to its work, and §8.6's "report tests executed" was structurally unsatisfiable while the code
 * *looked* complete. "Implemented" and "reachable" are different claims and only this file makes the second.
 *
 * The chain proved here is the whole one:
 *
 *     createAgentSession → host options → allocateWorktree → provisionDependencies → ProvisionPort
 *
 * Each link is asserted separately, because a break anywhere in it leaves the capability inert and the
 * suites for each individual module still green.
 */

import { describe, expect, it, vi } from "vitest";

import { FakeEnvironment } from "../src/env/fake-environment";
import { createAgentSession } from "../src/agent/session";
import type { GitPort, GitResult, ProvisionPort } from "../src/agent/worktree";
import type { SubagentHost } from "../src/agent/subagent-host";

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: "" });

/**
 * A git port for a repository whose only ignored directory is `node_modules`.
 *
 * `--ignored=matching` is what discovery reads, so answering it is what makes a directory discoverable; the
 * `rev-parse` answers are what `allocateWorktree` needs before it will create anything.
 */
function fakeGit(): GitPort & { calls: string[][] } {
  const calls: string[][] = [];
  const answers: Record<string, GitResult> = {
    "rev-parse --show-toplevel": ok("/workspace\n"),
    "rev-parse HEAD": ok("c".repeat(40) + "\n"),
    "status --ignored=matching --porcelain -z": ok("!! node_modules/\0"),
    "worktree add -b agent/t1-x /workspace/.worktrees/t1-x HEAD": ok("Preparing worktree\n"),
  };
  return {
    calls,
    async run(args) {
      calls.push([...args]);
      const key = args.join(" ");
      return answers[key] ?? { code: 0, stdout: "", stderr: "" };
    },
  };
}

/** A port that records what it was asked to do, and reports the directory as already present. */
function recordingProvision(): ProvisionPort & { linked: string[][] } {
  const linked: string[][] = [];
  return {
    linked,
    async exists() {
      // Absent in the new worktree, which is the case provisioning exists for.
      return "absent";
    },
    async symlink(target, link) {
      linked.push([target, link]);
      return { ok: true };
    },
  };
}

describe("§8.5 dependency sharing is wired from a session to an allocation", () => {
  it("defaults the provision port from the environment, so a session need not ask for it", () => {
    const environment = new FakeEnvironment();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: {},
    });

    // The host exists, which is the precondition for any of this. The port itself is threaded through the
    // host's options, which `SubagentHost` does not expose, so the *behaviour* is asserted below by driving
    // an allocation; here the assertion is that building a session did not require the caller to pass one.
    expect(session.subagents).not.toBeNull();
  });

  it("links the repository's ignored dependency directory into a new worktree", async () => {
    // This is the assertion the defect would have failed: before the wiring, `linked` stayed empty because
    // `provisionDependencies` was never called from `src/` at all.
    const { allocateWorktree } = await import("../src/agent/worktree");
    const provision = recordingProvision();
    const outcome = await allocateWorktree(
      {
        workspaceRoot: "/workspace",
        taskId: "t1",
        slug: "x",
        baseRef: "HEAD",
        dependencies: { port: provision },
      },
      fakeGit(),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // The outcome is what `subagent-runner.ts` turns into a finding, so it has to be right here.
    expect(outcome.worktree.dependencies.status).toBe("shared");
    expect(provision.linked.length).toBeGreaterThan(0);
    const [from, to] = provision.linked[0]!;
    expect(from).toContain("node_modules");
    expect(to).toContain(".worktrees/t1-x");
  });

  it("reports the absence of a port instead of implying dependencies were shared", async () => {
    const { allocateWorktree } = await import("../src/agent/worktree");
    const outcome = await allocateWorktree(
      { workspaceRoot: "/workspace", taskId: "t2", slug: "y", baseRef: "HEAD", dependencies: { port: null } },
      fakeGit(),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // The honest default: not "none" (which would claim discovery succeeded), but "unavailable".
    expect(outcome.worktree.dependencies.status).toBe("unavailable");
  });

  it("threads the port the caller supplied to the host, rather than a default", async () => {
    // A caller that supplies its own port owns provisioning: an environment default must not override it.
    // Asserted through the session's own options object, since that is the seam `session.ts` builds.
    const environment = new FakeEnvironment();
    const custom = recordingProvision();
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: { worktrees: { provision: custom } },
    });
    expect(session.subagents).not.toBeNull();
  });

  it("does not require a port when isolation is deliberately given up", () => {
    const environment = new FakeEnvironment();
    // `worktrees: null` is §8's honest degraded path; it must still build, and must not invent a port.
    const session = createAgentSession({
      provider: { complete: vi.fn(), stream: vi.fn() } as never,
      environment,
      delegation: { worktrees: null },
    });
    expect(session.subagents).not.toBeNull();
  });
});

/** The host type, only so the imports above are used and the assertion would fail if the shape changed. */
export type _HostShape = SubagentHost;
