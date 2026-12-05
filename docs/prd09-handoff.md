# PRD 09 — handoff (work stopped 2026-12-05, on the user's instruction)

Where PRD 09 stands, what is on `main`, what is on an unmerged branch, and what is still wrong. Written when
work was halted so the next person does not have to reconstruct it.

## On `main` (pushed, suite green)

`main` is at `783a37f`. Full suite at that commit: **4524 passed, 8 skipped, exit 0** (+201 tests over the
4323 baseline; none removed).

| Commit | What |
| --- | --- |
| `02a8c16`…`43f0f0d` | The base PRD 09 work: worktree allocation, the subagent host, `spawn_subagent`/`list_subagents`, the view model, `review_integration`, the end-to-end test. Each mutation-checked. |
| `09cb6b6` | `createLoopSubagentRunner` — a real `runAgentLoop` per subagent in its own worktree; `delegation` on `createAgentSession`. |
| `d5738c6` | §7/§15 concurrency limit and delegation switch as validated, persisted settings. |
| `0b68bce` | The subagents panel mounted as the **Agents** inspector tab, fed live from the host (`subscribe`, `worktrees`). |
| `f8ed78f` | `review_integration` made **reachable** — the session now builds the facts probe. Before this the tool existed and was never offered. |
| `39c39d2` | Two defects found by review: a throwing subscriber broke task bookkeeping; `branches()`/`worktrees()` handed out live maps. |
| `9cb45ee` | `InstruseOutcome` → `InstructOutcome` (typo in an exported type). |
| `6a22ef0`, `258f2aa`, `930038f`, `b91c53b`, `e3ebad4`, `783a37f` | Tests for the inspector tab and host subscribe; evidence documents recording what is *not* done. |

## Branches: what landed and what did not (updated 2026-12-05)

Three of the branches below were **verified in their own worktree and landed on main**, so this section is
history rather than a to-do list for them.

### Landed on main

| Now on main | From branch | What was checked before landing |
| --- | --- | --- |
| `6132795` §13.4: worktree fate recorded on every terminal path | `fix/subagent-crash-worktree-preserved` (`3123f9c`) | branch's 48 targeted tests green; removing the crash-path `record()` kills **3** tests |
| `a4ff389` §12: instruction delivery (`drainInstructions`, `openInstructions`) | `feat/prd09-instruction-delivery` (`4af37cd`) | rebased **by hand** onto main; both typechecks clean; a mutation that drains but returns `[]` kills 2 tests |
| `1728585` §14.2/§14.3 detail view + compression, §14.5 instruct | `feat/prd09-details-instruct` (`19a92ef`) | 3 mutations die in the merged tree (`tests` field, `lastProblem` reasons, re-added notice); full suite 4601 passed |
| `ae98d3d` §11/§16: a shared-tree result is not an integration candidate | new work, this session | measured defect; 2 tests die when the exclusion is removed, 1 when it is widened |

The §12/§14 rebase was **not mechanical**, and that is the part worth reading. Two branches edit the same
region of `subagent-host.ts` in the same function; the third conflicted with the `lastProblem` fix in
`subagent-view.ts`. Every conflict was resolved by keeping both sides and then **mutation-checked in the
merged tree**, because a bad resolution drops one side silently and the tests of the dropped side are usually
the ones that would have said so.

The rebase also **falsified a sentence** on the §14 branch: the app told the user "Accepted into the task's
channel. Nothing delivers it to a running loop yet (§12)." That was honest when written and a lie the moment
the delivery seam landed. It was removed, and the test that asserted the notice now asserts its **absence**,
so re-adding it fails.

### Still on a branch, not on main

