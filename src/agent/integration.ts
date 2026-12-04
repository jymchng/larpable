/**
 * Integration and conflict resolution for concurrent subagents (PRD 09 §11).
 *
 * ## Why this module makes decisions out of plain data and nothing else
 *
 * §11 is a list of *judgements* — is this branch stale, do these two tasks touch the same file, in what
 * order should they land — and every one of them is a place where a confident guess is worse than no
 * answer. Doing them here, as pure functions, means each judgement can be tested with a hand-written
 * fact set, and means the caller cannot accidentally acquire the authority to decide something it has no
 * evidence for. There is no git, no `child_process` and no filesystem access in this file on purpose: the
 * caller measures the repository (`git rev-list`, `git diff --name-only`) and hands the measurements in.
 *
 * The consequence is that this module knows only what it was told, which shapes most of the types below.
 * A fact the caller did not supply is *absent*, never defaulted: an unknown base commit is `unknown`, an
 * unsupplied generated-file list makes that check `not-performed`, and neither ever renders as "clean".
 *
 * ## The three refusals that are the point of the file
 *
 * 1. **No automatic merge.** §11.2's last two sentences are "do not automatically merge every completed
 *    subagent" and "a subagent's completion does not imply its changes are integrated". So no plan ever
 *    contains a `merge` step for a task the foreground agent has not explicitly approved. With no
 *    `approved` list the plan is a *proposal*: review and test steps, in order, and not one merge. This
 *    is a refusal, not a default — a caller that wants merges has to say which tasks it decided to
 *    integrate, and the plan is then built to put review and tests *in front of* each one.
 *
 * 2. **"Not checked" is not "clean".** The recurring failure in this repository is a function returning
 *    `[]` for both "I looked and found nothing" and "I never looked". `conflictFreeVerdict` therefore has
 *    three outcomes and `incomplete` wins over `clean`; `notPerformed` names every check that had no
 *    input. A caller may not read an empty `conflicts` array as a clearance while `notPerformed` is
 *    non-empty, and the type makes that state visible instead of inferring it.
 *
 * 3. **No invented measurements.** §11.1 asks for "conflicting commits" and "merge conflicts". Neither is
 *    decidable from branch names and file lists: the first needs the commit graph and the second needs
 *    `git merge-tree`. Rather than approximating them with file overlap (which would be a plausible phrase
 *    in a report and a lie in fact), both are reported as not performed, with the reason the caller can
 *    act on. File overlap and generated-file collision *are* decided, because the caller supplies the
 *    data they need.
 *
 * ## Why the merge order is "fewest overlapping files, then task id"
 *
 * §11.2 says to prefer merging independent branches. Ordering by *how much a branch collides* puts every
 * branch with zero overlap first, so the ordinary case — three agents touching three different areas —
 * lands with no conflict resolution at all, and each merge shrinks what the later ones have to reconcile.
 * Fewest-first minimises the amount of conflicting state the head accumulates before the hard branch is
 * attempted, which is the opposite of merging the hairiest branch first and then resolving the rest
 * against a mixture.
 *
 * The task id tiebreak is what makes the order a *total* order rather than merely a sorted preference,
 * so the same facts always produce the same list regardless of the order the caller enumerated the
 * candidates in. Comparison is by code unit, not `localeCompare` — a locale-sensitive comparison would
 * make the plan depend on the host's language, and "same input, same plan" is the whole property.
 */

import {
  integrationBlockers,
  isReadyToIntegrate,
  type SubagentResult,
  type SubagentStatus,
} from "./subagent-result";

/**
 * One subagent's finished work, as an integration candidate.
 *
 * `changedFiles` lives on the `SubagentResult` and is deliberately *not* repeated here: two copies of the
 * same fact is two chances for them to disagree, and the conflict report would then be computed from a
 * file list the result itself does not claim.
 */
