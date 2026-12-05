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

## On unmerged branches (pushed, NOT on main)

These are real work, reviewed enough to report, and each states its own limits.

| Branch | Head | What it does | Caveat |
| --- | --- | --- | --- |
| `feat/prd09-instruction-delivery` | `4af37cd` | §12: a real inbound channel — `runAgentLoop` gains `drainInstructions`, `SubagentRunner.run` gains `openInstructions()`, and `instruct` returns `ok: true` **only** when the text reached a live inbox a running loop drains. 20 mutations, all killed. | Full suite on the branch: 5 failures, of which 4 also fail at clean `main` under the same load and the 5th is the same localStorage race (`explorer-editor`), unrelated to the change. **Not verified green in a clean sequential run.** Subagent-initiated clarification requests are still not implemented. |
| `feat/prd09-details-instruct` | `19a92ef` | §14.2/§14.3/§14.5: `host.activity()` (the registry used to *drop* progress after setting status), per-task detail view with description/progress/tool calls/tests/result, activity compression, and an instruct control. No merge button; a test asserts none appears. Full suite on the branch: 4573 passed, exit 0. | §14.5 "inspect diffs" is still missing — no hunk renderer exists. This branch's instruct control surfaces the §12 gap honestly ("Accepted into the task's channel. Nothing delivers it yet (§12).") and becomes fully useful only when merged **together with** `feat/prd09-instruction-delivery`. |
| `fix/subagent-crash-worktree-preserved` | `3123f9c` | §13.4: a crashed run's worktree is now recorded through `planCleanup`. Previously the throw path `return`ed before the preserve block, so nothing was recorded. 8 mutations, all killed. | Touches `subagent-host.ts`, so it will conflict textually with the other two branches. Merge order matters. |
| `evidence/prd09-guest-git` | `59af052` | **Real Unkernel guest proof of the git probe**, and it found three real defects. | See below — this is the most important unmerged branch. |
| `prd09-deps-sharing` | `12774d1` | §8.5 groundwork for the dependency problem below: `DependencySharing` on `WorktreePlan`, `discoverSharedDependencies` over `git status --ignored=matching --porcelain -z`, path guards, `ProvisionPort`/`environmentProvisionPort`, `provisionDependencies`. | **PARTIAL AND UNVERIFIED.** Committed before any typecheck or test run, at the point work was halted. `allocateWorktree` accepts the input but never calls `provisionDependencies`, so `planWorktree` still returns `DEPENDENCIES_NOT_ATTEMPTED`; the runner is not wired to it; there are **zero tests** and no mutation table. Expect it not to compile as a feature. Treat as a sketch, not a change. |
| `test/subagent-host-subscribe`, `test/inspector-agents-tab` | `9ede30b`, `deb0e9b` | Test-only branches; the host-subscribe tests are already cherry-picked onto main as part of `39c39d2`. | The inspector-tab tests were cherry-picked too. |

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

- **Nothing in PRD 09 has been observed working end to end in a real browser against a real guest, and it
  cannot be yet:** the guest has no `git` (item 2 above), so a delegated task fails at worktree allocation.
  Two narrow pieces are now proved for real — the git probe, and one agent turn reaching `spawn_subagent` —
  and both found bugs. The rest (three subagents in three worktrees, concurrency under real I/O,
  cancellation, integration review) is proved only in tests over fake git ports, `FakeEnvironment` and
  scripted runners.
- **A fresh worktree cannot run this repo's tests.** (Work on this was in progress: `prd09-deps-sharing`
  above is its unfinished beginning.) `git worktree add` copies tracked files only, so
  `node_modules` is absent; every subagent's test commands fail, so no delegated task can produce test
  evidence, and §8.6's "report tests executed" is structurally unsatisfiable. §8.5 (shared dependency
  directories, and the locking that stops concurrent installs corrupting them) is not implemented.
- **Six `cancellation.ts` exports have no caller in `src/`** (measured with a positive control):
  `recordWorkerFailure`, `decideRetry`, `reviewEvents`, `sendInstruction`, `requiresForegroundDecision`,
  `summariseEvent`. §13.4's worker-failure reconciliation is therefore not in the call path. Nothing retries
  automatically, which satisfies §13.4's retry clause by inaction rather than by policy.
- **Subagent-initiated clarification requests** (§12) are unimplemented; the vocabulary exists in
  `cancellation.ts` and nothing emits it.
- **§14.5 "inspect diffs"** is unimplemented.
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
