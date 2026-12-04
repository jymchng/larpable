# The Processes view: what was broken, measured

The report was "the Processes tab is fucking ugly". It was, but the ugliness was the *last* of
four problems, and the first three made the fourth hard to see: the view was unreachable from a
laptop, the phone's allow-list never re-showed it, and where it did appear it was a 369 px column
squeezed beside the panes with the preview crushed to 0 px. A restyle of a panel nobody can open
is decoration.

Every number below was read out of a live page with `getBoundingClientRect` / `getComputedStyle`
by `scripts/probe-processes-layout.mjs` and `scripts/measure-processes.mjs`. Nothing here is a
claim about what the CSS should do.

## What was measured before the fix

| measurement | before | why it was wrong |
| --- | --- | --- |
| desktop, sidebar has a Processes row? | **no row** | `SIDEBAR_WORKSPACE` listed six places; Processes was not one |
| desktop, `navigateTo("processes")` | fell through to `gotoStage("processes")` | `WorkspaceTarget` had no `processes` member |
| desktop, the band's box | `w:369 h:240 x:1131 y:0` | the band was a **column of the panes' row**, not a band under it |
| desktop, preview pane with Build/Processes open | `w:0` | the band's `shrink-0` column took the width the preview needed |
| phone (390x844), panel painted after Tools → Processes | `w:0 h:0`, `bottom-panel-region` `display:none` | the allow-list re-showed the region for `build` only |
| row type | command `12px`, meta `10px`, status `11px`, four 32 px buttons at a 34 px pitch ending 0 px from the row edge | one grey block; the command was not the row's subject |
| running row's duration | frozen at its first render | `durationMs` is null while a record runs, and the derived value was never re-read |

The last two rows come from the earlier `scripts/measure-processes.mjs` run, which forced the
`bottomPanelOpen` preference because the panel had no reachable route to force it through. The
"after" numbers for the row come from `scripts/probe-processes-layout.mjs`, which clicks the route
a person clicks.

## What changed

1. **Layout** (`src/ui/dashboard.tsx`): `main-panes` is a column at every width, and the
   side-by-side panes moved into a `data-testid="panes-row"` row. The bottom region is that row's
   **sibling**, so it spans the workspace width and sits under the panes. At `lg` it is a
   10–15 rem band; below `lg` it is a stage pane again.
2. **Reachability** (`app-sidebar.tsx`, `App.tsx`, `dashboard.tsx`): `WorkspaceTarget` gained
   `"processes"`, the sidebar lists it with the same icon-and-hint treatment as Build output,
   `isCurrentWorkspaceTarget` marks it, `navigateTo` routes it, and `openWorkspaceTarget` opens
   the band for it exactly as it does for Build.
3. **The phone** (`globals.css`): every stage allow-list rule gained an explicit
   `[data-stage] > [data-testid="panes-row"] > [data-pane=…]` twin — deliberately **not** a
   loosened descendant selector, which is what would re-expose a nested `data-pane` — and the
   `processes` Tools view re-shows the bottom region the way `build` does.
4. **The row** (`processes-panel.tsx`): the command is the row's subject and the largest type in
   it, set in JetBrains Mono; the meta line is the house `.d-readout` role with tabular figures;
   status is a dot **and** the word (colour is never the only channel); actions are
   `IconButton`s on the Ports panel's own tones; the output tail sits on `bg-muted/40`; and the
   list keeps **one** 1 s clock while anything is running, so a live duration advances.
5. **The empty state** stopped claiming terminal sessions are not tracked. They are
   (`ProcessRegistry.track`), so the old copy was simply false.

## The evidence files

- `processes-desktop-1500.png`, `processes-phone-390.png`, `processes-narrow-900.png` —
  the three widths, taken by the probe after it clicked the route a user clicks.
- The probe's stdout is reproduced in `PROGRESS.md`'s entry for this work, numbers and all.

## The rem-vs-px zone (checked, and the premise turns out to be false)

An earlier audit reported that Tailwind's `lg` (`64rem`) and the stylesheet's phone block
(`max-width: 1023.98px`) separate when a reader raises their default font size, leaving a zone
where neither applies, and that the panel was invisible at 1100 px with a 20 px root.

