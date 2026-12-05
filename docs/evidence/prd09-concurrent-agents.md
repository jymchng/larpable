# PRD 09 — implementation evidence

What was built, what was verified, and what remains unproven. Written 2026-02-13. Commits are on `main`;
`git log --oneline 4e56006..` is the authoritative list.

The acceptance criterion being aimed at, quoted from the PRD:

> one foreground agent must be able to delegate multiple independent coding tasks, execute them
> concurrently in isolated Git worktrees within one shared Unkernel workspace, and reliably integrate
> their results.

## The starting position, measured

Before this work, `src/agent/` held six PRD 09 modules totalling **2759 lines with 189 passing tests**
(`orchestration`, `task-registry`, `worker-protocol`, `cancellation`, `subagent-result`, `integration`).
Importers in `src/` outside that set: **none** — `orchestration.ts` was imported only by its own test,
`task-registry.ts` only by its own, `integration.ts` only by its own. Nothing constructed an orchestrator,
created a task, or ran `git worktree add`.

That is the failure this document exists to correct: *a module plus its tests is not a capability; a call
path is.* Accepting the green suite as evidence of PRD 09 would have been the mistake.

Checked specifically because the goal asked for a revival: `.claude/worktrees/prd-09` is **107 commits
behind `origin/main` with 0 unique commits** (its only artifacts, untracked `src/agents/{types,settings}.ts`,
are superseded by `src/agent/orchestration.ts`), and the seven `agent-*` worktrees contain PRD 07 gateway
and sidebar work — **no agent code**. There was nothing to revive.

## What was built

| Module | PRD | What it is |
| --- | --- | --- |
| `src/agent/worktree.ts` | §8 | Worktree allocation, path validation, cleanup that cannot delete unmerged work |
| `src/agent/subagent-host.ts` | §4, §6, §7, §9, §10, §13 | The production call path: starts work, enforces the limit and the gate, classifies results |
| `src/agent/tools/subagents.ts` | §4 | `spawn_subagent`, `list_subagents`, gated on a port |
| `src/agent/tools/integration.ts` | §11 | `review_integration` — a review, with no merge path at all |
| `src/ui/subagent-view.ts` | §14 | The pane's pure view model |
| `src/ui/subagents-panel.tsx` | §14 | The pane |
| `docs/prd09-implementation-plan.md` | §22 | The plan the PRD requires before architecture changes |

## Verification: what each claim rests on

### Tests, and how they were checked

Every phase was **mutation-checked**: revert the guard, observe the named test fail, restore, observe it
pass. A guard whose removal no test notices is not guarded, and this repository's evidence document records
that mistake repeatedly, so the mutation is the unit of proof here, not the green suite.

Counts (`vitest run`, per file):

| Suite | Tests | Mutations run | Caught |
| --- | --- | --- | --- |
| `worktree.test.ts` | 26 | 9 | 9 |
| `subagent-host.test.ts` | 24 | 12 | 11 (+1 defended elsewhere, below) |
| `subagent-tools.test.ts` | 16 | — | — |
| `integration-review.test.ts` | 9 | 5 | 5 |
| `subagent-view.test.ts` | 19 | 8 | 8 |
| `subagents-panel.test.tsx` | 17 | 8 | 8 |
| `prd09-end-to-end.test.ts` | 5 | — | (integration of the above) |

**306 tests pass** across the 13 PRD 09 and runtime suites; `tsc -p tsconfig.json --noEmit` exits 0.

**And the whole repository is green with all eight phases landed**, which is the check that PRD 09 did not
subtly break anything else: on the landing branch at `43f0f0d`,

```
Test Files  261 passed | 7 skipped (268)
     Tests  4439 passed | 8 skipped (4447)   exit 0   4m37s
```

For comparison, the same suite on `main` before this work was 4323 passed / 8 skipped — so PRD 09 adds 116
tests and removes none.

### The one mutation that survives, and why it is not a hole

Deleting the host's own `controller.signal.aborted` check still reports a cancelled task as `cancelled`,
because `task-registry.ts` independently refuses to move a terminal task to `completed` (§5.1). Two layers;
the test pins the observable requirement and would fail if *either* regressed. Recorded rather than quietly
counted as caught.

### Mistakes in my own tests, found by the sweep

Three tests were green for the wrong reason. Each is now fixed, and each is worth recording because the
same shape will recur:

1. **A negative assertion that could not fail.** `expect(runner.runs).toEqual([])` passed even with the
   host's early `return` deleted, because the check ran before the run body resumed — "no runs yet" and
   "never runs" were indistinguishable. Replaced with the per-run invariant *if it ran, it had a worktree*.
