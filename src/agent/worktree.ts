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
 */

/** The git commands this module needs. In the app these are guest shell commands. */
export interface GitPort {
  /**
   * Run a git command in the guest and return what happened.
   *
   * `cwd` is a guest path. The implementation is expected to run `git -C <cwd> …` or equivalent, and to
   * return a non-zero `code` rather than throwing when git fails — git's own refusals (a path already
   * checked out, a dirty tree) are information, not exceptions.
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
}

export type AllocateFailure =
  | { kind: "invalid-branch"; reason: string }
  | { kind: "invalid-path"; reason: string }
  | { kind: "git-failed"; reason: string; result: GitResult }
  | { kind: "not-a-repository"; reason: string };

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
    },
  };
}

/**
 * Create the worktree (§8.1).
 *
 * Order matters. The repository is verified first (`rev-parse --show-toplevel`), because running
 * `worktree add` in a directory that is not a repository produces a confusing git error that names the
 * wrong thing. Only then is the branch created.
 */
export async function allocateWorktree(
  input: {
    workspaceRoot: string;
    taskId: string;
    slug: string;
    baseRef: string;
    signal?: AbortSignal;
  },
  git: GitPort,
): Promise<AllocateOutcome> {
  const planned = planWorktree(input);
  if (!planned.ok) return planned;

  const root = await git.run(["rev-parse", "--show-toplevel"], {
    cwd: input.workspaceRoot,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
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
    ...(input.signal === undefined ? {} : { signal: input.signal }),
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
  return planned;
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
