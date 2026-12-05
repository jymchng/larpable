/**
 * PRD 09 §8.5: a git worktree shares dependency directories, so a subagent's tests can run at all.
 *
 * The failure this pins: `git worktree add` checks out tracked files and nothing else, so a fresh worktree
 * has no `node_modules`; every `bun test` in a subagent then fails with `vitest: not found`, and
 * `subagent-runner.ts` derives `passed: 0, failed: 0` from that — which reads as "no tests matched".
 *
 * Everything here goes through the public seam: a fake `GitPort`, a fake `ProvisionPort`, and
 * `allocateWorktree` / `provisionDependencies` / `describeDependencySharing` as the product calls them.
 *
 * ## What these tests claim, and what they deliberately do not
 *
 * - They claim a discovered dependency directory is linked into the new worktree and an output or
 *   isolation-sensitive one is refused with a reason.
 * - They claim a link failure is a reported skip, never a throw (a worktree without dependencies is still an
 *   isolated worktree, §8's guarantee, so a linking failure must not lose it).
 * - They **do not** claim there is a lock. There is none: the only thing that stops two concurrent runs from
 *   creating the same link twice is `ln -s`'s own atomic refusal to overwrite, which `environmentProvisionPort`
 *   gets from `-T`. The test named "no lock" asserts that directly, so if someone later adds coalescing this
 *   file tells them their new behaviour is untested here rather than pretending the old one was a lock.
 */

import { describe, expect, it } from "vitest";

import {
  DEPENDENCIES_NOT_ATTEMPTED,
  allocateWorktree,
  classifyShareable,
  describeDependencySharing,
  discoverSharedDependencies,
  environmentProvisionPort,
  planWorktree,
  provisionDependencies,
  resolveDependencyTarget,
  type DependencySharing,
  type GitPort,
  type GitResult,
  type ProvisionPort,
} from "../src/agent/worktree";
import type { ExecutionEnvironment } from "../src/env/execution";

const ROOT = "/workspace";
const WT = "/workspace/.worktrees/task1-add-a-heading";

const ok = (stdout = ""): GitResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string, code = 128): GitResult => ({ code, stdout: "", stderr });

/** `--porcelain -z --ignored=matching` output: NUL-separated records, directories ending in "/". */
function ignored(entries: readonly string[]): string {
  return entries.map((entry) => `!! ${entry}\0`).join("");
}

interface Port extends ProvisionPort {
  /** Every link that is believed to exist, in creation order. A duplicate would mean two "installs". */
  links: string[];
  /** Every `symlink` call, including the ones that failed. */
  attempts: { target: string; link: string; ok: boolean; reason?: string }[];
  existsCalls: string[];
}

/**
 * A `ProvisionPort` that behaves like the guest's own: `exists` is a snapshot, and `ln -sT` **atomically
 * refuses** to replace something that is already there (measured: `ln -sT` on an existing link exits 1 with
 * "Already exists"). The `await` before the check models a real process boundary, which is what makes the
 * concurrency test meaningful.
 */
function fakePort(options: { failFor?: (link: string) => string | null; throwOnExists?: (link: string) => string | null } = {}): Port {
  const links: string[] = [];
  const attempts: Port["attempts"] = [];
  const existsCalls: string[] = [];
  return {
    links,
    attempts,
    existsCalls,
    async exists(link) {
      existsCalls.push(link);
      const boom = options.throwOnExists?.(link) ?? null;
      if (boom !== null) throw new Error(boom);
      return links.includes(link) ? "present" : "absent";
    },
    async symlink(target, link) {
      const refusal = options.failFor?.(link) ?? null;
      if (refusal !== null) {
        attempts.push({ target, link, ok: false, reason: refusal });
        return { ok: false, reason: refusal };
      }
      // Yield, so two concurrent callers both reach the check before either records its link.
      await Promise.resolve();
      if (links.includes(link)) {
        attempts.push({ target, link, ok: false, reason: `ln: failed to create symbolic link '${link}': Already exists` });
        return { ok: false, reason: `ln: failed to create symbolic link '${link}': Already exists` };
      }
      links.push(link);
      attempts.push({ target, link, ok: true });
      return { ok: true };
    },
  };
}