| Branch | Head | What it does | Caveat |
| --- | --- | --- | --- |
| `evidence/prd09-guest-git` | `59af052` | **Real Unkernel guest proof of the git probe**, and it found three real defects. | See below — the parser defects are the one thing here that is wrong on `main` today. |
| `prd09-deps-sharing` | `12774d1` | §8.5 groundwork: `DependencySharing` on `WorktreePlan`, `discoverSharedDependencies`, path guards, `ProvisionPort`/`environmentProvisionPort`, `provisionDependencies`. | **PARTIAL AND UNVERIFIED — being finished on a branch now.** Committed before any typecheck or test run. `allocateWorktree` never calls `provisionDependencies`, so `planWorktree` still returns `DEPENDENCIES_NOT_ATTEMPTED`; there are **zero tests**. Treat as a sketch, not a change. |

## What a real browser found (2026-12-05, after the above)

A Chromium run against a real Debian guest — the first time PRD 09 was driven as a product rather than
through a session constructed in a test — found three defects. It also produced
`evidence/prd09-agents-panel` (`91ccf45`): a harness, two reports, and screenshots.

1. **FIXED, and it was the worst one:** `src/ui/use-agent-chat.ts` built the session with
   `subagents: current.subagents ?? null`. To the session, `null` is not "unset" — it is §15's
   delegation-off switch. So delegation was off for every app caller, `spawn_subagent` was never in the
   tool set, and **PRD 09's whole feature was unreachable from the product.** Nothing looked wrong: an
   absent tool is indistinguishable from one the model declined to use, and every unit test built its
   session directly instead of going through the hook. Fixed in `4ca24cb`, with a regression test in each
   direction and a mutation check; measured in Chromium as 28 tools including `spawn_subagent`.
2. **IN PROGRESS — the guest image has no `git`.** Nothing `git init`s `/workspace` either, so
   `worktree.ts`'s `rev-parse --show-toplevel` fails and every delegated task settles FAILED. The guest's
   *interactive* shell auto-installs git (19.1 MB, ~135 s); the agent's non-interactive exec path does not.
   This is why delegation cannot work in the shipped product yet, whatever the code does.
3. **FIXED in `acd118c`** — a failed task showed `FAILED` with no reason. `subagent-view.ts` read
   `task.result`, null exactly for a failed task, and never surfaced `RegistryTask.lastProblem` — so the one
   case where a user most needs the reason was the case that showed none. The classified result's reasons
   still win when a result exists; `lastProblem` is used otherwise; a failure with no recorded problem shows
   nothing rather than a fabricated reason.

## The three real defects found in a real guest (unfixed on `main`)

`evidence/prd09-guest-git` ran the module's exact git commands in a booted Unkernel guest with a real
repository and real odd filenames. `parseCommitList` was correct. Three others are not, and `collectGitFacts`
therefore reports `changedFiles` entries that do not exist:

1. **`\t` is decoded as `t`** — `unquoteGitPath` does `replace(/\\(.)/g, "$1")` character by character, so a
   tab in a filename becomes the letter `t`.
2. **Octal escapes are not decoded** — `\303\257` becomes the literal digits `303257`, so *every* non-ASCII
   path comes back as digits.
3. **The rename arrow is split after unquoting** — `lastIndexOf(" -> ")` on the unquoted string truncates any
   ordinary path containing ` -> `, and drops the directory from a rename destination containing it.

The shipped tests missed all three because their fixtures used the one rename shape and the one quoting shape
where all three bugs are invisible. This is a product bug, not a test bug. **Not fixed** — work was halted
before it could be.

## Decisions taken by the user (2026-12-05)

Two explicit choices, recorded because they change what "done" means for PRD 09:

1. **Fix the three git parser defects** — chosen over leaving them documented.
2. **"Degrade honestly instead"** for the missing-git blocker — chosen over treating it as an environment
   problem to merely report, and over investigating an install path. So: where git or a repository is
   genuinely absent, delegation must still run (in the shared tree) and say unmistakably that isolation was
   not honoured; a *real* git failure must still fail the task. This is a deliberate deviation from §8's "a
   subagent never works in the shared tree", and the consequence has to be stated in the outcome rather than
   implied: such a task has no branch, so `review_integration` cannot list it as a candidate, and concurrent
   subagents can then edit the same file. The finding is the only thing that makes that safe enough to ship.