export interface IntegrationCandidate {
  result: SubagentResult;
  /** The branch the subagent's commits are on. Needed because "merge" is meaningless without a ref. */
  branch: string;
  /**
   * The commit the branch was cut from, as the caller measured it.
   *
   * `null` — not `""`, not the head commit — when the caller does not know it. The distinction is load
   * bearing: `null` becomes an `unknown` staleness verdict, and an unknown base is never reported as up to
   * date.
   */
  baseCommit: string | null;
}

/** Everything the caller measured, which is everything these decisions may rest on. */
export interface IntegrationFacts {
  /** The foreground branch's tip at the moment of planning. */
  headCommit: string;
  candidates: readonly IntegrationCandidate[];
  /**
   * Every commit that is an ancestor of (or equal to) `headCommit` — i.e. `git rev-list <headCommit>`.
   *
   * Absent means *not measured*, and stale-base detection then reports `unknown` per candidate plus a
   * `not-performed` entry. Do not pass an empty array for "I did not look": an empty array is a claim that
   * the head commit has no ancestors at all, which is only true of the root commit.
   */
  ancestorsOfHead?: readonly string[];
  /**
   * Paths the caller considers shared and generated: lockfiles, codegen output, snapshots.
   *
   * The caller supplies these because only the caller knows the project's conventions — a module that
   * hard-coded `package-lock.json` would be silently wrong for a Bun project with a `bun.lock`, and being
   * silently wrong here is exactly how two branches regenerate the same file and "merge cleanly" into a
   * broken tree. Matching is exact string equality, deliberately: a glob implementation would let the
   * caller believe `**\/*.lock` is covered while matching something subtly different.
   */
  generatedPaths?: readonly string[];
  /**
   * The task ids the foreground agent has decided to integrate.
   *
   * Absent means it has decided nothing, and the plan then proposes an order without a single merge step.
   * This is §11.2's "the foreground agent must retain control" written as a parameter rather than a
   * comment.
   */
  approved?: readonly string[];
}

/** The §11.1 checks this module classifies. Three are decidable from the supplied facts; two are not. */
export type CheckName =
  | "overlapping-files"
  | "shared-generated-files"
  | "stale-base"
  | "merge-conflicts"
  | "conflicting-commits";

/**
 * A check that was **not** performed, and why.
 *
 * This type exists so that "no conflicts" can never be inferred from an absence. A report that detected
 * nothing but lists entries here has established nothing about those checks.
 */
export interface NotPerformedCheck {
  check: CheckName;
  /** What the caller did not supply, or what cannot be decided without the repository. */
  reason: string;
}

/**
 * What is known about one candidate's base relative to the head.
 *
 * Three cases, not two. `unknown` exists because collapsing it into `up-to-date` is the silent version of
 * a stale branch, and collapsing it into `stale` would send the foreground agent to rebase a branch
 * nothing suggests is behind.
 */
export type StalenessVerdict =
  | { kind: "up-to-date"; taskId: string; baseCommit: string }
  | { kind: "stale"; taskId: string; baseCommit: string; headCommit: string; detail: string }
  /** `baseCommit` is `null` when the caller never measured it; `detail` says which of the two reasons applies. */
  | { kind: "unknown"; taskId: string; baseCommit: string | null; detail: string };

/** Something found that the foreground agent has to deal with before or during integration. */
export type IntegrationConflict =
  | {
      kind: "overlapping-files";
      file: string;
      /** Sorted. Two or more task ids, because one task cannot overlap itself. */
      tasks: readonly string[];
    }
  | {
      kind: "shared-generated-files";
      file: string;
      /**
       * Sorted, and allowed to be a **single** task: see the module's `sharedGenerated` note below. One
       * branch regenerating a lockfile is already a problem for integration, because the next branch to
       * regenerate it produces a hunks-overlap that neither side's tests catch.
       */
      tasks: readonly string[];
    }
  | { kind: "stale-base"; taskId: string; baseCommit: string; headCommit: string; detail: string };