2. **A probe that threw inside the code path it measured.** Reading `event.worktree.path` threw when the
   worktree was absent; the host's own catch swallowed it; the probe recorded nothing and the assertion
   passed on exactly the state it was meant to reject. Probes must record, never mutate or throw.
3. **A mutation that silently failed to apply.** Several `python3` replacements used a pattern that did not
   exist, so the suite ran unmutated and printed "no tests" or a green result. Every mutation now asserts
   its pattern was found before running.

### The end-to-end test earned its keep

`tests/prd09-end-to-end.test.ts` drives a real `createSubagentHost` and the real `spawn_subagent` tool,
faking only the model and the guest. It found two real bugs that every unit test had missed:

1. **Branch names embedded the whole instruction text** — `agent/auth-add-authentication-implement-a-login-form-with-tests`.
   §8.2 wants a readable `agent/<id>-<slug>`. Fixed with an optional `slug` on `TaskSpec`, which
   `spawn_subagent` takes from the task title.
2. **Failed tasks vanished from the integration review.** `review_integration` filtered the tree to tasks
   *with* a result, so a task that failed before producing one disappeared from the one place it should be
   reported — §16's silently lost work. Such tasks are now listed as "ended without a result".

That is the argument for an end-to-end test in one sentence: two defects, both invisible to 134 green unit
tests, both in the join.

## What is proven, and what is not

**Proven** (by the tests above): the orchestration. Delegation through the tool, the workspace-wide limit,
the dependency gate and its blocking, concurrent execution, one distinct worktree per task with a
deterministic branch, cancellation propagating to children without stopping siblings, failure isolation,
evidence-based classification (a run with no commits and no changed files is `failed` however its summary
reads), worktree preservation over deletion, and an integration review that reports branches, conflicts and
held results without merging anything.

**Not proven, stated plainly:**

- **No browser, no Unkernel guest, no real model.** The git port answers like a repository; no file is
  actually written. This proves the orchestration is correct and joined together. It does **not** prove a
  guest can host it — that is a separate measurement, taken in a real Chromium against a real Debian guest,
  in **`docs/evidence/prd09-agents-panel.md`** (shipped code) and
  **`docs/evidence/prd09-agents-panel-counterfactual.md`** (the same run one edit away). Neither report is
  this document's claim, and neither overturns it: they found that the app never offers `spawn_subagent`
  at all, which is why nothing below could be exercised in a browser.
- **Concurrency is not measured under real I/O.** The tests overlap runs with a 5 ms delay. A real
  subagent's overlap depends on the provider and the guest, which nothing here exercises.
- **§6 worker hosting is deferred.** Work runs in an injected `SubagentRunner`, not a Web Worker; the
  reasoning is in `docs/prd09-implementation-plan.md` and in the host's header. A real Worker host would
  implement the same interface, so it is a drop-in — but it is not done.
- **`spawn_subagent` blocks.** The conversation is not blocked and the subagents run concurrently with each
  other, but control is not handed back to the model mid-task. `list_subagents` exists so a bounded wait is
  honest rather than silently lossy.
- **The pane is wired, but this document was written before it was.** `SubagentsPanel` is mounted as the
  inspector's **Agents** tab (`App.tsx`, commit `0b68bce`), and the browser run observed it render on a
  live page — see §2 of `docs/evidence/prd09-agents-panel.md`. The earlier form of this bullet ("nothing
  renders the panel yet") was stale when it was written; it is corrected here rather than left to mislead.

## The honest summary

Eight of PRD 09's phases are implemented, tested, mutation-checked and on `main`. The remaining work is the
last mile of the acceptance criterion — running it in a real browser against a real guest — plus the three
deviations listed above. The orchestration is no longer a library with green tests and no caller: there is
a tool the model can call, a host that starts work, worktrees for isolation, and a review that refuses to
merge.

That last mile has since been walked, and it does not pass. The browser run
(`docs/evidence/prd09-agents-panel.md`) shows the **shipped** app sending **25 tools with no
`spawn_subagent` among them**, so no delegation can happen in the product at all; the counterfactual report
shows that, even with the tool offered, the guest has no `git`, `/workspace` is not a repository, and the
resulting failure is shown to the user with no reason attached. The three defects and their one-line-or-
small fixes are written down in §8 of `docs/evidence/prd09-agents-panel.md` (defect 1) and
`docs/evidence/prd09-agents-panel-counterfactual.md` (defects 2 and 3). Naming them is the point: an
obstacle nobody named is an obstacle somebody will rediscover.
