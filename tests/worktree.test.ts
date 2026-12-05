/**
 * PRD 09 §8: git worktree isolation for subagents.
 *
 * These tests exist because §8 calls isolation "a fundamental requirement" and, before this module,
 * nothing in the product ever ran `git worktree add`. A passing unit test here is not enough on its own
 * — but it is the part that can fail for a reason other than a missing browser, so it is the part that
 * gets pinned.
 *
 * Every test that asserts a *refusal* also asserts that the port was not called, because "refused" and
 * "called git and got lucky" are indistinguishable from the return value alone.
 */

import { describe, expect, it } from "vitest";

import {
  WORKTREES_DIR,
  allocateWorktree,
  isMissingRepository,
  isPlausibleBranchName,
  parseWorktreeList,
  planCleanup,
  planWorktree,
  probeGit,
  validateWorktreePath,
  worktreeBranch,
  type GitPort,
  type GitResult,
} from "../src/agent/worktree";

/** A git port that records every command and answers with a scripted result. */
function recordingGit(
  answer: (args: readonly string[]) => GitResult = () => ({ code: 0, stdout: "", stderr: "" }),
): GitPort & { commands: (readonly string[])[] } {
  const commands: (readonly string[])[] = [];
  return {
    commands,
    run: async (args) => {
      commands.push(args);
      return answer(args);
    },
  };
}

const ok = (stdout = ""): GitResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string, code = 128): GitResult => ({ code, stdout: "", stderr });

describe("worktreeBranch (§8.2)", () => {
  it("builds the deterministic agent/<id>-<slug> form the PRD specifies", () => {
    expect(worktreeBranch("abc123", "authentication")).toBe("agent/abc123-authentication");
    expect(worktreeBranch("def456", "user-management")).toBe("agent/def456-user-management");
    expect(worktreeBranch("ghi789", "audit-logging")).toBe("agent/ghi789-audit-logging");
  });

  it("folds anything unnameable into single hyphens rather than leaving it in the branch", () => {
    expect(worktreeBranch("ABC 123", "Fix the: login ^bug^")).toBe("agent/abc-123-fix-the-login-bug");
    expect(worktreeBranch("id__42", "  spaced  out  ")).toBe("agent/id-42-spaced-out");
  });

  it("refuses when either half would be empty, which is the collision case", () => {
    // `agent/--slug`: two tasks whose ids sanitise to nothing would share a branch name.
    expect(worktreeBranch("!!!", "slug")).toBeNull();
    expect(worktreeBranch("id", "  ")).toBeNull();
    expect(worktreeBranch("", "slug")).toBeNull();
  });

  it("drops non-ASCII rather than transliterating, so the transform is lossless to read", () => {
    expect(worktreeBranch("id", "日本語")).toBeNull();
    expect(worktreeBranch("id", "café update")).toBe("agent/id-caf-update");
  });
});

describe("isPlausibleBranchName", () => {
  it("accepts the names this module produces", () => {
    expect(isPlausibleBranchName("agent/abc123-authentication")).toBe(true);
  });

  it("rejects the forms git refuses, so a bad name never reaches a command", () => {
    // Positive control first: each string below differs from an accepted one by one forbidden token.
    expect(isPlausibleBranchName("agent/ok")).toBe(true);
    for (const bad of [
      "agent/has space",
      "agent/tilde~1",
      "agent/caret^",
      "agent/colon:",
      "agent/question?",
      "agent/star*",
      "agent/bracket[",
      "agent/back\\slash",
      "agent/dots..here",
      "agent//double",
      "/leading-slash",
      "trailing-slash/",
      "-leading-dash",
      "trailing-dot.",
      "agent/thing.lock",
    ]) {
      expect(isPlausibleBranchName(bad), bad).toBe(false);
    }
  });
});