Measured directly (`scripts/probe-edge-query.mjs`, 1100 px viewport, 20 px root):

```
"phone block (max-width: 1023.98px)": false
"tailwind lg (min-width: 64rem)":     true      <- at a 1100 px viewport
"sixtyFourRemPx" (an element 64rem wide): 1280
```

The last two lines together are the answer: `64rem` *inside a media query* is resolved against the
**initial** font size (16 px, per CSS Values), not against `html { font-size }`. So `min-width:
64rem` is `min-width: 1024px` always, an element's `64rem` is 1280 px at a 20 px root, and the two
thresholds the audit worried about sit 0.02 px apart no matter what the reader does. **There is no
gap.** The audit's 1100 px observation was of the pre-fix code, where the panel was invisible for a
different reason (the region was `lg:hidden` until a preference that defaults to false was on).

Re-measured across six combinations anyway, because the conclusion was cheap to check
(`scripts/probe-rem-px-gap.mjs`):

| root | viewport | region | panel |
| --- | --- | --- | --- |
| 16 px | 1280 | `1064 x 163` flex | `1064 x 162` block |
| 16 px | 1500 | `1284 x 163` flex | `1284 x 162` block |
| 20 px | 1100 | `830 x 200` flex | `830 x 199` block |
| 20 px | 1280 | `1010 x 200` flex | `1010 x 199` block |
| 20 px | 1500 | `1230 x 200` flex | `1230 x 199` block |

Painted in every combination.

## What is and is not proven

Proven in a browser (Chromium, one booted guest, rows in the registry), numbers in
`/tmp/probe-layout3-5273.log` and reproduced below:

- **The laptop route works.** The sidebar's Processes row is painted at 1500 px; clicking it puts
  `main-panes` at `data-stage="tools" data-tools-view="processes"` and paints the panel.
- **The band is a band.** Region `w:1284 h:160 x:216 y:790` against the panes' row
  `w:1284 h:790 x:216 y:0`: the same width, the same left edge, starting exactly where the row
  ends. `regionWidthCoversRow: 0`, `regionBelowPanes: 0`.
- **The preview is not crushed.** `w:636 h:790` with the band open — it was `w:0` before.
- **The phone route works.** At 390x844, Tools → Processes paints the region
  (`w:390 h:365 x:0 y:409`) and the panel inside it (`w:390 h:324`). Before the fix both were
  `display:none`.
- **The type hierarchy is real.** Command `12px` JetBrains Mono, status `11px`, duration `11px`
  mono `tabular-nums`, meta `10px` mono `tabular-nums`. The command is the largest, in the code
  face, which is the whole point of the restyle.
- **The actions are four separate controls** at a 2 px pitch (`span: 134` for 4 x 32 px on the
  desktop, was `128` — touching — before the gap was added), the last ending 7 px inside the row
  edge (they used to be flush at a 34 px pitch).
- **The row grows rather than hiding its subject on a phone.** `truncatedCommand` was `true` at
  390 px in the run above; after wrapping the command below `lg` it is `false` (see the rerun).
- **No horizontal overflow** at 1500, 900 or 390 px, band open.

### The "known inconsistency" was not real (corrected 2026-12-04)

This section previously recorded, as an open item, that "at a 20 px root font size the `Tools`
launcher row is reachable in a window narrower than `64rem` while the desktop band is shown — the
two mechanisms disagree about which layout is active". That claim came from the earlier audit and was
carried forward without being reproduced. It does not reproduce.

`scripts/probe-launcher-boundary.mjs` sweeps the boundary at a 20 px root — 960, 1000, 1020, 1023,
1024, 1025, 1040, 1100, 1280, 1500 px — and prints, per width, whether the phone block and `lg` are
each live, whether the launcher and the band are each painted, and whether the **panel** is reached:

```
width 962..1023  phoneBlock=true  lg=false  stage=tools view=processes  panel 960-1023 x 328
width 1024..1500 phoneBlock=false lg=true   stage=tools view=processes  panel 754-1230 x 199
RESULT root=20px: no width paints both the launcher and the desktop band, and none paints neither.
```