export interface ConflictReport {
  /** Everything found, in a deterministic order: stale bases by task id, then files alphabetically. */
  conflicts: readonly IntegrationConflict[];
  /** One verdict per candidate, sorted by task id. The `unknown` ones are the reason `clean` is unreachable. */
  staleness: readonly StalenessVerdict[];
  /** Checks that could not be performed. Non-empty means the report is **incomplete**, not clean. */
  notPerformed: readonly NotPerformedCheck[];
  /**
   * Tasks that share no modified file with any other candidate — §11.2's "independent branches", stated
   * as the narrower fact that was actually checked. Sorted.
   */
  noFileOverlap: readonly string[];
  /**
   * Problems with the input that make the report itself unreliable — today, duplicate task ids. Kept
   * separate from `conflicts` because it is not a property of the work; it is a property of the question.
   */
  inputProblems: readonly string[];
}

/** One task's position in the recommended merge order. */
export interface PlannedOrderEntry {
  taskId: string;
  branch: string;
  /** 1-based position, so the plan reads as steps rather than as a set. */
  position: number;
  /** Distinct files this task shares with candidates *earlier* in the order. Empty means a clean merge of the files. */
  overlappingWithEarlier: readonly string[];
  /** Whether the foreground agent approved integrating this task; absent approvals mean `false` for all. */
  approved: boolean;
  /** Why this task sits at this position, in words the foreground agent can act on. */
  reason: string;
}

/**
 * One thing the foreground agent should do, in order.
 *
 * Every `merge` is preceded by a `review-diff` and a `run-tests` for the same task, so a plan can never be
 * reduced to "merge these". §11's workflow (inspect, review, test, merge, resolve, verify) is the shape of
 * this union.
 */
export type IntegrationStep =
  | { kind: "hold"; taskId: string; status: SubagentStatus; why: readonly string[] }
  | { kind: "review-diff"; taskId: string; branch: string; why: string }
  | { kind: "run-tests"; taskId: string; commands: readonly string[]; why: string }
  | { kind: "rebase-before-merge"; taskId: string; baseCommit: string; headCommit: string; why: string }
  | { kind: "manual-attention"; taskId: string; files: readonly string[]; why: string }
  | { kind: "merge"; taskId: string; branch: string; why: string }
  | { kind: "resolve-conflicts"; taskId: string; files: readonly string[]; why: string }
  | { kind: "verify-combined"; why: string };

export interface IntegrationPlan {
  /** The recommended order. Empty when no candidate is integratable (all held). */
  order: readonly PlannedOrderEntry[];
  /** The foreground agent's to-do list. Begins with holds, ends with combined verification. */
  steps: readonly IntegrationStep[];
  /** Results §11 forbids planning for, with the §10 reasons, sorted by task id. */
  held: ReadonlyArray<{ taskId: string; status: SubagentStatus; reasons: readonly string[] }>;
  /** Completed, integratable, and *not* approved. Nothing is planned for them; they wait for a decision. */
  awaitingApproval: readonly string[];
  /** The report this plan was built from, so a caller can render both from one call. */
  report: ConflictReport;
  /** One paragraph a person can read. Never claims absence of a check that was not performed. */
  summary: string;
}

/**
 * Read `generatedPaths` into a lookup, or `undefined` when the caller did not supply it.
 *
 * Returning `undefined` rather than an empty `Set` is the whole honesty rule in one line: an empty set and
 * a missing set would otherwise be indistinguishable downstream, and "no generated files were touched"
 * would be printed by a run that never looked.
 */
function generatedLookup(facts: IntegrationFacts): Set<string> | undefined {
  if (facts.generatedPaths === undefined) return undefined;
  return new Set(facts.generatedPaths);
}

/** Code-unit comparison: deterministic across hosts and locales. See the module header. */
function byTaskId(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Map each modified file to the distinct task ids that modified it. */
function fileOwners(candidates: readonly IntegrationCandidate[]): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const candidate of candidates) {
    for (const file of candidate.result.changedFiles) {
      // A result that lists the same path twice is a reporting quirk, not two changes: a task id is added to
      // a file's owner list at most once, so a task can never be reported as overlapping *itself*. This
      // `includes` check is the only thing enforcing it — an earlier per-task `seen` set was removed because
      // mutation-checking showed it changed nothing (it was shadowed by this one), and a guard that never
      // fires is a guard nobody should have to reason about.
      const existing = owners.get(file);
      if (existing === undefined) owners.set(file, [candidate.result.taskId]);
      else if (!existing.includes(candidate.result.taskId)) existing.push(candidate.result.taskId);
    }
  }
  return owners;
}