/** A git that answers `rev-parse`, `worktree add` and `status --ignored` from one script. */
function fakeGit(input: { topLevel?: string; ignoredEntries?: readonly string[]; ignoredFailure?: string } = {}): GitPort & {
  commands: (readonly string[])[];
} {
  const commands: (readonly string[])[] = [];
  return {
    commands,
    async run(args) {
      commands.push(args);
      // `allocateWorktree` probes for a usable git before allocating (`probeGit`), so a fixture that
      // refused this would fail every allocation for a reason that has nothing to do with §8.5.
      if (args[0] === "--version") return ok("git version 2.47.3\n");
      if (args[0] === "rev-parse") return input.topLevel === undefined ? ok(`${ROOT}\n`) : ok(`${input.topLevel}\n`);
      if (args[0] === "worktree") return ok();
      if (args[0] === "status") {
        if (input.ignoredFailure !== undefined) return fail(input.ignoredFailure);
        return ok(ignored(input.ignoredEntries ?? []));
      }
      return fail(`unexpected git command: ${args.join(" ")}`);
    },
  };
}

function allocate(
  port: ProvisionPort | null | undefined,
  git: GitPort,
  directories?: readonly string[],
): ReturnType<typeof allocateWorktree> {
  return allocateWorktree(
    {
      workspaceRoot: ROOT,
      taskId: "task1",
      slug: "add a heading",
      baseRef: "HEAD",
      ...(port === undefined ? {} : { dependencies: { port, ...(directories === undefined ? {} : { directories }) } }),
    },
    git,
  );
}