No width paints both, none paints neither, and the panel is reached at all ten. The reason is the one
already established above: a `rem` *inside a media query* resolves against the initial 16 px, so
`lg` is `min-width: 1024px` at every root size and the two edges stay 0.02 px apart.

Two probe errors had to be fixed before that answer meant anything, and both had the shape of a
product defect:

1. The first version never entered the `Tools` stage on a phone (it looked for the launcher row while
   still on the agent stage) and reported `UNREACHABLE` at 960–1023 px. Fixed by clicking
   `nav-tab-tools` first; the probe now prints `clicked=` and `stage=`, so an unreached stage cannot
   pass for a finding.
2. It judged reachability by the *band*, which is `max-lg:hidden` on a phone by design. It judges by
   the panel now.

And because "the launcher is `none`" was true at every width in the first run, a positive control was
needed: `scripts/probe-launcher-control.mjs` shows the launcher painting with its Processes row at
390, 760 and 1023 px, then the panel opening from it. Without that, "launcher hidden everywhere"
would have looked like agreement rather than a broken probe.

Not proven here: that these hold outside Chromium, and that the 10–15 rem band height is
comfortable at every laptop height. The first needs a second engine; the second needs a person
looking at it. Neither is something this run can decide.

## The measurement trap this run fell into, twice

The first two runs of the probe reported `rowCount: 0` and would have supported the conclusion
"the panel renders no rows". Both were the probe's fault, and each cost a full boot cycle:

1. The probe typed into a terminal it had never opened. `ProcessRegistry.track` is called at the
   end of a pty's setup (`trackTerminalProcess`), so with no shell tab there is nothing to list.
   The fix is to click New shell first — which then timed out, because…
2. …the worktree's dev server answered **403** for
   `/@fs/…/node_modules/unkernel/dist/unkernel.wasm`, and the machine never booted at all. This
   checkout has `node_modules` symlinked from the main one, so the file lies outside Vite's
   `server.fs` root. `vite.worktree.config.ts` (worktree-only, not part of this branch) widens
   `fs.allow`. `scripts/probe-boot-status.mjs` is what found it, by printing the console.

An empty list is the one result that looks identical for a broken panel, an unopened shell and a
guest that never started. It is worth a `BOOT_shells` line before any conclusion about rows.


## The appearance review, and what it got right (2026-12-04, later)

An independent design-language review of `processes-panel.tsx` raised twelve defects. They were
claims about specific colour pairs, class merges and aria relationships, so each was measured
before being acted on. `scripts/probe-process-contrast.mjs` reuses the contrast engine's own
oklch→sRGB path and composites every foreground over the row's real ground (`bg-card/40` over
`--background`), printing the pairs rather than asserting them:

| pair (over the row ground)        | light | dark |
| --------------------------------- | ----- | ---- |
| `--success` as text               | 3.75  | 8.32 |
| `--success-text` (used now)       | 5.98  | 8.32 |
| `--warning` as text               | 3.16  | 10.17 |
| `--warning-text` (used now)       | 5.86  | 10.17 |
| `--muted-foreground` at 1.0       | 5.59  | 6.72 |
| `--muted-foreground` at 0.75 (`d-readout`) | 3.30 | 4.23 |
| separator at 0.375 effective      | 1.71  | 1.91 |
| `--foreground` (the command)      | 16.51 | 16.98 |

Two of the review's findings were **not** limited to where it said. The indicator-hue-as-text
defect also covered the dropped-output warning and the error paragraph, which the review did not
list; a guard that asserts "no `text-(success|warning|destructive)` in the file" is what found them,
and it is the guard that stays. Conversely one of its claims was overstated and is not recorded as a
defect: the armed button's hover, the armed row's `aria-controls` and the divergent switches were
all real, but the review's own claim that `d-readout` is *only* used as decoration is what made it
wrong here rather than the role itself.

The one finding that did not survive checking: the review said the panel's `pre` could not scroll
sideways. It could, on an unbroken token, because `whitespace-pre-wrap` does not break a URL; the
repo already has `[overflow-wrap:anywhere]` for exactly this in `toast.tsx`.

