/**
 * Git worktree allocation for subagents (PRD 09 §8).
 *
 * ## Why this module exists
 *
 * PRD 09 §8 is unambiguous: *"Every subagent must receive its own Git worktree. This is a fundamental
 * requirement."* Before this file, `grep -rn "worktree" src/` outside `cancellation.ts`'s comments found
 * only an ignore-list entry and prose in `orchestration.ts` saying worktrees "need a real browser, a real
 * guest". That was true and it was also a gap: nothing in the product ever ran `git worktree add`, so no
 * subagent could be isolated, which means PRD 09's central guarantee did not exist.
 *
 * ## What it does and does not do
 *
 * It **plans and executes** the git commands through an injected `GitPort`. It does not own a shell: the
 * port is `ExecutionEnvironment.execute` in the app, and a recording double in tests. That split is
 * deliberate — §17 says *"All actual shell commands and file operations must continue to execute through
 * the authorized Unkernel environment"*, so this module may name commands but never run them itself.
 *
 * ## The rules, each of which is a refusal rather than a best guess
 *
 * - **The branch name is deterministic and unique (§8.2).** `agent/<task-id>-<slug>`. A slug that is empty
 *   after sanitising is refused, because `agent/abc123-` is a name two different tasks would collide on.
 * - **A path is validated before it is used (§18).** `validateWorktreePath` refuses a path outside the
 *   workspace root and refuses the repository root itself. §18 asks for path validation explicitly, and a
 *   `..` in a branch-derived path is the obvious way to escape.
 * - **No path traversal, no absolute escape.** The path must be inside the worktrees directory.
 * - **Cleanup never deletes unmerged work (§8.3).** `planCleanup` returns `remove` only when the caller
 *   proved the branch is merged; otherwise it returns `preserve` with a reason. There is no "force" flag
 *   in this API at all, which is the point: §8.3 says cleanup *must never* delete unmerged user changes,
 *   so the type cannot express the unsafe operation.
 *
 * ## Failure is a value
 *
 * `execute` returns `{ ok: false, reason }` rather than throwing. This runs on the orchestrator's path
 * while other subagents are working (§13.3: one failure must not terminate the others), so a throw here
 * would take out unrelated tasks.
 *
 * ## Dependency directories (§8.5)
 *
 * `git worktree add` checks out tracked files and nothing else, so a fresh worktree has no `node_modules`
 * and every test a subagent runs fails with `vitest: not found`. `subagent-runner.ts` derives test evidence
 * from the commands that actually ran, so that failure is invisible in the result — the report says
 * `passed: 0, failed: 0` and looks like "no tests matched". §8.5 says dependency directories *may* be shared
 * "where safe and compatible", forbids letting concurrent installs corrupt shared mutable state, and asks
 * for locking or isolation "where necessary". `provisionDependencies` below is this module's answer; the
 * argument for the choices is written where each choice is made, and `DependencySharing` carries the outcome
 * so a caller can report it instead of guessing.
 */

import type { ExecutionEnvironment } from "@/env/execution";

/** The git commands this module needs. In the app these are guest shell commands. */
export interface GitPort {
  /**
   * Run a git command in the guest and return what happened.
   *
   * `cwd` is a guest path. The implementation is expected to run `git -C <cwd> …` or equivalent, and to
   * return a non-zero `code` rather than throwing when git fails — git's own refusals (a path already
   * checked out, a dirty tree) are information, not exceptions.
   *
   * The **one** exception a real adapter should throw is "the program could not be executed at all" (in the
   * guest: `EnvironmentError` with `code: "spawn"`, e.g. `kwtty: exec git: No such file or directory`). A
   * process that ran and exited is a `GitResult`, even when it exits 128. See `probeGit`.
   */
  run(args: readonly string[], options: { cwd: string; signal?: AbortSignal }): Promise<GitResult>;
}

export interface GitResult {
  /** The process exit code. 0 is success. */
  code: number;
  stdout: string;
  stderr: string;
}

/** Where a subagent's worktree lives, and on what (§4.2 `worktree`). */
export interface WorktreePlan {
  /** Guest path of the new worktree, inside `<workspace>/.worktrees/`. */
  path: string;
  /** The unique branch (§8.2). */
  branch: string;
  /** The commit or ref the worktree branches from. */
  baseRef: string;
  /** The command to create it, named so a caller can log or display it before running. */
  command: readonly string[];
  /**
   * What happened when dependency directories were shared (§8.5).
   *
   * Always present, never optional, because "absent" and "not provisioned" would be the same shape and the
   * difference is the whole point: a plan whose dependencies were not shared is one in which the subagent's
   * test commands will fail with `vitest: not found`, and a caller that cannot see that will report
   * `passed: 0, failed: 0` as if it had run something. The runner reads this and says so.
   */
  dependencies: DependencySharing;
}