describe("allocateWorktree wires §8.5 provisioning (§8.5, §8.1)", () => {
  it("links a discovered dependency directory into the new worktree, after the add", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: ["node_modules/"] });

    const result = await allocate(port, git);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.worktree.dependencies.status).toBe("shared");
    expect(result.worktree.dependencies.linked).toEqual(["node_modules"]);
    // The link target is resolved against git's `--show-toplevel`, not against `workspaceRoot`: a caller may
    // be in a subdirectory, and a link to the wrong root is a link to nothing.
    expect(port.links).toEqual([`${WT}/node_modules`]);
    expect(port.attempts[0]?.target).toBe(`${ROOT}/node_modules`);
    // Order: the worktree must exist before anything is linked into it.
    expect(git.commands.map((command) => command[0])).toEqual(["--version", "rev-parse", "worktree", "status"]);
  });

  it("refuses an output directory and a sibling working tree while still linking the package store", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: ["node_modules/", "dist/", ".worktrees/"] });

    const result = await allocate(port, git);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.worktree.dependencies.linked).toEqual(["node_modules"]);
    expect(port.links).toEqual([`${WT}/node_modules`]);
    const skipped = result.worktree.dependencies.skipped.map((skip) => skip.path);
    expect(skipped).toContain("dist");
    expect(skipped).toContain(".worktrees");
    // Each refusal carries a sentence, not just a name: "skipped" alone is not reportable.
    for (const skip of result.worktree.dependencies.skipped) {
      expect(skip.reason.length).toBeGreaterThan(20);
    }
  });

  it("reports a plan that linked nothing as unavailable with the reason, instead of a silent empty list", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: ["node_modules/"] });
    // `planWorktree` runs before anything exists, so it must not claim the dependencies are shared.
    const planned = planWorktree({ workspaceRoot: ROOT, taskId: "task1", slug: "x", baseRef: "HEAD" });
    expect(planned.ok && planned.worktree.dependencies).toEqual(DEPENDENCIES_NOT_ATTEMPTED);

    const result = await allocate(port, git);
    expect(result.ok && result.worktree.dependencies.status).toBe("shared");
  });

  it("says so plainly when no port is supplied rather than implying the tests ran", async () => {
    const git = fakeGit({ ignoredEntries: ["node_modules/"] });

    const result = await allocate(undefined, git);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const sharing = result.worktree.dependencies;
    expect(sharing.status).toBe("unavailable");
    expect(sharing.linked).toEqual([]);
    expect(sharing.reason).toContain("no provisioning port");
    // Discovery is not even attempted: a portless call must not spend a git command on an answer it cannot use.
    expect(git.commands.map((command) => command[0])).toEqual(["--version", "rev-parse", "worktree"]);
  });

  it("still returns the worktree when discovery itself fails, with the failure as the reason", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredFailure: "fatal: bad revision" });

    const result = await allocate(port, git);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.worktree.dependencies.status).toBe("unavailable");
    expect(result.worktree.dependencies.reason).toContain("bad revision");
    expect(port.attempts).toEqual([]);
  });

  it("reports `none` when the repository genuinely has no ignored directory to share", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: [] });

    const result = await allocate(port, git);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const sharing = result.worktree.dependencies;
    // "none" is not "unavailable": here the worktree is correct for a repository without dependencies, and
    // conflating the two would make a failed provisioning look like a dependency-free project.
    expect(sharing.status).toBe("none");
    expect(sharing.reason).toContain("no ignored directory to share");
  });

  it("uses git's top level, not the workspace root, as the link target when they differ", async () => {
    const port = fakePort();
    // A workspace that is a subdirectory of the repository: `workspaceRoot` is `/workspace/sub`, git says
    // `/workspace`. A link resolved against the former would point at a directory that has no node_modules.
    const git: GitPort & { commands: (readonly string[])[] } = {
      commands: [],
      async run(args) {
        this.commands.push(args);
        if (args[0] === "--version") return ok("git version 2.47.3\n");
        if (args[0] === "rev-parse") return ok("/workspace\n");
        if (args[0] === "worktree") return ok();
        if (args[0] === "status") return ok(ignored(["node_modules/"]));
        return fail("unexpected");
      },
    };

    const result = await allocateWorktree(
      { workspaceRoot: "/workspace/sub", taskId: "task1", slug: "x", baseRef: "HEAD", dependencies: { port } },
      git,
    );

    expect(result.ok).toBe(true);
    expect(port.attempts[0]?.target).toBe("/workspace/node_modules");
    // Discovery runs at the repository root too, so nested ignore rules are read from the right place.
    expect(git.commands[3]?.[0]).toBe("status");
  });

  it("falls back to the workspace root when git prints no top level, rather than linking against nothing", async () => {
    const port = fakePort();
    // A git that succeeds but prints nothing: linking against "" would produce `/node_modules`, i.e. the
    // guest's real root, which is someone else's filesystem.
    const git = fakeGit({ topLevel: "", ignoredEntries: ["node_modules/"] });

    const result = await allocate(port, git);

    expect(result.ok).toBe(true);
    expect(port.attempts[0]?.target).toBe(`${ROOT}/node_modules`);
  });

  it("honours a caller-supplied directory list, which replaces discovery entirely", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: ["node_modules/"] });

    const result = await allocate(port, git, ["node_modules", "vendor/bundle"]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.worktree.dependencies.linked).toEqual(["node_modules", "vendor/bundle"]);
    // No `status` command at all: the caller's list is authoritative, and a second opinion would only
    // report directories the caller deliberately excluded as "skipped".
    expect(git.commands.map((command) => command[0])).toEqual(["--version", "rev-parse", "worktree"]);
  });
});