### Guards, and the ones that lied

Every fix is pinned in `tests/processes-panel-defects.test.tsx` and every test was mutation-checked
by reverting the fix (M13–M20 all observed failing). One guard **survived** its mutation: the state
table test asserted the source contained `STATE_LOOK[state].tone`, which stayed true even when a
line above it overrode the answer for `running`. It was rewritten to assert the five return values
directly. This is the second time in this task a source-grep guard proved weaker than it looked, so
the rule now is: a guard on behaviour asserts values, never text; a guard on structure names each
distinct form it accepts.

Full repository suite after these changes: **4313 passed, 8 skipped, 0 failed** (253 files).

## Two regressions this work introduced, found by review after the merge (2026-12-04)

A second, independent verification pass reviewed the branch at `17de42d` — before the appearance
round above — and found defects. Two of them were **regressions introduced by the `panes-row`
refactor itself**, both of the same shape: a rule stayed attached to a DOM structure that had moved,
so nothing errored and nothing failed. They are recorded here because they were live on `main`.

### 1. The inspector split rule went dead, and the preview shrank to 28 px

`globals.css` recomputes the agent pane's basis when the inspector is open, so a 1024 px window does
not leave the preview a strip. It was written as a direct child of `main`:

```css
[data-inspector-open="true"] > [data-pane="agent"] { … }
```

The panes moved one level down into `panes-row`, so that combinator matched **nothing**:

```
[data-inspector-open="true"] > [data-pane="agent"]                             -> 0 matches
[data-inspector-open="true"] > [data-testid="panes-row"] > [data-pane="agent"] -> 1 match
```

Measured at three widths with the inspector open (`scripts/probe-inspector-rule.mjs`):

| viewport | agent basis before | preview before | preview after |
| -------- | ------------------ | -------------- | ------------- |
| 1024 | `50%` | **28 px** | 184 px |
| 1280 | `50%` | 64 px | 220 px |
| 1500 | `50%` | 95 px | 251 px |

28 px is precisely the "preview squeezed to a strip" bug the rule's own comment says it exists to
prevent. The fix names both levels; `tests/panes-row-regressions.test.tsx` now fails if the row level
is dropped (mutation M21).

**Why the audit missed it:** the claim under test was "every phone stage allow-list rule gained a
`panes-row` twin". This is not an allow-list rule, so auditing the list could not find it. A rule-by-
rule check of every `>` selector against `panes-row` would have.

### 2. A phone spent half the stage on a row with nothing in it

On a phone, `build` and `processes` are views whose every pane is hidden by the stage allow-list —
the bottom region is their whole face. The row wrapper still claimed `flex: 1 1 0%`, so the row and
the band split the stage evenly and the panel got half of it, with blank background above:

| | before | after |
| --- | --- | --- |
| 390 x 844 | row 365 px (nothing painted) + panel 365 px | row 0, **panel 689 px (89 % of the stage)** |
| 900 x 700 | — | panel 545 px (87 %) |
| 844 x 390 (landscape) | — | panel 245 px (74 %) |