describe("validateWorktreePath (§18: worktree paths must be validated)", () => {
  const root = "/workspace";

  it("accepts a single directory directly under .worktrees", () => {
    expect(validateWorktreePath(root, `/workspace/${WORKTREES_DIR}/abc123-authentication`)).toEqual({
      ok: true,
      path: `/workspace/${WORKTREES_DIR}/abc123-authentication`,
    });
  });

  it("refuses a path outside the workspace, which is the escape §18 names", () => {
    const result = validateWorktreePath(root, "/etc/evil");
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain("not inside");
  });

  it("refuses .. as the leaf itself, where no other guard would catch it", () => {
    // `/workspace/.worktrees/..` is the case that isolates this check: its remainder is "..", so the
    // nested-directory guard (which looks for a "/") does not fire and the prefix check passes. A
    // mutation that deletes the `..` check must therefore fail *this* test — an earlier version used
    // `..` mid-path and survived deletion, because another guard rejected it with similar wording.
    const result = validateWorktreePath(root, `/workspace/${WORKTREES_DIR}/..`);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain("..");
  });

  it("refuses .. anywhere in the path, not only as the leaf", () => {
    const result = validateWorktreePath(root, `/workspace/${WORKTREES_DIR}/../abc`);
    expect(result.ok).toBe(false);
  });

  it("refuses the worktrees directory itself and nested directories", () => {
    // Both would let two tasks share a working tree, which §8.3 forbids.
    expect(validateWorktreePath(root, `/workspace/${WORKTREES_DIR}`).ok).toBe(false);
    expect(validateWorktreePath(root, `/workspace/${WORKTREES_DIR}/a/b`).ok).toBe(false);
  });

  it("refuses a relative path or a relative root, rather than resolving them against something", () => {
    expect(validateWorktreePath(root, `${WORKTREES_DIR}/abc`).ok).toBe(false);
    expect(validateWorktreePath("workspace", `/workspace/${WORKTREES_DIR}/abc`).ok).toBe(false);
  });

  it("is not fooled by a sibling directory whose name starts with the worktrees directory", () => {
    // `/workspace/.worktrees-evil/x` must not match the `/workspace/.worktrees/` prefix check.
    const result = validateWorktreePath(root, "/workspace/.worktrees-evil/x");
    expect(result.ok).toBe(false);
  });
});