describe("provisionDependencies (§8.5)", () => {
  it("links a shareable path and refuses a build output, from the same discovered list", async () => {
    const port = fakePort();

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["node_modules", "dist", ".git"],
      git: fakeGit(),
    });

    expect(sharing.status).toBe("shared");
    expect(sharing.linked).toEqual(["node_modules"]);
    expect(port.links).toEqual([`${WT}/node_modules`]);
    expect(sharing.skipped.map((skip) => skip.path)).toEqual(["dist", ".git"]);
  });

  it("never overwrites a path the worktree already contains", async () => {
    const port = fakePort();
    // A repository that tracks `vendor/`: the checkout has it, and replacing it with a symlink would both
    // hide its contents and dirty the tree.
    port.links.push(`${WT}/vendor`);

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["vendor"],
      git: fakeGit(),
    });

    expect(sharing.status).toBe("unavailable");
    expect(sharing.linked).toEqual([]);
    expect(port.attempts).toEqual([]);
    expect(sharing.skipped[0]?.reason).toContain("already contains this path");
  });

  it("degrades a failed symlink to a reported skip, and keeps the links that did work", async () => {
    const port = fakePort({ failFor: (link) => (link.endsWith("/.venv") ? "ln: Permission denied" : null) });

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["node_modules", ".venv"],
      git: fakeGit(),
    });

    // Not a throw and not a failed allocation: the partially provisioned worktree is kept and described.
    expect(sharing.status).toBe("shared");
    expect(sharing.linked).toEqual(["node_modules"]);
    expect(sharing.skipped).toEqual([{ path: ".venv", reason: "could not create the symlink: ln: Permission denied" }]);
  });

  it("degrades a throwing probe to a skip instead of losing the allocation", async () => {
    const port = fakePort({ throwOnExists: (link) => (link.endsWith("/node_modules") ? "guest is not ready" : null) });

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["node_modules"],
      git: fakeGit(),
    });

    expect(sharing.status).toBe("unavailable");
    expect(sharing.skipped[0]?.reason).toContain("guest is not ready");
    expect(port.attempts).toEqual([]);
  });

  it("refuses a directory that would leave the repository, even when the caller asked for it", async () => {
    const port = fakePort();

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["../etc", "node_modules"],
      git: fakeGit(),
    });

    expect(sharing.linked).toEqual(["node_modules"]);
    expect(sharing.skipped.map((skip) => skip.path)).toEqual(["../etc"]);
    expect(port.links).toEqual([`${WT}/node_modules`]);
  });

  it("reports cancellation as a per-directory skip rather than linking the rest silently", async () => {
    const port = fakePort();
    const controller = new AbortController();
    controller.abort();

    const sharing = await provisionDependencies({
      repoRoot: ROOT,
      worktreePath: WT,
      port,
      directories: ["node_modules"],
      git: fakeGit(),
      signal: controller.signal,
    });

    expect(sharing.status).toBe("unavailable");
    expect(sharing.skipped[0]?.reason).toContain("cancelled");
    expect(port.attempts).toEqual([]);
  });
});

describe("concurrent provisioning (§8.5 'concurrent installs must not corrupt shared state')", () => {
  it("two concurrent provisions of the same directory produce one link, from the port's atomic refusal", async () => {
    const port = fakePort();
    const git = fakeGit({ ignoredEntries: ["node_modules/"] });
    const each = () =>
      provisionDependencies({ repoRoot: ROOT, worktreePath: WT, port, git });

    const [first, second] = await Promise.all([each(), each()]);

    // Exactly one link exists afterwards, whichever call won the race.
    expect(port.links).toEqual([`${WT}/node_modules`]);
    expect([first.status, second.status].sort()).toEqual(["shared", "unavailable"]);
    const loser = first.status === "shared" ? second : first;
    expect(loser.linked).toEqual([]);
    expect(loser.skipped[0]?.reason).toContain("Already exists");
    // Both *did* attempt it. This is the honest shape of the guarantee: no lock, no coalescing.
    expect(port.attempts).toHaveLength(2);
  });

  it("no lock: nothing coalesces two concurrent calls, so the safety rests entirely on `ln -sT`", async () => {
    // A port whose `symlink` is *not* atomic — the naive `fs.symlink` shape that silently replaces. With it,
    // both concurrent runs link, which is why `environmentProvisionPort` uses `ln -sT` and probes `exists`
    // first. Asserting this is asserting the absence of a lock; if one is added, this test should be revisited
    // rather than deleted, because the comment in `provisionDependencies` says the same thing.
    const links: string[] = [];
    const attempts: string[] = [];
    const port: ProvisionPort = {
      exists: async (path) => (links.includes(path) ? "present" : "absent"),
      symlink: async (_target, link) => {
        await Promise.resolve();
        attempts.push(link);
        if (!links.includes(link)) links.push(link);
        return { ok: true };
      },
    };

    const [first, second] = await Promise.all([
      provisionDependencies({ repoRoot: ROOT, worktreePath: WT, port, directories: ["node_modules"], git: fakeGit() }),
      provisionDependencies({ repoRoot: ROOT, worktreePath: WT, port, directories: ["node_modules"], git: fakeGit() }),
    ]);

    expect(attempts).toHaveLength(2);
    expect(links).toEqual([`${WT}/node_modules`]);
    expect(first.status).toBe("shared");
    expect(second.status).toBe("shared");
  });
});