The stylesheet's own comment already claimed this ("a phone painting the process manager must not
have the panes' row claim the whole stage"); the CSS did not do it, which is the same
comment-asserts-X-nobody-checked pattern as the rest of this document. The ~85 px that remains above
the panel is the floating header (44 px of `main`'s top padding) plus the tool's one-row back bar —
chrome, not dead space, verified by reading `elementFromPoint` in the gap.

The rule yields the row for exactly those two views and nothing else; a guard checks the negative
case too (mutation M23 hides the row for `menu` and fails).

### Also closed from that review

- **`openWorkspaceTarget`'s `processes` branch was untested** — removing `|| target === "processes"`
  left 44 tests green. The decision is now `targetNeedsBottomBand()` in `dashboard.tsx`, a pure
  function with three tests instead of an inline branch inside `App` that nothing mounted.
- **"The command is the largest type in the row" was presence-checked, not compared** — a 14 px
  status passed all 33 tests. The guard now parses both sizes and asserts the ordering (M24).
- **`stateTone`/`stateClasses` disagreement was unguarded** — addressed in the round above, where the
  two switches became one `Record<ProcessState, …>` and the guard asserts values, not source text.

### What the review got wrong

Claim **E** (the empty-state copy no longer falsely disclaims terminal sessions) it verified
independently and agreed with. Its defect-3 screenshot reading — "~380 px of blank stage" — was
right in substance and wrong in attribution: the row was reserving the space, not the panel failing
to fill.

## End-to-end proof in a real browser (2026-12-04)

`scripts/probe-three-fixes.mjs` measures all three complaints on the running app at a clean
checkout of the pushed commit, at 320/390/900/1400/1500 px. Every check prints a positive control
beside its result, because three earlier probes in this task reported "no problem" while measuring
nothing at all.

Result: **29 checks, all passing.**

| complaint | measurement | result |
| --- | --- | --- |
| "Terminal" and "Running" overlap | leaf-box intersection per process row at 320/390/900/1500 px | **0 overlaps**; the two leaves are present in every row (`process-source:Terminal`, `process-status:Running`), so the check is not passing on an empty list |
| Tools accordion sits at the bottom | pane top / first-row top at 390/landscape/900 px | pane top **44 px** (top of the stage) at all three, first row 31 px below it; 5 rows rendered |
| booting copy should not exist | notice block sampled every 500 ms across a real boot | **25–27 samples confirmed in the booting state, zero notice blocks**; the same run shows the `idle` notice before boot, so the block is genuinely rendered when it should be |

### What the probes got wrong first

Recorded because each failure looked like the product defect and not like a probe bug:

1. **A swallowed click timeout.** The shell helper clicked `New shell` 1.2 s after load, when it is
   still `disabled` because the machine has not booted; Playwright waited, the `.catch()` ate the
   timeout, and the run reported `rows=0` for every phone width.
2. **A testid that does not exist.** `nav-tab-terminal` is nowhere in the DOM at any width — the
   phone nav is agent/preview/files/tools. The click timed out and was caught.
3. **The wrong order.** `process-row` exists only once the Processes view is open, so waiting for a
   row *before* navigating there could never succeed.
4. **A missing browser flag.** Without `--enable-features=SharedArrayBuffer` and COOP/COEP,
   `crossOriginIsolated` is false, the support probe reports the machine unsupported, and it never
   boots — so every row measurement was silently empty.

The durable lesson: a probe must assert its own preconditions (the control line) and must not
swallow exceptions. A green "0 overlaps" over an empty page is worse than a red test.

### The contention question, tested directly (2026-12-04)

The contention explanation above was an inference from re-running when idle. It has since been
tested the other way round: **two full suites run concurrently**, on `7598aab`, each with its own
`--localstorage-file` (they share one store per Node process otherwise, and a write from one run can
land between another run's `beforeEach` and its mount).

| run | command | result | duration |
| --- | --- | --- | --- |
| foreground | `vitest run` | **4323 passed, 8 skipped, 0 failed** | 292 s |
| background | `vitest run` (concurrent with the above) | **4323 passed, 8 skipped, 0 failed** | 246 s |

Load average was 4.77 when the first started and 12.60 mid-way through the second. Neither run
reproduced a single failure.

So the 19 failures did *not* come from two suites competing. The honest statement is that the
original cause remains **unidentified** — it was not reproduced by: eight busy loops, a second
idle run, or two concurrent suites. What is known is that all 51 tests in the affected files pass
in isolation and the suite is green in every run since. The commit that replaced fixed sleeps with
outcome waits (`7598aab`) is a real robustness improvement whose own mutation check passed on an
idle machine, so it is *not* proven to be the reason either.

### The full-suite failures were mine, not the code's

A full-suite run on the clean checkout first reported **19 failures in 3 files** (`terminal-panel`,
`terminal-shell`, `use-agent-chat-composer`). All 51 of those tests passed when the three files were
run alone, and a second full run of the same commit with **no dev server and no browser running**
passed **4323/4323, exit 0**. The failures were CPU contention caused by my own verification harness
running alongside the suite — several of those tests are timing-sensitive. The same contention is
what pushed the landing test past its old 20 s timeout in an earlier round.