export type AllocateFailure =
  | { kind: "invalid-branch"; reason: string }
  | { kind: "invalid-path"; reason: string }
  | { kind: "git-failed"; reason: string; result: GitResult }
  | { kind: "not-a-repository"; reason: string }
  /** There is no git program to run in this environment. Not the caller's fault and not retryable. */
  | { kind: "git-unavailable"; reason: string };

/**
 * The refusals that mean "§8 cannot be honoured *in this workspace*", as opposed to "this allocation was
 * wrong".
 *
 * This predicate, not a string match, is what a caller should branch on when it decides whether degrading to
 * an unisolated run is honest. It is deliberately a closed list of two kinds and nothing else:
 * `git-failed` (git ran and refused, e.g. the path already exists) and the two invalid-argument kinds are
 * *defects in the request*, and degrading on those would turn a bug into a silent loss of isolation.
 */
export function isMissingRepository(refusal: AllocateFailure): boolean {
  return refusal.kind === "git-unavailable" || refusal.kind === "not-a-repository";
}

/**
 * Is there a usable git program in this environment?
 *
 * `git --version` is the probe because it is the smallest question git can answer and it needs *nothing*:
 * no repository, no index, no configuration, no arguments that could be malformed. So a failure has exactly
 * one cause — the binary could not be run — and cannot be confused with a repository problem.
 *
 * Two shapes of failure, both meaning "no git":
 *
 * 1. A **structured** signal from the port: the adapter throws (the guest's `EnvironmentError` with
 *    `code: "spawn"` is that shape). No prose is parsed on this path.
 * 2. A **non-zero exit** — e.g. a guest whose shell answers "command not found" with 127, since
 *    `executeArgv` does not go through a shell and so cannot report ENOENT itself.
 *
 * Anything else (exit 0) is "git is present". Deliberately not cached: the guest can install git mid-session
 * (its interactive shell does), and a stale "no git" would refuse allocation for the rest of the session.
 */