describe("discoverSharedDependencies (§8.5: git's ignore rules, not a name list)", () => {
  it("lists ignored directories and records why the refused ones were refused", async () => {
    const git = fakeGit({ ignoredEntries: ["node_modules/", "public/distros/", ".env.local", "dist/"] });

    const discovered = await discoverSharedDependencies(git, ROOT);

    expect(discovered.ok).toBe(true);
    if (!discovered.ok) return;
    // Nested ignored directories survive (a hard-coded `["node_modules"]` would miss this one), and an
    // ignored *file* is not a dependency directory.
    expect(discovered.directories).toEqual(["node_modules", "public/distros"]);
    expect(discovered.skipped.map((skip) => skip.path)).toEqual(["dist"]);
  });

  it("reports git's refusal as a reason instead of an empty success", async () => {
    const discovered = await discoverSharedDependencies(fakeGit({ ignoredFailure: "fatal: not a git repository" }), ROOT);
    expect(discovered.ok).toBe(false);
    expect(discovered.ok === false && discovered.reason).toContain("not a git repository");
  });
});

describe("classifyShareable and resolveDependencyTarget (§18 path validation)", () => {
  it("allows a plain dependency directory and refuses every escape and unsafe name", () => {
    expect(classifyShareable("node_modules")).toBeNull();
    expect(classifyShareable("public/distros")).toBeNull();
    expect(classifyShareable("")).not.toBeNull();
    expect(classifyShareable("/abs")).not.toBeNull();
    expect(classifyShareable("../out")).not.toBeNull();
    expect(classifyShareable("a/./b")).not.toBeNull();
    expect(classifyShareable("a//b")).not.toBeNull();
    expect(classifyShareable(".git")).not.toBeNull();
    expect(classifyShareable("sub/.worktrees")).not.toBeNull();
    expect(classifyShareable("dist")).not.toBeNull();
  });

  it("resolves inside the repository and refuses a root that is not absolute", () => {
    const good = resolveDependencyTarget("/workspace/", "node_modules");
    expect(good).toEqual({ ok: true, target: "/workspace/node_modules" });
    const relativeRoot = resolveDependencyTarget("workspace", "node_modules");
    expect(relativeRoot.ok).toBe(false);
    expect(resolveDependencyTarget("/workspace", "../node_modules").ok).toBe(false);
  });
});

describe("describeDependencySharing (the report a parent reads)", () => {
  const sharing = (overrides: Partial<DependencySharing>): DependencySharing => ({
    status: "shared",
    repoRoot: ROOT,
    linked: ["node_modules"],
    skipped: [],
    reason: null,
    ...overrides,
  });

  it("says a shared outcome out loud, including the risk that an install would reach the parent", () => {
    const findings = describeDependencySharing(sharing({}));
    expect(findings[0]).toContain("Shared node_modules");
    expect(findings[0]).toContain("/workspace");
    expect(findings[0]).toContain("modify them");
  });

  it("says 'tests could not have run' for an unshared worktree, quoting the recorded reason", () => {
    const findings = describeDependencySharing(
      sharing({ status: "unavailable", linked: [], reason: "the guest had no disk" }),
    );
    expect(findings[0]).toContain("No dependency directory was shared");
    expect(findings[0]).toContain("the guest had no disk");
    // The whole point of §8.5's reporting: zero tests must not read as "nothing failed".
    expect(findings[0]).toContain("A test count of 0 here means nothing could run");
    expect(findings.join(" ")).not.toContain("Shared ");
  });

  it("reports every skip even when something was shared", () => {
    const findings = describeDependencySharing(
      sharing({ skipped: [{ path: "dist", reason: "this is a build output directory" }] }),
    );
    expect(findings).toHaveLength(2);
    expect(findings[1]).toBe('Did not share "dist": this is a build output directory.');
  });

  it("describes DEPENDENCIES_NOT_ATTEMPTED as not attempted, not as empty", () => {
    expect(DEPENDENCIES_NOT_ATTEMPTED.status).toBe("unavailable");
    expect(DEPENDENCIES_NOT_ATTEMPTED.linked).toEqual([]);
    expect(DEPENDENCIES_NOT_ATTEMPTED.reason).toContain("only after the worktree exists");
    const findings = describeDependencySharing(DEPENDENCIES_NOT_ATTEMPTED);
    // The recorded reason is quoted verbatim, so "not attempted" is distinguishable from "attempted and
    // found no candidates": the words come from `DEPENDENCIES_NOT_ATTEMPTED`, not from this function.
    expect(findings[0]).toContain("No dependency directory was shared");
    expect(findings[0]).toContain("nothing to report yet");
    expect(findings[0]).toContain("only after the worktree exists");
  });
});