## Still not done, plainly

- **Nothing in PRD 09 has been observed working end to end in a real browser against a real guest.** Two
  narrow pieces are proved for real — the git probe, and one agent turn reaching `spawn_subagent` — and both
  found bugs. The rest (three subagents in three worktrees, concurrency under real I/O, cancellation,
  integration review, and now a question being answered from the panel) is proved only in tests over fake git
  ports, `FakeEnvironment`, scripted providers and the real loop runner.

  **What blocks it is no longer code, and it changed on 2026-12-05:** the OpenRouter key is exhausted
  (`$0.01 of $0.01 used; does not reset`), so every model call returns 403 and no turn can run. The earlier
  claim that "the guest has no `git`, so a delegated task fails at worktree allocation" is also out of date:
  git installs at runtime in the guest in ~5 minutes (see `docs/evidence/guest-git.md`), §8.5 now provisions
  dependency directories so a worktree can run tests, and a worktree-allocation failure is a *task* failure
  (§13.3) rather than a silent fallback. Replacing the key is the only step left to see any of this run.
- ~~**A fresh worktree cannot run this repo's tests.**~~ **Fixed: §8.5 is implemented and wired.** `git
  worktree add` copies tracked files only, so a worktree arrived with no `node_modules`, which made every
  subagent's test command fail. `allocateWorktree` now provisions the directory through a `ProvisionPort`,
  `subagent-host.ts` passes `dependencies: { port: worktrees.provision ?? null }`, and `session.ts` **defaults
  it** to `environmentProvisionPort(...)` so "delegation on" cannot quietly mean "no worktree can run a test".
  Sharing is a symlink the *guest* creates, and concurrency safety comes from the link being created atomically
  (a second create fails) with an existence probe first, so a dangling link counts as present — there is **no
  lock**, and that limit is stated rather than papered over. Covered by
  `tests/worktree-dependency-sharing.test.ts`, `tests/dependency-sharing-reachable.test.ts` and
  `tests/dependency-sharing-session-default.test.ts` (38 tests). One residual risk remains: a subagent can
  still run `bun install` through `execute_command` and write into the shared `node_modules`; no install *tool*
  is offered, which is a prompt-level mitigation only.
- **§14.5 "inspect diffs" now works, with one limit worth stating.** Opening a task's details fetches
  `git diff -M --find-renames <base> <branch>` from the guest and renders files, hunks and line numbers, with
  binary-ness, truncation and read failures each said explicitly. It is fetched on demand rather than with the
  tree, so a newly opened row shows nothing for a moment — the pane renders *nothing* in that window rather than
  "no changes". The limit: a task that ran **without a branch** (§8 cannot be honoured without a repository)
  cannot be diffed this way, and says so instead of running git against the wrong thing.
- **Five `cancellation.ts` exports have no caller in `src/`** (measured with a positive control):
  `recordWorkerFailure`, `reviewEvents`, `sendInstruction`, `requiresForegroundDecision`, `summariseEvent`.
  The reason each is uncalled is recorded in the implementation plan. Fleet reconciliation stays out of the
  call path because this host runs one task per invocation; the reconciliation it *can* do was missing and is
  covered by the §13.4 note below.
- **§21's "greater than 90% coverage for new business logic" is met on every metric** — measured with
  `@vitest/coverage-v8` over the **whole** suite with `--coverage.include` scoped to the PRD 09 modules:
  **97.64% statements / 97.64% lines, 91.10% branches, 98.02% functions**. Weakest modules:
  `ui/subagent-diff.ts` 93.56%, `tools/ask-foreground.ts` 91.80% — both above the 90% bar.
  **Correction:** an earlier version of this document reported 91.27% / 85.73% / 94.52% and said the
  branch target was *not* met. That table was measured by running a hand-picked list of 13 test files
  instead of the whole suite; `src/agent/worktree.ts` alone went from a reported 74.86% to 98.12%
  because ten test files reach it (`subagent-host`, `subagent-runner`, `agent-session`,
  `prd09-end-to-end`, …) and the subset ran three. A coverage figure is only meaningful with the test
  selection attached; the honest selection is the full suite filtered by file.
- **`decideRetry` is wired**, so §13.4's retry clause holds by policy rather than by inaction: the host's
  crash path computes the decision (`attemptsMade: 1`, idempotency unclaimed) and the preserved-worktree
  reason quotes it, where the sentence used to assert "must not be retried" with nothing backing it.

  Measured, not assumed: for an ordinary crash the planner refuses a retry (code "non-idempotent") and
  reconciles the task to failed, and the host's own crash path settles it as failed and retries nothing. So
  the two **agree** on the case that matters and these exports are redundant rather than wrong. Wiring them
  would be a refactor between two type vocabularies with no behaviour change; it is not done, and it is
  recorded rather than left to look finished because the tests pass.
- **Subagent-initiated clarification requests** (§12) are **implemented** (`ask_foreground` →
  `InstructionInbox.ask` → the foreground's `list_subagents` → `send_subagent_instruction`). The separate
  vocabulary in `cancellation.ts` (`clarification-request`, `instruction-request`) is still emitted by
  nothing: the run path uses the host's own `question` event and `pendingQuestions()` instead, so that union
  remains a second, unused description of the same idea.
- **§6 worker hosting is deliberately an injected runner, not a Web Worker.** Recorded as a deviation with
  reasoning in `docs/prd09-implementation-plan.md`.
- **The original goal's premise was false.** `.claude/worktrees/` had nothing to revive: `prd-09` was 107
  commits behind `main` with zero unique commits, and the seven `agent-*` worktrees held PRD 07 work. PRD 09
  was built forward from `main`. This is stated in the plan document too.

## The measured oracle for the three parser defects

Reproduced on 2026-12-05 by asking real git (not a mock) for the pathological names, so the fix has something
exact to be tested against. `git -c core.quotePath=true status --porcelain` prints:

```
A  dir/sub/weird->name.ts          <- unquoted, contains a literal " -> "
A  "src_with_na\303\257ve.ts"    <- octal UTF-8, quoted
A  "tab\tname.txt"                <- backslash-escape, quoted
```

Against today's `unquoteGitPath` in `src/agent/subagent-runner.ts`, each line is wrong in a different way:

1. `\t` is decoded by the generic `replace(/\\(.)/g, "$1")` into the single letter `t`, so the tab becomes
   `t` and the path names a file that does not exist.
2. `\303\257` is not decoded at all — it becomes `303257` — giving `src_with_na303257ve.ts`, again a path
   that does not exist. Octal escapes must be decoded as bytes and then UTF-8-decoded as a *sequence*; per
   escape byte-to-char conversion would produce two Latin-1 characters instead of `ï`.
3. The rename arrow is found with `lastIndexOf(" -> ")` on the *unquoted* line, so an ordinary path that
   merely contains ` -> ` is truncated, and a rename whose new path contains it loses the wrong prefix. Git
   only wraps the whole rename field in one pair of quotes when either side needs quoting, so splitting must
   happen before unquoting, on the raw field.

The fix is only proved when the test input above is the literal string a scratch repo produced.

## Merge order, if the branches are picked up

`fix/subagent-crash-worktree-preserved` and `feat/prd09-instruction-delivery` both edit `subagent-host.ts` in
the same function; `feat/prd09-details-instruct` edits it too and depends on the activity record. Suggested
order: crash-preserve → instruction-delivery → details-instruct, running the full suite between each and
re-checking that the other two's mutations still die.

The three git parser defects should be fixed first, independently: they are on `main` now, they are wrong,
and they are cheap to fix with a real-guest test to prove it.