export async function probeGit(git: GitPort, options: { cwd: string; signal?: AbortSignal }): Promise<boolean> {
  try {
    const result = await git.run(["--version"], {
      cwd: options.cwd,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return result.code === 0;
  } catch {
    return false;
  }
}

/** Why a probe said no, in words the guest would use, for the refusal's `reason`. */
export function describeMissingGit(input: { workspaceRoot: string; probe: string }): string {
  return `This workspace (${input.workspaceRoot}) has no usable \`git\`, so it cannot host a repository and PRD 09 §8's worktree isolation cannot be provided here. ${input.probe}`;
}

export type AllocateOutcome =
  | { ok: true; worktree: WorktreePlan }
  | { ok: false; refusal: AllocateFailure };

/**
 * The directory worktrees are created under, relative to the workspace root.
 *
 * `.worktrees` is already in `DEFAULT_IGNORED` (`src/workspace/types.ts:190`), which is the §8.1
 * requirement that worktree directories "avoid exposing internal worktree directories as ordinary
 * project content": the explorer will not list it, so a subagent's working copy does not appear as
 * project files the user is expected to edit.
 */
export const WORKTREES_DIR = ".worktrees";

/**
 * PRD §8.2: `agent/<task-id>-<slug>`.
 *
 * The slug is lowercased, non-alphanumerics collapsed to single hyphens, and trimmed of leading and
 * trailing hyphens. Anything non-ASCII is dropped rather than transliterated — a branch name that
 * depends on a lossy transform is a branch name two tasks can collide on.
 */
export function worktreeBranch(taskId: string, slug: string): string | null {
  const id = taskId
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const name = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  // Both halves must carry something. An empty id would produce `agent/--slug`, and an empty slug
  // `agent/id-`: neither is unique enough to identify one task's branch.
  if (id.length === 0 || name.length === 0) return null;
  return `agent/${id}-${name}`;
}

/** Longest branch component git tolerates comfortably; longer ids are truncated, not rejected. */
const MAX_SLUG_LENGTH = 80;

/** A branch name git will accept, for validation before a command is built. */
export function isPlausibleBranchName(branch: string): boolean {
  if (branch.length === 0 || branch.length > 200) return false;
  // `git check-ref-format` forbids: space, ~ ^ : ? * [ \, "..", "//", a leading or trailing "/", ".lock"
  // suffix, a leading "-", and a trailing ".". This is a subset that keeps a name legal and readable;
  // git is still the authority, and a name it refuses comes back as `git-failed` rather than a lie.
  if (/[\s~^:?*[\\]/.test(branch)) return false;
  if (branch.includes("..") || branch.includes("//")) return false;
  if (branch.startsWith("/") || branch.endsWith("/")) return false;
  if (branch.startsWith("-") || branch.endsWith(".")) return false;
  if (branch.endsWith(".lock")) return false;
  return true;
}

/**
 * Validate a worktree path (PRD 09 §18: "Worktree paths must be validated").
 *
 * The path must:
 * - be absolute and inside the workspace root,
 * - live under `<workspace>/.worktrees/`,
 * - not be the workspace root, the repository root, or the worktrees directory itself,
 * - contain no `..` segment.
 *
 * An empty or single-segment remainder is refused: `<workspace>/.worktrees` alone is a directory many
 * tasks share, and checking a subagent "into" it would defeat §8.3's isolation.
 */
export function validateWorktreePath(
  workspaceRoot: string,
  candidate: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const normalise = (p: string): string => p.replace(/\/+$/, "");
  const root = normalise(workspaceRoot);
  if (!root.startsWith("/")) return { ok: false, reason: `Workspace root "${workspaceRoot}" is not an absolute path.` };
  const target = normalise(candidate);
  if (!target.startsWith("/")) return { ok: false, reason: `Worktree path "${candidate}" is not absolute.` };
  const segments = target.split("/");
  if (segments.includes("..")) return { ok: false, reason: `Worktree path "${candidate}" contains "..".` };
  if (segments.includes(".")) return { ok: false, reason: `Worktree path "${candidate}" contains ".".` };
  const prefix = `${root}/${WORKTREES_DIR}/`;
  if (!target.startsWith(prefix)) {
    return {
      ok: false,
      reason: `Worktree path "${candidate}" is not inside "${prefix}". A subagent checked out anywhere else would share the parent's tree.`,
    };
  }
  const remainder = target.slice(prefix.length);
  if (remainder.length === 0 || remainder.includes("/")) {
    // Deliberately strict: one directory per task, directly under `.worktrees`. A nested path would make
    // two tasks able to nest inside each other, and §8.3 forbids sharing a working tree.
    return { ok: false, reason: `Worktree path "${candidate}" must be a single directory under "${prefix}".` };
  }
  return { ok: true, path: target };
}

/* ------------------------------------------------------------------------------------------------
 * §8.5: sharing dependency directories into the new worktree
 * ---------------------------------------------------------------------------------------------- */

/**
 * The file operations provisioning needs, kept to two operations rather than a whole shell.
 *
 * Same reason as `GitPort`: §17 says shell and file operations go through the authorised environment, and
 * the module must not own a shell. In the app `environmentProvisionPort` wraps
 * `ExecutionEnvironment.executeArgv`; in tests a recording double is enough.
 *
 * Both methods are given *absolute guest paths*. Callers never pass a shell string, so no path is ever
 * reinterpreted by a shell.
 */
export interface ProvisionPort {
  /**
   * Whether anything at all occupies `path`.
   *
   * `present` covers a directory, a file and a *dangling* symlink, because `ln -s` into a dangling link's
   * place would replace it and into an existing directory's place would create `dir/<name>` — the
   * "never overwrite" requirement is only meaningful if this probe can tell all of those apart from empty.
   */
  exists(path: string): Promise<"present" | "absent">;
  /** Create `link` as a symlink to `target`. A failure is a reason, never a throw (§13.3). */
  symlink(target: string, link: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}

/**
 * A `ProvisionPort` over the guest's own shell.
 *
 * `executeArgv` with positional arguments rather than `execute("ln -s …")`: the target and the link are
 * repository-derived text, and a shell string would reinterpret it. The `sh -c` scripts read their
 * argument as `$1`, so a path containing a space, a quote or `$` cannot become shell syntax.
 *
 * `ln -sT` (`--no-target-directory`) rather than plain `ln -s`: without `-T`, `ln -s target link` where
 * `link` is an existing directory creates `link/<basename of target>` *inside* it and reports success —
 * a silent overwrite of the wrong thing. `exists()` is checked first as well, so this is the second
 * guard rather than the only one.
 */
export function environmentProvisionPort(environment: ExecutionEnvironment): ProvisionPort {
  return {
    async exists(path) {
      const result = await environment.executeArgv(
        "sh",
        ["-c", 'if [ -e "$1" ] || [ -L "$1" ]; then printf present; else printf absent; fi', "_", path],
        {},
      );
      // Anything but an explicit `absent` is treated as present: guessing "absent" would let the next step
      // overwrite something, and the failure mode of *not* linking is visible in the outcome.
      return result.stdout.trim() === "absent" ? "absent" : "present";
    },
    async symlink(target, link) {
      try {
        const result = await environment.executeArgv("ln", ["-sT", target, link], {});
        if (result.exitCode === 0) return { ok: true };
        const said = result.stderr.trim() || result.stdout.trim() || `ln exited ${String(result.exitCode ?? "null")}`;
        return { ok: false, reason: said };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

/** One discovered directory that was deliberately not linked, and why. Reported, never silent. */
export interface DependencySkip {
  /** Repository-relative path, e.g. `node_modules`. */
  path: string;
  reason: string;
}

/**
 * What happened to dependency directories for one worktree (PRD 09 §8.5).
 *
 * Carried on the `WorktreePlan` so `subagent-runner.ts` can say "dependencies were not shared, so tests
 * could not run" in its findings. That sentence is the whole reason this type exists: a subagent whose
 * worktree has no `node_modules` runs `vitest`, gets `not found`, and the runner's `testsFrom` then reports
 * `passed: 0, failed: 0` — which reads like "no tests matched" and is actually "nothing could run".
 */
export interface DependencySharing {
  /**
   * - `shared`: at least one directory is linked; the subagent can run the project's tools.
   * - `none`: discovery worked and found nothing worth linking, so the worktree has no dependencies.
   * - `unavailable`: nothing was attempted or discovery failed; the worktree has no dependencies.
   *
   * There is no `ok: true` variant that omits the linked list, and no way to express "assume it worked".
   */
  status: "shared" | "none" | "unavailable";
  /** The repository root the link targets were resolved against, or null when nothing was attempted. */
  repoRoot: string | null;
  /** Repository-relative paths that are now symlinked into the worktree. */
  linked: readonly string[];
  /** Directories that were found or requested but not linked, each with a reason. */
  skipped: readonly DependencySkip[];
  /** One sentence for `status !== "shared"`, or null. Prose lives in `describeDependencySharing`. */
  reason: string | null;
}

/**
 * Path segments that must never be shared, whatever the repository's ignore rules say.
 *
 * This is an *isolation* refusal, not a compatibility one, which is why it is not caller-configurable:
 * a linked worktree container would put a sibling task's working tree behind one path from inside this
 * worktree, and §8.3 forbids two tasks sharing (or reaching into) a working tree. `.git` is here for the
 * same class of reason — a symlinked `.git` would let one worktree write another repository's refs.
 */
const NEVER_SHARE_SEGMENTS: readonly string[] = [".git", ".worktrees", ".sxh-worktrees", "worktrees"];

/**
 * Ignored directories that are build *output*, not a package store.
 *
 * §8.5 permits sharing "Build caches", and separately forbids letting concurrent build operations corrupt
 * shared mutable state. A symlinked `dist/` is the second thing, not the first: two subagents building at
 * once would overwrite each other's artifacts and the result would be a build that "succeeded" with half of
 * somebody else's output. Named individually so that a *missing* entry is a visible omission in this list
 * rather than an unstated policy — this is the one place a name list is honest, because the claim is
 * narrow ("these names are outputs") rather than "these names are the only dependencies".
 */
const OUTPUT_DIRECTORIES: readonly string[] = [
  "dist",
  "dist-ssr",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  "storybook-static",
  ".turbo",
  ".parcel-cache",
];

/**
 * Discover the parent repository's ignored directories, for §8.5 sharing.
 *
 * ## Why git's ignore rules and not a name list
 *
 * The property that matters is "a fresh `git worktree add` does not contain this". That is exactly the set
 * of directories git does not track, and git already knows it: `git status --ignored=matching --porcelain`
 * lists each ignored path, including nested ones that a repository ignores inside a tracked parent
 * (`public/distros/` here). A hard-coded `["node_modules"]` would cover npm and nothing else — not
 * `.venv`, not `target`, not `vendor`, not this repository's own `.tooling` — and a subagent in a Rust or
 * Python repository would silently have no dependencies, which is the failure this task exists to remove.
 *
 * `--ignored=matching` rather than plain `--ignored`: the traditional mode stops at the first ignored
 * directory and reports `public/` instead of `public/distros/`, which would link a tracked-parent path
 * and be refused by the "never overwrite" guard. Measured against git 2.53 in this repository; the older
 * form's output is what `tests/worktree.test.ts` pins the parser against.
 *
 * ## What it does not cover, stated plainly
 *
 * - a dependency directory that is **tracked** (some repositories commit `vendor/`): never discovered,
 *   because the checkout already has it — which is correct, not a gap.
 * - a directory ignored only by rules git cannot see at the queried `cwd` (a global excludes file is
 *   included by `--exclude-standard`; a `core.excludesFile` outside the guest's home is not).
 * - a path in `NEVER_SHARE_SEGMENTS` or `OUTPUT_DIRECTORIES`: discovered and then skipped with a reason,
 *   which is reported rather than hidden.
 * - the *contents*: this lists directories. A repository that needs a single ignored *file* (a `.env`) gets
 *   nothing, and the finding says dependencies were shared so it will not claim otherwise.
 */
export async function discoverSharedDependencies(
  git: GitPort,
  repoRoot: string,
  signal?: AbortSignal,
): Promise<
  { ok: true; directories: readonly string[]; skipped: readonly DependencySkip[] } | { ok: false; reason: string }
> {
  const result = await git.run(["status", "--ignored=matching", "--porcelain", "-z"], {
    cwd: repoRoot,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0) {
    return {
      ok: false,
      reason: result.stderr.trim() || result.stdout.trim() || `git exited ${String(result.code)}`,
    };
  }
  const directories: string[] = [];
  const skipped: DependencySkip[] = [];
  // `-z` separates records by NUL and never quotes a path, so a name with a space or a non-ASCII byte
  // arrives intact instead of as C-escaped text (`"src/with space"`) that would be linked literally.
  for (const record of result.stdout.split("\0")) {
    const line = record.replace(/^\n/, "");
    if (!line.startsWith("!! ")) continue;
    const path = line.slice(3);
    // Directories only: a trailing "/" is how porcelain marks one. An ignored *file* is not a dependency
    // directory, and `ln -s` at its path would fail — reported, but noise.
    if (!path.endsWith("/")) continue;
    const clean = path.replace(/\/+$/, "");
    const verdict = classifyShareable(clean);
    if (verdict !== null) skipped.push({ path: clean, reason: verdict });
    else directories.push(clean);
  }
  // Sorted so the outcome is stable and two runs can be compared; the order git emits is by path anyway,
  // but a caller must not depend on it.
  return { ok: true, directories: directories.sort(), skipped };
}

/**
 * Why a repository-relative path may not be shared, or null when it may.
 *
 * Pure and total: every refusal has a sentence, so `discoverSharedDependencies` cannot drop a directory
 * without recording it.
 */
export function classifyShareable(path: string): string | null {
  if (path.length === 0) return "an empty path is not a directory";
  if (path.startsWith("/")) return "an absolute path cannot be resolved against the repository";
  const segments = path.split("/");
  if (segments.includes("..")) return 'the path contains ".." and could leave the repository';
  if (segments.includes(".") || segments.includes("")) return "the path is not a plain relative path";
  const forbidden = segments.find((segment) => NEVER_SHARE_SEGMENTS.includes(segment));
  if (forbidden !== undefined) {
    return `"${forbidden}" holds a working tree or git's own data; §8.3 forbids sharing one, so linking it would let this subagent reach another task's tree`;
  }
  const leaf = segments[segments.length - 1] ?? "";
  if (OUTPUT_DIRECTORIES.includes(leaf)) {
    return "this is a build output directory, not a package store: two concurrent builds would overwrite each other's artifacts, which §8.5 forbids";
  }
  return null;
}

/**
 * Validate a repository-relative path *as a link target*, the way `validateWorktreePath` validates a
 * worktree path (§18).
 *
 * The target must be a plain relative path that resolves inside `repoRoot`, with no `..`, no `.` and no
 * empty segment; the resolved string must still start with `<repoRoot>/`. Both checks are kept because they
 * fail differently: the segment check catches an attempt, the prefix check catches a bug in the join.
 */
export function resolveDependencyTarget(
  repoRoot: string,
  relative: string,
): { ok: true; target: string } | { ok: false; reason: string } {
  const root = repoRoot.replace(/\/+$/, "");
  if (!root.startsWith("/")) return { ok: false, reason: `Repository root "${repoRoot}" is not an absolute path.` };
  const reason = classifyShareable(relative);
  if (reason !== null) return { ok: false, reason };
  const target = `${root}/${relative}`;
  if (!target.startsWith(`${root}/`)) {
    return { ok: false, reason: `"${target}" does not resolve inside "${root}".` };
  }
  return { ok: true, target };
}

/** Nothing was provisioned, with the reason recorded. Used for every path where nothing is attempted. */
function unavailable(reason: string, repoRoot: string | null = null): DependencySharing {
  return { status: "unavailable", repoRoot, linked: [], skipped: [], reason };
}

/** A plan's sharing outcome when no provisioning has been attempted yet (i.e. `planWorktree`). */
export const DEPENDENCIES_NOT_ATTEMPTED: DependencySharing = unavailable(
  "dependencies are linked only after the worktree exists, so `planWorktree` has nothing to report yet",
);

/**
 * Link the parent repository's dependency directories into a new worktree (PRD 09 §8.5).
 *
 * Called after a successful `worktree add` and before `allocateWorktree` reports success. Never throws:
 * every failure becomes a `DependencySharing` with a reason, because a worktree without dependencies is
 * still usable (§8's isolation is the point) and failing the allocation would lose it.
 *
 * ## Why a symlink, and what that makes unsafe
 *
 * The operation is `ln -s <parent>/<dir> <worktree>/<dir>`. A copy is not an option: `node_modules` here is
 * measured in minutes to install (600 s is the build manager's own budget for it), and N concurrent
 * subagents copying it would both burn that N times and hammer the same registry — the shared-cache
 * corruption §8.5 explicitly warns about. An isolated directory would be the other permitted route ("or
 * isolated dependency directories where necessary"), and it is not taken because nothing in the product
 * installs into a worktree: `subagent-runner.ts` removes `install_dependencies` and `build_project` from a
 * subagent's tool set precisely because they are bound to the parent's build manager.
 *
 * **What is safe:** reading. Node resolution, `vitest`, `tsc`, a language server all only read these
 * directories, and that is what a subagent does with them.
 *
 * **What is not safe, named rather than hidden:** a subagent *can* still run `npm install`/`bun install`
 * through `execute_command`, and through a symlink that writes into the parent's `node_modules` while a
 * sibling task or the foreground is using it. There is no lock here. The mitigations are (a) no install
 * *tool* is offered, (b) the runner's prompt tells the subagent not to install, and (c) the outcome reports
 * that dependencies are shared so the parent is not surprised by a tree that changed under it. If installs
 * are ever wanted inside worktrees, the shape is a lock file in `<repo>/.git/` held across the install and
 * per-worktree stores — not a bigger symlink.
 */
export async function provisionDependencies(input: {
  /** Absolute repository root, from `git rev-parse --show-toplevel`. Link targets resolve against it. */
  repoRoot: string;
  /** Absolute path of the new worktree, already validated by `validateWorktreePath`. */
  worktreePath: string;
  /** The port that makes links. `null`/absent means provisioning is not wired, and says so. */
  port: ProvisionPort | null | undefined;
  /** The discovered list, or a caller-supplied one that replaces discovery entirely. */
  directories?: readonly string[] | undefined;
  /** Discovery's skips, carried through so a caller's list does not lose them. */
  discovered?: { ok: true; directories: readonly string[]; skipped: readonly DependencySkip[] } | { ok: false; reason: string } | undefined;
  git: GitPort;
  signal?: AbortSignal;
}): Promise<DependencySharing> {
  const repoRoot = input.repoRoot.replace(/\/+$/, "");
  if (input.port === null || input.port === undefined) {
    return unavailable(
      "no provisioning port was supplied, so nothing was linked into the worktree and its test tools are probably missing",
      repoRoot,
    );
  }

  let directories: readonly string[];
  let skipped: readonly DependencySkip[];
  if (input.directories !== undefined) {
    // A caller-supplied list replaces discovery. Documented as the escape hatch for a repository whose
    // ignore rules do not describe its dependency layout (a container with a volume-mounted store, say).
    directories = input.directories;
    skipped = [];
  } else {
    const discovered =
      input.discovered ?? (await discoverSharedDependencies(input.git, repoRoot, input.signal));
    if (!discovered.ok) {
      return {
        status: "unavailable",
        repoRoot,
        linked: [],
        skipped: [],
        reason: `could not list the repository's ignored directories, so no dependencies were shared (${discovered.reason})`,
      };
    }
    directories = discovered.directories;
    skipped = discovered.skipped;
  }

  const linked: string[] = [];
  const allSkipped: DependencySkip[] = [...skipped];
  for (const relative of directories) {
    if (input.signal?.aborted === true) {
      allSkipped.push({ path: relative, reason: "the run was cancelled before this directory was linked" });
      continue;
    }
    const resolved = resolveDependencyTarget(repoRoot, relative);
    if (!resolved.ok) {
      // A caller-supplied list is validated here as strictly as a discovered one: "the caller said so" is
      // not a path guarantee, and this is the one place a bad entry could point outside the repository.
      allSkipped.push({ path: relative, reason: resolved.reason });
      continue;
    }
    const link = `${input.worktreePath.replace(/\/+$/, "")}/${relative}`;
    if (!link.startsWith(`${input.worktreePath.replace(/\/+$/, "")}/`)) {
      allSkipped.push({ path: relative, reason: `"${link}" does not resolve inside the worktree` });
      continue;
    }
    let occupied: "present" | "absent";
    try {
      occupied = await input.port.exists(link);
    } catch (error) {
      allSkipped.push({
        path: relative,
        reason: `could not tell whether the worktree already contains it: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    if (occupied === "present") {
      // Never overwrite: a tracked directory of that name is checked out, and replacing it with a symlink
      // would both hide its contents and make the checkout dirty.
      allSkipped.push({ path: relative, reason: "the worktree already contains this path (tracked or created by the checkout); left alone" });
      continue;
    }
    const made = await input.port.symlink(resolved.target, link);
    if (!made.ok) {
      allSkipped.push({ path: relative, reason: `could not create the symlink: ${made.reason}` });
      continue;
    }
    linked.push(relative);
  }

  if (linked.length > 0) {
    return { status: "shared", repoRoot, linked, skipped: allSkipped, reason: null };
  }
  if (directories.length === 0) {
    return {
      status: "none",
      repoRoot,
      linked: [],
      skipped: allSkipped,
      reason: "the repository has no ignored directory to share, so the worktree has no dependencies of its own to link",
    };
  }
  return {
    status: "unavailable",
    repoRoot,
    linked: [],
    skipped: allSkipped,
    reason: `none of the ${String(directories.length)} candidate director${directories.length === 1 ? "y" : "ies"} could be linked`,
  };
}

/**
 * What the sharing outcome means, in words a parent agent can act on.
 *
 * Returned as findings rather than prose the caller writes itself so that every caller says the same true
 * thing. A `shared` outcome still reports its *skips*, because "linked node_modules but not public/distros"
 * is a real difference to a subagent that then cannot find the kernel image.
 */
export function describeDependencySharing(sharing: DependencySharing): readonly string[] {
  const findings: string[] = [];
  if (sharing.status !== "shared") {
    findings.push(
      `No dependency directory was shared into this worktree (${sharing.reason ?? "no reason recorded"}), so the project's test and build tools were not available to the subagent. A test count of 0 here means nothing could run, not that nothing failed.`,
    );
  } else {
    findings.push(
      `Shared ${sharing.linked.join(", ")} from ${sharing.repoRoot ?? "the parent repository"} by symlink: the subagent's tools can read the parent's installed dependencies, and an install run inside the worktree would modify them.`,
    );
  }
  for (const skip of sharing.skipped) {
    findings.push(`Did not share "${skip.path}": ${skip.reason}.`);
  }
  return findings;
}

/**
 * Plan a worktree for a task, without running anything.
 *
 * Kept separate from `allocate` so a caller can show the user the branch and path (PRD §14.2 "working
 * directory, branch") before any command runs, and so the planning logic is testable with no port at all.
 */
export function planWorktree(input: {
  workspaceRoot: string;
  taskId: string;
  slug: string;
  baseRef: string;
}): AllocateOutcome {
  const branch = worktreeBranch(input.taskId, input.slug.slice(0, MAX_SLUG_LENGTH));
  if (branch === null) {
    return {
      ok: false,
      refusal: {
        kind: "invalid-branch",
        reason: `Cannot derive a branch name from task "${input.taskId}" and slug "${input.slug}": §8.2 needs both halves non-empty.`,
      },
    };
  }
  if (!isPlausibleBranchName(branch)) {
    return { ok: false, refusal: { kind: "invalid-branch", reason: `"${branch}" is not a usable git branch name.` } };
  }
  const path = `${input.workspaceRoot.replace(/\/+$/, "")}/${WORKTREES_DIR}/${branch.split("/").slice(1).join("/")}`;
  const checked = validateWorktreePath(input.workspaceRoot, path);
  if (!checked.ok) return { ok: false, refusal: { kind: "invalid-path", reason: checked.reason } };
  return {
    ok: true,
    worktree: {
      path: checked.path,
      branch,
      baseRef: input.baseRef,
      command: ["worktree", "add", "-b", branch, checked.path, input.baseRef],
      // Nothing has run yet, so nothing has been linked. Deliberately not `unavailable`: this plan is a
      // description, and `allocateWorktree` replaces the field with what actually happened.
      dependencies: DEPENDENCIES_NOT_ATTEMPTED,
    },
  };
}

/**
 * Create the worktree (§8.1), then share its dependencies in (§8.5).
 *
 * Order matters. The repository is verified first (`rev-parse --show-toplevel`), because running
 * `worktree add` in a directory that is not a repository produces a confusing git error that names the
 * wrong thing. Only then is the branch created. Only after *that* are dependency directories linked,
 * because until the worktree exists there is nowhere to link them to.
 *
 * ## Why provisioning cannot fail the allocation
 *
 * A worktree with no `node_modules` is still an isolated worktree, and §8's isolation is the guarantee this
 * function exists to provide. Failing the allocation would trade a partial capability for none. So a linking
 * failure is recorded in `worktree.dependencies` and returned as a finding by `describeDependencySharing`;
 * the runner then tells the parent that tests could not run. `provisionDependencies` never throws, and this
 * function does not inspect its outcome beyond storing it.
 *
 * ## The port
 *
 * `input.dependencies.port` is where a `ProvisionPort` comes from. Without one, nothing is linked and the
 * outcome says so plainly (`status: "unavailable"`, reason "no provisioning port was supplied"). That default
 * is deliberate rather than convenient: `worktree.ts` must not reach for an environment (no globals, §6.2) and
 * must not invent a filesystem API of its own (§17). The app wires `environmentProvisionPort(environment)` at
 * the call site; until it does, every subagent's report says dependencies were not shared instead of implying
 * its tests ran.
 */
export async function allocateWorktree(
  input: {
    workspaceRoot: string;
    taskId: string;
    slug: string;
    baseRef: string;
    signal?: AbortSignal;
    /**
     * §8.5 provisioning. Absent means "not wired", which is reported, not assumed away.
     *
     * `directories` replaces git-based discovery for a repository whose ignore rules do not describe its
     * dependency layout; it is validated by `resolveDependencyTarget` exactly as a discovered path is.
     */
    dependencies?:
      | {
          port?: ProvisionPort | null;
          directories?: readonly string[];
        }
      | null;
  },
  git: GitPort,
): Promise<AllocateOutcome> {
  const planned = planWorktree(input);
  if (!planned.ok) return planned;

  const signalOption = input.signal === undefined ? {} : { signal: input.signal };

  // Step 1: can git run at all? Probed, never inferred from the failure below, because a non-zero exit from
  // `rev-parse` cannot distinguish "no binary" from "no repository" (both exit 128 in a real guest).
  const available = await probeGit(git, { cwd: input.workspaceRoot, ...signalOption });
  if (!available) {
    return {
      ok: false,
      refusal: {
        kind: "git-unavailable",
        reason: describeMissingGit({
          workspaceRoot: input.workspaceRoot,
          probe: "`git --version` did not succeed, so the program could not be run.",
        }),
      },
    };
  }

  const root = await git.run(["rev-parse", "--show-toplevel"], {
    cwd: input.workspaceRoot,
    ...signalOption,
  });
  if (root.code !== 0) {
    return {
      ok: false,
      refusal: {
        kind: "not-a-repository",
        reason: `"${input.workspaceRoot}" is not a git repository, so §8's worktree isolation cannot be provided: ${root.stderr.trim() || root.stdout.trim() || `git exited ${String(root.code)}`}`,
      },
    };
  }

  const created = await git.run(planned.worktree.command, {
    cwd: input.workspaceRoot,
    ...signalOption,
  });
  if (created.code !== 0) {
    return {
      ok: false,
      refusal: {
        kind: "git-failed",
        reason: `git worktree add failed for "${planned.worktree.path}": ${created.stderr.trim() || created.stdout.trim() || `git exited ${String(created.code)}`}`,
        result: created,
      },
    };
  }

  // §8.5, and only here: a fresh `git worktree add` contains tracked files and nothing else, so without this
  // step every test a subagent runs fails with `vitest: not found`. It runs after the add because until the
  // worktree exists there is nowhere to link to, and its outcome is stored rather than thrown — a worktree
  // without dependencies is still an isolated worktree, and §8's isolation is what this function provides.
  const sharing = await provisionDependencies({
    // `rev-parse --show-toplevel` is the authority on where the links point. `workspaceRoot` is only the
    // directory the command was run in, which can be a subdirectory of the repository; falling back to it
    // keeps the no-port case comprehensible rather than linking against an empty string.
    repoRoot: root.stdout.trim() === "" ? input.workspaceRoot : root.stdout.trim(),
    worktreePath: planned.worktree.path,
    port: input.dependencies?.port ?? null,
    ...(input.dependencies?.directories === undefined ? {} : { directories: input.dependencies.directories }),
    git,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  return { ok: true, worktree: { ...planned.worktree, dependencies: sharing } };
}

/** What to do with a finished task's worktree (§8.3, §17 "worktree cleanup policies"). */
export type CleanupAction =
  | { action: "remove"; reason: string; command: readonly string[] }
  | { action: "preserve"; reason: string };

/**
 * Decide whether a worktree may be removed.
 *
 * §8.3: *"Worktree cleanup must never delete unmerged user changes."* So the only path to `remove` is the
 * caller stating that the branch is merged **and** that the working tree is clean. Anything else is
 * preserved with a reason a person can read. There is no override argument, because an override is how
 * this rule gets broken in practice.
 */
export function planCleanup(input: {
  path: string;
  branch: string;
  merged: boolean;
  hasUncommittedChanges: boolean;
}): CleanupAction {
  if (input.hasUncommittedChanges) {
    return {
      action: "preserve",
      reason: `"${input.path}" has uncommitted changes. Removing it would delete work that was never committed, which §8.3 forbids.`,
    };
  }
  if (!input.merged) {
    return {
      action: "preserve",
      reason: `Branch "${input.branch}" is not merged. Its worktree is kept so the work is not lost (§8.3, §11: a subagent's completion does not imply its changes are integrated).`,
    };
  }
  return {
    action: "remove",
    reason: `"${input.branch}" is merged and its tree is clean.`,
    command: ["worktree", "remove", input.path],
  };
}

/**
 * The worktrees that exist, as git reports them (§8.1 inspection, §14.5 "view worktrees").
 *
 * `git worktree list --porcelain` is parsed rather than `--short`, because the porcelain form is the
 * documented stable one and includes the branch ref for each entry.
 */
export function parseWorktreeList(stdout: string): { path: string; branch: string | null }[] {
  const entries: { path: string; branch: string | null }[] = [];
  let path: string | null = null;
  let branch: string | null = null;
  const flush = (): void => {
    if (path !== null) entries.push({ path, branch });
    path = null;
    branch = null;
  };
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    if (line.length === 0) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      path = line.slice("worktree ".length);
    } else if (line.startsWith("branch ")) {
      branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (line === "detached") {
      branch = null;
    }
  }
  flush();
  return entries;
}