describe("environmentProvisionPort (the guest's own shell, §17)", () => {
  /** The minimum of `ExecutionEnvironment` this port touches, recording every argv it was handed. */
  function recordingEnvironment(answer: (file: string, args: readonly string[]) => { stdout?: string; stderr?: string; exitCode?: number }): {
    environment: ExecutionEnvironment;
    calls: { file: string; args: readonly string[] }[];
  } {
    const calls: { file: string; args: readonly string[] }[] = [];
    const environment = {
      executeArgv: async (file: string, args: readonly string[] = []) => {
        calls.push({ file, args });
        const result = answer(file, args);
        return {
          stdout: result.stdout ?? "",
          stderr: result.stderr ?? "",
          exitCode: result.exitCode ?? 0,
          signal: null,
          durationMs: 0,
        };
      },
    } as unknown as ExecutionEnvironment;
    return { environment, calls };
  }

  it("probes with `-e`/`-L` and links with `ln -sT`, so a dangling link counts as present", async () => {
    const { environment, calls } = recordingEnvironment(() => ({ stdout: "absent" }));
    const port = environmentProvisionPort(environment);

    expect(await port.exists(`${WT}/node_modules`)).toBe("absent");
    expect(await port.symlink(`${ROOT}/node_modules`, `${WT}/node_modules`)).toEqual({ ok: true });

    expect(calls[0]?.file).toBe("sh");
    // `-L` is what makes a dangling symlink "present": plain `-e` follows the link and would say absent,
    // which would let `ln -sT` replace somebody's link.
    expect(calls[0]?.args.join(" ")).toContain('-L "$1"');
    // The path is an argument, not shell text: a name with a space or `$` cannot become syntax.
    expect(calls[0]?.args[calls[0].args.length - 1]).toBe(`${WT}/node_modules`);
    expect(calls[1]?.file).toBe("ln");
    // `-T`: without it, `ln -s` into an existing *directory* creates `dir/<basename>` and reports success.
    expect(calls[1]?.args).toEqual(["-sT", `${ROOT}/node_modules`, `${WT}/node_modules`]);
  });

  it("treats an unreadable probe as present, so it never overwrites on a guess", async () => {
    const { environment } = recordingEnvironment(() => ({ stdout: "", stderr: "sh: not found", exitCode: 127 }));
    expect(await environmentProvisionPort(environment).exists(`${WT}/node_modules`)).toBe("present");
  });

  it("returns ln's own refusal as a reason rather than throwing", async () => {
    const { environment } = recordingEnvironment(() => ({
      stdout: "",
      stderr: "ln: failed to create symbolic link: Already exists",
      exitCode: 1,
    }));
    const made = await environmentProvisionPort(environment).symlink(`${ROOT}/node_modules`, `${WT}/node_modules`);
    expect(made).toEqual({ ok: false, reason: "ln: failed to create symbolic link: Already exists" });
  });

  it("turns a throwing environment into a reason, because a throw here would fail the allocation", async () => {
    const environment = {
      executeArgv: async () => {
        throw new Error("guest is not ready");
      },
    } as unknown as ExecutionEnvironment;
    const made = await environmentProvisionPort(environment).symlink(`${ROOT}/node_modules`, `${WT}/node_modules`);
    expect(made).toEqual({ ok: false, reason: "guest is not ready" });
  });
});