describe("planWorktree", () => {
  it("plans the branch, the path and the exact command, without running anything", () => {
    const planned = planWorktree({
      workspaceRoot: "/workspace",
      taskId: "abc123",
      slug: "authentication",
      baseRef: "HEAD",
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.worktree.branch).toBe("agent/abc123-authentication");
    expect(planned.worktree.path).toBe("/workspace/.worktrees/abc123-authentication");
    expect(planned.worktree.baseRef).toBe("HEAD");
    expect(planned.worktree.command).toEqual([
      "worktree",
      "add",
      "-b",
      "agent/abc123-authentication",
      "/workspace/.worktrees/abc123-authentication",
      "HEAD",
    ]);
  });

  it("tolerates a workspace root with a trailing slash", () => {
    const planned = planWorktree({ workspaceRoot: "/workspace/", taskId: "a1", slug: "s", baseRef: "HEAD" });
    expect(planned.ok && planned.worktree.path).toBe("/workspace/.worktrees/a1-s");
  });

  it("reports an invalid branch instead of inventing one", () => {
    const planned = planWorktree({ workspaceRoot: "/workspace", taskId: "", slug: "", baseRef: "HEAD" });
    expect(planned.ok).toBe(false);
    expect(planned.ok === false && planned.refusal.kind).toBe("invalid-branch");
  });
});

describe("allocateWorktree (§8.1)", () => {
  it("verifies git is present, then the repository, then creates the worktree", async () => {
    const git = recordingGit((args) => (args[0] === "rev-parse" ? ok("/workspace\n") : ok()));
    const result = await allocateWorktree(
      { workspaceRoot: "/workspace", taskId: "abc123", slug: "auth", baseRef: "HEAD" },
      git,
    );
    expect(result.ok).toBe(true);
    // Order is the assertion, and every step earns its place:
    // - `--version` first, because "no git binary" and "no repository" are different facts and both exit 128
    //   from `rev-parse` in a real guest (see the module header);
    // - `rev-parse --show-toplevel` before `worktree add`, because running the second in a non-repository
    //   produces an error that names the wrong thing.
    expect(git.commands).toEqual([
      ["--version"],
      ["rev-parse", "--show-toplevel"],
      ["worktree", "add", "-b", "agent/abc123-auth", "/workspace/.worktrees/abc123-auth", "HEAD"],
    ]);
  });

  it("refuses when the workspace is not a git repository, without attempting the add", async () => {
    const git = recordingGit((args) => (args[0] === "rev-parse" ? fail("fatal: not a git repository") : ok()));
    const result = await allocateWorktree({ workspaceRoot: "/workspace", taskId: "t", slug: "s", baseRef: "HEAD" }, git);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.refusal.kind).toBe("not-a-repository");
    // The control: the probe and the check ran, and only those. A failing add would be a different bug.
    expect(git.commands).toEqual([["--version"], ["rev-parse", "--show-toplevel"]]);
    // `not-a-repository` and `git-unavailable` are the two kinds a caller may degrade on, and nothing else is.
    expect(result.ok === false && isMissingRepository(result.refusal)).toBe(true);
  });

  it("surfaces git's own refusal rather than reporting success", async () => {
    const git = recordingGit((args) =>
      args[0] === "--version"
        ? ok("git version 2.47.3\n")
        : args[0] === "rev-parse"
          ? ok("/workspace")
          : fail("fatal: '/workspace/.worktrees/t-s' already exists", 128),
    );
    const result = await allocateWorktree({ workspaceRoot: "/workspace", taskId: "t", slug: "s", baseRef: "HEAD" }, git);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.kind).toBe("git-failed");
    expect(result.refusal.reason).toContain("already exists");
  });

  it("never runs git when the plan itself is invalid", async () => {
    const git = recordingGit();
    const result = await allocateWorktree({ workspaceRoot: "/workspace", taskId: "  ", slug: "", baseRef: "HEAD" }, git);
    expect(result.ok).toBe(false);
    expect(git.commands).toEqual([]);
  });
});

describe("probeGit: 'there is no git' is measured, not inferred (§8, the shipped-guest defect)", () => {
  it("says yes when `git --version` exits 0, even if nothing else would work", async () => {
    const git = recordingGit(() => ok("git version 2.47.3\n"));
    expect(await probeGit(git, { cwd: "/workspace" })).toBe(true);
    expect(git.commands).toEqual([["--version"]]);
  });

  it("says no when git cannot be executed at all — the port throws", async () => {
    // The real guest's shape: `executeArgv("git", …)` rejects with `kwtty: exec git: No such file or directory`.
    // No message is parsed; the throw itself is the answer.
    const git: GitPort = {
      run: async () => {
        throw new Error("Could not run `git --version`: kwtty: exec git: No such file or directory");
      },
    };
    expect(await probeGit(git, { cwd: "/workspace" })).toBe(false);
  });

  it("says no when a shell answers for a missing program with a non-zero exit", async () => {
    // `executeArgv` does not go through a shell, but a port over `execute()` would report 127 for `git`.
    const git = recordingGit(() => ({ code: 127, stdout: "", stderr: "git: not found" }));
    expect(await probeGit(git, { cwd: "/workspace" })).toBe(false);
  });

  it("reports `git-unavailable` from allocateWorktree, distinguishably from `not-a-repository`", async () => {
    const git: GitPort & { commands: (readonly string[])[] } = {
      commands: [],
      run: async (args) => {
        git.commands.push(args);
        if (args[0] === "--version") throw new Error("kwtty: exec git: No such file or directory");
        // The control: were the probe skipped, `rev-parse` here would answer like a repository, and the
        // test would see a success it should not.
        return { code: 0, stdout: "/workspace\n", stderr: "" };
      },
    };
    const result = await allocateWorktree({ workspaceRoot: "/workspace", taskId: "t", slug: "s", baseRef: "HEAD" }, git);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.kind).toBe("git-unavailable");
    expect(isMissingRepository(result.refusal)).toBe(true);
    // Only the probe ran: nothing downstream can have been mistaken for a repository.
    expect(git.commands).toEqual([["--version"]]);
  });

  it("does NOT call a refused allocation 'missing' — that kind stays a hard failure", async () => {
    const git = recordingGit((args) =>
      args[0] === "--version"
        ? ok("git version 2.47.3\n")
        : args[0] === "rev-parse"
          ? ok("/workspace")
          : fail("fatal: '/workspace/.worktrees/t-s' already exists", 128),
    );
    const result = await allocateWorktree({ workspaceRoot: "/workspace", taskId: "t", slug: "s", baseRef: "HEAD" }, git);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.kind).toBe("git-failed");
    // The load-bearing assertion: an allocation error is NOT degradable. A caller that degraded on this
    // would run a subagent in the shared tree because a directory happened to exist.
    expect(isMissingRepository(result.refusal)).toBe(false);
  });

  it("does NOT call an invalid branch or path 'missing' either", () => {
    expect(isMissingRepository({ kind: "invalid-branch", reason: "x" })).toBe(false);
    expect(isMissingRepository({ kind: "invalid-path", reason: "x" })).toBe(false);
    expect(isMissingRepository({ kind: "not-a-repository", reason: "x" })).toBe(true);
    expect(isMissingRepository({ kind: "git-unavailable", reason: "x" })).toBe(true);
  });
});