/** How many distinct files a task shares with at least one other task. Zero is §11.2's "independent". */
function overlapCounts(candidates: readonly IntegrationCandidate[]): Map<string, number> {
  const owners = fileOwners(candidates);
  const counts = new Map<string, number>();
  for (const candidate of candidates) counts.set(candidate.result.taskId, 0);
  for (const tasks of owners.values()) {
    if (tasks.length < 2) continue;
    for (const taskId of tasks) counts.set(taskId, (counts.get(taskId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Decide one candidate's staleness from the supplied measurements.
 *
 * The three-way split, and why each case is decided the way it is:
 *
 * - A base equal to the head is up to date **without** an ancestry list, because a commit is trivially its
 *   own ancestor. That is arithmetic, not a measurement, so it does not need the caller to have run one.
 * - With no base commit at all the verdict is `unknown`. Never up to date: an unmeasured base is the
 *   ordinary shape of a worktree created from a stale ref that nobody recorded.
 * - With a base but no ancestry list the verdict is also `unknown`, and the reason names the missing
 *   measurement rather than pretending the branch is behind. Reporting `stale` here would be an invented
 *   fact; the caller would rebase a branch for no reason.
 */
function judgeStaleness(candidate: IntegrationCandidate, facts: IntegrationFacts): StalenessVerdict {
  const { taskId } = candidate.result;
  const base = candidate.baseCommit;

  if (base === null) {
    return {
      kind: "unknown",
      taskId,
      baseCommit: null,
      detail: `The base commit of "${candidate.branch}" was not supplied, so whether it is behind "${facts.headCommit}" is not known.`,
    };
  }

  if (base === facts.headCommit) {
    return { kind: "up-to-date", taskId, baseCommit: base };
  }

  if (facts.ancestorsOfHead === undefined) {
    return {
      kind: "unknown",
      taskId,
      baseCommit: base,
      detail: `"${candidate.branch}" was cut from ${base}, but the ancestry of ${facts.headCommit} was not supplied, so it is not known whether that is behind the head.`,
    };
  }

  if (facts.ancestorsOfHead.includes(base)) {
    return { kind: "up-to-date", taskId, baseCommit: base };
  }

  return {
    kind: "stale",
    taskId,
    baseCommit: base,
    headCommit: facts.headCommit,
    detail: `"${taskId}" was cut from ${base}, which is not an ancestor of the head ${facts.headCommit}, so its diff is against an older tree and its tests did not see the head's changes.`,
  };
}

/**
 * §11.1's conflict detection over the supplied facts.
 *
 * Detection is deliberately **not** gated on `result.status`. A `partial` result is still a set of changes
 * that overlaps another set of changes, and that stays true whether or not it is ever integrated; hiding it
 * would also make the report change shape as statuses change, which makes it useless as a record. The
 * *plan* is where status is decisive.
 *
 * Supersession: a file that appear in `generatedPaths` is reported once, as `shared-generated-files`, even
 * when two tasks touch it. Emitting both kinds for the same file would double the noise without adding a
 * fact, and the generated kind is the more urgent of the two.
 */
export function detectConflicts(facts: IntegrationFacts): ConflictReport {
  const notPerformed: NotPerformedCheck[] = [];
  const inputProblems: string[] = [];
  const generated = generatedLookup(facts);

  const seenTaskIds = new Set<string>();
  for (const candidate of facts.candidates) {
    const { taskId } = candidate.result;
    if (seenTaskIds.has(taskId)) {
      inputProblems.push(
        `Task id "${taskId}" appears more than once, so the order below cannot name a single branch for it.`,
      );
    }
    seenTaskIds.add(taskId);
  }

  // --- §11.1 shared generated-file changes ------------------------------------------------------------
  const generatedConflicts: IntegrationConflict[] = [];
  if (generated === undefined) {
    notPerformed.push({
      check: "shared-generated-files",
      reason:
        "The caller supplied no generated-file paths, so nothing was compared against them. This report says nothing about lockfiles or codegen output.",
    });
  } else {
    const owners = fileOwners(facts.candidates);
    const generatedFiles = [...owners.keys()].filter((file) => generated.has(file)).sort(byTaskId);
    for (const file of generatedFiles) {
      const tasks = [...(owners.get(file) ?? [])].sort(byTaskId);
      // Note there is no `tasks.length < 2` guard here, and that is the requirement: a *single* task
      // touching a generated file already needs manual attention, because the collision appears when the
      // next branch regenerates the same file, not when this one does.
      generatedConflicts.push({ kind: "shared-generated-files", file, tasks });
    }
  }

  // --- §11.1 overlapping modified files ---------------------------------------------------------------
  const owners = fileOwners(facts.candidates);
  const overlapConflicts: IntegrationConflict[] = [...owners.entries()]
    .filter(([file, tasks]) => tasks.length > 1 && !(generated?.has(file) ?? false))
    .map(([file, tasks]) => ({ kind: "overlapping-files" as const, file, tasks: [...tasks].sort(byTaskId) }))
    .sort((a, b) => byTaskId(a.file, b.file));

  // --- §11.1 stale base commits ----------------------------------------------------------------------
  const staleness = facts.candidates
    .map((candidate) => judgeStaleness(candidate, facts))
    .sort((a, b) => byTaskId(a.taskId, b.taskId));

  const staleConflicts: IntegrationConflict[] = staleness
    .filter((verdict): verdict is Extract<StalenessVerdict, { kind: "stale" }> => verdict.kind === "stale")
    .map((verdict) => ({
      kind: "stale-base",
      taskId: verdict.taskId,
      baseCommit: verdict.baseCommit,
      headCommit: verdict.headCommit,
      detail: verdict.detail,
    }));

  if (facts.ancestorsOfHead === undefined) {
    notPerformed.push({
      check: "stale-base",
      reason:
        "No ancestry list for the head commit was supplied, so no branch could be shown to be behind it. Every base that is not the head is reported as unknown, not as up to date.",
    });
  }

  // --- §11.1 the two checks that need the repository --------------------------------------------------
  notPerformed.push({
    check: "merge-conflicts",
    reason:
      "Whether two branches textually conflict depends on the blobs, not on their file lists, so it needs `git merge-tree`. Not decided here.",
  });
  notPerformed.push({
    check: "conflicting-commits",
    reason:
      "Commit-level conflict needs the commit graph (which commits the other branch already contains). File overlap is not a substitute for it, so it is not reported as if it were.",
  });

  const overlapCount = overlapCounts(facts.candidates);
  const noFileOverlap = [...overlapCount.entries()]
    .filter(([, count]) => count === 0)
    .map(([taskId]) => taskId)
    .sort(byTaskId);

  return {
    // Stale bases first: a stale branch changes what its diff even means, so it is the fact a reader needs
    // before the file arguments.
    conflicts: [...staleConflicts, ...generatedConflicts, ...overlapConflicts],
    staleness,
    notPerformed,
    noFileOverlap,
    inputProblems,
  };
}

/**
 * What the report establishes about conflicts as a whole.
 *
 * Three values because the honest answers are three:
 *
 * - `conflicts` — something was found. Enough said, regardless of what else was skipped, because one real
 *   conflict already blocks a clean integration.
 * - `incomplete` — nothing was found, but at least one check could not be performed, so "no conflicts" is
 *   **not** established. This is the value that stops an empty array from being read as a clearance.
 * - `clean` — nothing found and every check performed. The only state in which absence of evidence is
 *   evidence of absence.
 */
export function conflictFreeVerdict(report: ConflictReport): "clean" | "conflicts" | "incomplete" {
  if (report.conflicts.length > 0) return "conflicts";
  if (report.notPerformed.length > 0) return "incomplete";
  return "clean";
}

/**
 * One paragraph naming the tasks, the files and the kinds, or explaining why it cannot.
 *
 * Always says something: a function that returns `null` for "fine" invites the caller to print nothing,
 * and printing nothing is how a `not-performed` check disappears from the user's screen.
 */
export function describeConflictReport(report: ConflictReport): string {
  const parts: string[] = [];

  for (const conflict of report.conflicts) {
    switch (conflict.kind) {
      case "stale-base":
        parts.push(conflict.detail);
        break;
      case "shared-generated-files":
        // The single-task wording is different on purpose: there is no collision *yet*, and saying "two
        // tasks" would be false.
        parts.push(
          conflict.tasks.length === 1
            ? `Task "${conflict.tasks[0] ?? ""}" modifies the generated file ${conflict.file}; a later branch regenerating that file will collide with it silently, so it needs manual reconciliation.`
            : `Tasks ${conflict.tasks.map((taskId) => `"${taskId}"`).join(", ")} each modify the generated file ${conflict.file}, which will conflict on regeneration rather than on merge.`,
        );
        break;
      case "overlapping-files":
        parts.push(
          `Tasks ${conflict.tasks.map((taskId) => `"${taskId}"`).join(", ")} both modify ${conflict.file}, so the later one has to be reconciled against the earlier one's version.`,
        );
        break;
    }
  }

  for (const problem of report.inputProblems) parts.push(problem);

  const skipped = report.notPerformed.map((entry) => entry.check);
  const skippedSentence =
    skipped.length === 0
      ? "Every conflict check in §11.1 was performed."
      : `These checks were NOT performed, so this report does not clear them: ${skipped.join(", ")}.`;

  if (parts.length === 0) {
    return report.notPerformed.length === 0
      ? `No conflicts were found. ${skippedSentence}`
      : `No conflicts were found by the checks that ran, but that is not a clean bill of health. ${skippedSentence}`;
  }
  return `${parts.join(" ")} ${skippedSentence}`;
}

/**
 * Files this task shares with *another* candidate, regardless of which one lands first.
 *
 * Used to sharpen the review step rather than to decide a merge order: the reviewer should know before
 * reading the diff which hunks are the ones a sibling branch also rewrote, because that is where a
 * plausible-looking change and a correct one differ.
 */
function sharedFilesFor(conflict: ConflictReport, taskId: string): string[] {
  return conflict.conflicts
    .filter(
      (entry): entry is Extract<IntegrationConflict, { tasks: readonly string[] }> =>
        entry.kind === "overlapping-files" && entry.tasks.includes(taskId),
    )
    .map((entry) => entry.file)
    .sort(byTaskId);
}

/**
 * §11.2's integration plan: an ordered list of what the foreground agent should do.
 *
 * The shape encodes the refusals rather than documenting them:
 *
 * - A result that is not `completed` per §10 gets a `hold` step and no place in the order. `isReadyToIntegrate`
 *   is the single gate, so this module cannot drift from §10's definition of finished.
 * - A completed result that the caller has not put in `approved` gets no steps at all and is listed in
 *   `awaitingApproval`. Nothing is merged on the strength of completion alone.
 * - Every merge is preceded by `review-diff` and `run-tests` for the same task, and every plan that merges
 *   anything ends with `verify-combined`. §11's steps 3, 4 and 7 are not optional.
 *
 * The order is independent of the order the candidates were supplied in: fewest overlapping files first,
 * then task id (see the module header for why). Two runs over the same facts and a different enumeration
 * therefore yield identical plans, which is what makes a plan reviewable at all.
 */
export function planIntegration(facts: IntegrationFacts): IntegrationPlan {
  const report = detectConflicts(facts);
  const approved = facts.approved === undefined ? undefined : new Set(facts.approved);

  const held = facts.candidates
    .filter((candidate) => !isReadyToIntegrate(candidate.result))
    .map((candidate) => ({
      taskId: candidate.result.taskId,
      status: candidate.result.status,
      // The §10 module owns what each status means for the parent, so the wording is reused rather than
      // re-invented here: two vocabularies for one concept is how a partial result gets treated as done.
      reasons: integrationBlockers(candidate.result),
    }))
    .sort((a, b) => byTaskId(a.taskId, b.taskId));

  const integratable = facts.candidates.filter((candidate) => isReadyToIntegrate(candidate.result));
  const counts = overlapCounts(facts.candidates);
  const ordered = [...integratable].sort((a, b) => {
    const difference = (counts.get(a.result.taskId) ?? 0) - (counts.get(b.result.taskId) ?? 0);
    if (difference !== 0) return difference;
    return byTaskId(a.result.taskId, b.result.taskId);
  });

  const order: PlannedOrderEntry[] = [];
  const mergedFiles = new Set<string>();
  for (const [index, candidate] of ordered.entries()) {
    const { taskId } = candidate.result;
    const overlappingWithEarlier = [...new Set(candidate.result.changedFiles)]
      .filter((file) => mergedFiles.has(file))
      .sort(byTaskId);
    const overlapCount = counts.get(taskId) ?? 0;
    const reason =
      overlapCount === 0
        ? `No other candidate modifies any of its files, so it merges independently (§11.2's preferred case).`
        : `Shares ${String(overlapCount)} file${overlapCount === 1 ? "" : "s"} with another candidate; ordered by fewest overlaps first so the independent branches land before it.`;
    order.push({
      taskId,
      branch: candidate.branch,
      position: index + 1,
      overlappingWithEarlier,
      approved: approved?.has(taskId) ?? false,
      reason,
    });
    for (const file of candidate.result.changedFiles) mergedFiles.add(file);
  }

  const steps: IntegrationStep[] = [];

  // Holds come first: the foreground agent should learn immediately that some work is not being integrated,
  // rather than reading a merge plan and only then discovering the exclusion at the bottom.
  for (const entry of held) {
    steps.push({
      kind: "hold",
      taskId: entry.taskId,
      status: entry.status,
      why: entry.reasons.length > 0 ? entry.reasons : ["The result is not completed, so its work is not offered for integration."],
    });
  }

  let merges = 0;
  for (const entry of order) {
    const candidate = ordered.find((item) => item.result.taskId === entry.taskId);
    if (candidate === undefined) continue;

    // §11 workflow step 3: inspect the result and review the diff. Always present, so no plan can be read as
    // "trust the summary and merge". When another candidate rewrote the same files, the review is told so:
    // it is the one place where the overlap changes what a reviewer should look at.
    const shared = sharedFilesFor(report, entry.taskId);
    steps.push({
      kind: "review-diff",
      taskId: entry.taskId,
      branch: entry.branch,
      why:
        shared.length === 0
          ? `Read the diff of "${entry.branch}" against ${facts.headCommit} before deciding anything: the subagent's summary is its own account, not a review.`
          : `Read the diff of "${entry.branch}" against ${facts.headCommit}. Pay particular attention to ${shared.join(", ")}, which another candidate also modified; the subagent did not see that other change.`,
    });

    // §11 step 4: run the relevant tests. The commands are the ones the subagent reported, because those are
    // the ones its result claims passed; an empty list cannot occur for a completed result (§10 requires a
    // executed test suite and at least one pass) but is handled rather than trusted.
    steps.push({
      kind: "run-tests",
      taskId: entry.taskId,
      commands: candidate.result.tests.executed,
      why:
        candidate.result.tests.executed.length === 0
          ? "The result names no test command, so choose and run one before merging; there is no evidence behind this result."
          : `Re-run the suite the result reports (${String(candidate.result.tests.passed)} passed), on the branch as it is now.`,
    });

    const stale = report.staleness.find((verdict) => verdict.taskId === entry.taskId && verdict.kind === "stale");
    if (stale !== undefined && stale.kind === "stale") {
      steps.push({
        kind: "rebase-before-merge",
        taskId: entry.taskId,
        baseCommit: stale.baseCommit,
        headCommit: stale.headCommit,
        why: `${stale.detail} Rebase it onto the head and re-run the tests before merging, or the merge will be the first time anyone sees the two trees together.`,
      });
    }

    const generatedFiles = report.conflicts
      .filter(
        (conflict): conflict is Extract<IntegrationConflict, { kind: "shared-generated-files" }> =>
          conflict.kind === "shared-generated-files" && conflict.tasks.includes(entry.taskId),
      )
      .map((conflict) => conflict.file)
      .sort(byTaskId);
    if (generatedFiles.length > 0) {
      // Before the merge, and for a single task as much as for several: the decision ("regenerate here, or
      // keep theirs") belongs to whoever owns the file, and it has to be made before the second copy exists.
      steps.push({
        kind: "manual-attention",
        taskId: entry.taskId,
        files: generatedFiles,
        why: `These are shared generated files: ${generatedFiles.join(", ")}. Decide whether to regenerate or keep the committed version, because a textual merge of a lockfile can succeed and still be wrong.`,
      });
    }

    if (entry.approved) {
      steps.push({
        kind: "merge",
        taskId: entry.taskId,
        branch: entry.branch,
        why: `You approved "${entry.taskId}", and its diff has been reviewed and its tests re-run above. ${entry.reason}`,
      });
      merges += 1;

      if (entry.overlappingWithEarlier.length > 0) {
        // Only after the merge, because before it there is nothing to resolve.
        steps.push({
          kind: "resolve-conflicts",
          taskId: entry.taskId,
          files: entry.overlappingWithEarlier,
          why: `These files were already changed by a task merged earlier: ${entry.overlappingWithEarlier.join(", ")}. Resolve them deliberately; a resolution that merely compiles is not a resolution.`,
        });
      }
    }
  }

  if (merges > 0) {
    // §11 step 7. Only when something merged: "verify the combined result" is meaningless for a tree that did
    // not change, and a no-op step in a plan is a step people learn to skip.
    steps.push({
      kind: "verify-combined",
      why: `Run the full suite on the combined tree at ${facts.headCommit}. Each branch's tests passed in isolation; only this run tests them together.`,
    });
  }

  const awaitingApproval = order.filter((entry) => !entry.approved).map((entry) => entry.taskId);

  return {
    order,
    steps,
    held,
    awaitingApproval,
    report,
    summary: summarise(facts, report, order, held, awaitingApproval, merges),
  };
}

/** The one-paragraph summary. Kept separate so the honesty wording lives in one place. */
function summarise(
  facts: IntegrationFacts,
  report: ConflictReport,
  order: readonly PlannedOrderEntry[],
  held: IntegrationPlan["held"],
  awaitingApproval: readonly string[],
  merges: number,
): string {
  const pieces: string[] = [];

  if (order.length === 0) {
    pieces.push(
      facts.candidates.length === 0
        ? "No subagent results were supplied, so there is nothing to integrate."
        : "No subagent result is completed per §10, so there is nothing to integrate.",
    );
  } else {
    pieces.push(`Recommended merge order: ${order.map((entry) => entry.taskId).join(" → ")}.`);
  }

  if (held.length > 0) {
    pieces.push(
      `Not integrated: ${held.map((entry) => `${entry.taskId} (${entry.status})`).join(", ")}.`,
    );
  }

  if (awaitingApproval.length > 0) {
    // §11.2's last line, said out loud: completion is not integration.
    pieces.push(
      `Waiting for your decision: ${awaitingApproval.join(", ")}. Completing does not integrate anything, so no merge is planned for these until you approve them.`,
    );
  }

  if (merges === 0 && order.length > 0) {
    pieces.push("No merge step is planned, because no task has been approved for integration.");
  }

  pieces.push(describeConflictReport(report));
  return pieces.join(" ");
}