describe("planCleanup (§8.3: cleanup must never delete unmerged work)", () => {
  it("removes only when the branch is merged and the tree is clean", () => {
    const action = planCleanup({ path: "/workspace/.worktrees/a", branch: "agent/a", merged: true, hasUncommittedChanges: false });
    expect(action.action).toBe("remove");
    expect(action.action === "remove" && action.command).toEqual(["worktree", "remove", "/workspace/.worktrees/a"]);
  });

  it("preserves unmerged work, naming the branch", () => {
    const action = planCleanup({ path: "/workspace/.worktrees/a", branch: "agent/a", merged: false, hasUncommittedChanges: false });
    expect(action.action).toBe("preserve");
    expect(action.action === "preserve" && action.reason).toContain("agent/a");
  });

  it("preserves when there are uncommitted changes, even if the branch is merged", () => {
    // The load-bearing case: merged commits do not imply a clean tree, and removing it would delete
    // work that was never committed.
    const action = planCleanup({ path: "/workspace/.worktrees/a", branch: "agent/a", merged: true, hasUncommittedChanges: true });
    expect(action.action).toBe("preserve");
  });
});

describe("parseWorktreeList", () => {
  it("reads git's porcelain output into path and branch", () => {
    const stdout = [
      "worktree /workspace",
      "HEAD 1111111111111111111111111111111111111111",
      "branch refs/heads/main",
      "",
      "worktree /workspace/.worktrees/abc-auth",
      "HEAD 2222222222222222222222222222222222222222",
      "branch refs/heads/agent/abc-auth",
      "",
    ].join("\n");
    expect(parseWorktreeList(stdout)).toEqual([
      { path: "/workspace", branch: "main" },
      { path: "/workspace/.worktrees/abc-auth", branch: "agent/abc-auth" },
    ]);
  });

  it("reports a detached worktree as having no branch, rather than an empty one", () => {
    const stdout = ["worktree /workspace/.worktrees/x", "HEAD 3333333333333333333333333333333333333333", "detached", ""].join("\n");
    expect(parseWorktreeList(stdout)).toEqual([{ path: "/workspace/.worktrees/x", branch: null }]);
  });

  it("returns nothing for empty output, and the caller can tell that apart from one worktree", () => {
    // The positive control: an empty parse must not be confused with "no worktrees exist".
    expect(parseWorktreeList("")).toEqual([]);
    expect(
      parseWorktreeList("worktree /workspace\nHEAD 4".repeat(1) + "444444444444444\nbranch refs/heads/main\n"),
    ).toHaveLength(1);
  });
});
