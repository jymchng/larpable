# PRD queue status — evidence-based audit (07 / 08 / 09)

> **Updated 2026-12-03 after the audit.** The §6 row and item 1 below were written before the
> Process Manager landed; both now record what the repository shows *after* it, and the suite-wide
> statement in item 1 has been replaced with a measured result (below).
>
> **The whole test suite is green as of `ac7cf86`: `vitest run` → 247 files passed, 7 skipped;
> 4183 tests passed, 8 skipped, 0 failed.** For many sessions this repo carried a list of nine
> "pre-existing" failing suites. All nine are resolved: one was a **real product bug** (an
> unsupported browser was told nowhere that it cannot boot the machine — `environment-panel.tsx`
> suppressed the warning in `compact` mode, believing a Requirements section listed it, and that
> section had been removed), six were stale after two 2026-12-01 commits (`50d5f16` removed the
> debug popover; `175fac6` removed the `status` surface, renamed readiness's action kind and
> paginated the template gallery), one was flaky through a 20 ms sleep racing a real async upload,
> and two entries in the list named files that do not exist (`surface.test.tsx`,
> `composer/uploads.test.ts`). Nothing was deleted to get here: every stale suite was retargeted at
> what actually shipped, because the intent is what a later refactor would silently undo.
>
> **Audit closed 2026-12-03, verified at `cca03ef`.** The independent audit was measured at `effb7b7`
> and raised exactly two contradictions, both of which were already resolved by commits immediately
> after it: the `composer/uploads` flake (its `settle(20)` sleep replaced by a `waitFor` poll in
> `cf4df61` — now **5/5 green**, re-run for this note rather than assumed), and the commit attribution,
> which the audit confirmed matches what this file already records (`git log -S` on
> `"Open diagnostics in Settings"` and `const pageSize` both return `175fac6`). The audit found no new
> product bug.

Verified 2026-12-03 by direct code search plus these runs:
`vitest run tests/gateway tests/preview-service-worker.test.ts tests/browser-tabs.test.ts` → 532 passed;
`vitest run tests/ports tests/terminal-*` → 107 passed;
`LARPABLE_GUEST_TESTS=1 vitest run tests/guest/environment.guest.test.ts` → passed (real Unkernel guest boots, 15.3 s).

This file records what the *repository* shows, not what PROGRESS.md claims.

| PRD | area | status | evidence (file paths) | what remains |
|---|---|---|---|---|
| 07 P1 | Guest networking, port discovery, lifecycle | DONE | `src/env/guest-connect.ts`, `src/ports/{proc-net-tcp,ss,registry,discovery,http-probe,access,stop}.ts`, `tests/ports/*` (74 tests), `docs/evidence/ports/` | — |
| 07 P2 | Port gateway: HTTP, WebSocket, SSE, keep-alive, cookies | DONE | `src/gateway/{http,pool,parse,headers,cookies,port-route,websocket,websocket-frames,websocket-handshake,ws-bridge,html-inject,install}.ts`, `tests/gateway/*` + `tests/preview-service-worker.test.ts`, `docs/evidence/hmr/summary.md` (18/18) | — |
| 07 P3 | Browser UI: tabs, address bar, navigation | **DONE** | `src/ui/{browser-tabs,preview-browser,preview-address,port-browser,preview-pane,preview-frame}.ts(x)`, `tests/browser-tabs.test.ts`, `tests/preview-address.test.ts` | **DONE** — external URLs refused by design (`preview-address.ts:119-130`, deliberate); custom viewport dimensions shipped (`src/ui/viewport.ts`, `viewport-preferences.ts`, `preview-chrome.tsx`; 66 tests) | — |
| 07 P4 | Dev workflow: Ports panel, terminal URL links, notices | DONE | `src/ui/ports-panel.tsx`, `src/ports/terminal-urls.ts`, `src/ui/terminal-links.ts`, `tests/ports-panel.test.tsx` | — |
| 07 P5 | Agent browser tools (navigate/screenshot/snapshot/click/console/network) | **PARTIAL — everything but screenshot** | `src/agent/tools/browser.ts` (7 tools), `src/ui/browser-port.ts`, `src/preview/capture.ts` | §9.1's list is now complete except **screenshot**: snapshot, click, type, navigate, **press** (new — dispatches keydown/keypress/keyup at the focused element; refuses `Tab` because focus traversal is a browser default action a synthetic event cannot perform), console, network. Capture reaches all three serving paths. §18.2 grouping **DONE** (`src/ui/browser-activity.ts`). Screenshot: **measured, not assumed** — `scripts/probe-screenshot-route.mjs` shows `captureStream`/`getDisplayMedia`/`paintWorklet` all absent, and the SVG-`foreignObject` recipe loads successfully while drawing **0 of 20,000 pixels** (a successful-looking blank image). See `docs/evidence/screenshot-route.md`. Needs a server-side capture, i.e. the same separate preview origin deferred in 07 P7 |
| 07 P6 | IDE integration: composer browser context, source maps, downloads | **PARTIAL — browser context, source maps and error→source click-through done; downloads open** | `src/composer/browser-context.ts`, `src/preview/source-map.ts` (`parseConsoleSource`, `resolvePosition`, `normaliseSourcePath`, `describeOriginal`), `src/preview/capture.ts` (`describeConsole` takes a resolver); 22 + 5 + 17 + 4 tests | **Source maps: DONE for the console.** `.map` bytes were already served (`routing.ts` `isSourceMap`) but nothing *read* them; `source-map.ts` now turns `assets/app.js:1:88123` into `src/App.tsx:31:7` using the build's own map via `source-map-js`, and `browser_console` prints both (`generated → source`) so an inference is never mistaken for evidence. Unresolvable is a first-class answer: malformed map, uncovered position, or a source path escaping the project all return null and the generated location stands. **Error→source click-through: DONE in code, and the chain behind it was broken four ways until 2026-12-05** — the shim URL was rebased twice (so *published* builds captured nothing at all), the bridge went deaf under StrictMode, uncaught exceptions were never captured, and scaffolded projects emitted no source maps. All four fixed; measurements in `docs/evidence/prd07-p6-console-clickthrough.md`. **Remaining gap:** one uninterrupted live run from a fresh scaffolded project's error to the opened file — capture, resolution and the press are each proven separately. I had reported this blocked, which was wrong: the reason it did not exist was that the app had no console surface to navigate *from*. There is one now — `src/ui/console-panel.tsx` + `console-panel-model.ts` as a Console inspector tab — and clicking a row that a source map located opens the file at the mapped line through the existing `openFile` intent. A row the map did not locate is shown with its generated location and is `disabled`, with the reason in its title: opening a guessed file at a guessed line is a wrong answer presented as navigation. **Still absent:** downloads/uploads through the gateway (`content-disposition` in `public/preview-sw.js`; `allow-downloads` is excluded deliberately — see `docs/evidence/allow-downloads.md`, measured) |
| 07 P7 | Hardening: preview origin, multi-workspace, observability | PARTIAL | `docs/preview-origin-plan.md` = explicitly deferred by the user; app boots one `ExecutionEnvironment` (`src/ui/use-environment.ts`); gateway isolation only unit-tested (`tests/gateway/port-route.test.ts`) | §17 diagnostics **DONE** as a pure module: `src/gateway/diagnostics.ts` (`describeGatewayDiagnostic`, `verdictFor`, `formatGatewayDiagnostic`) covers every fact §17 lists and answers its stated question — reachable in the terminal but not the browser — with redaction before display (19 tests, 6 mutations caught). Still open: separate preview origin (deferred), real multi-workspace concurrency |
| 08 P1 | Execution contracts | DONE | `src/env/execution.ts` (`openShell`, `TerminalSession`, `ShellOptions`), `src/env/unkernel-environment.ts`, `src/env/shell.ts`, `tests/terminal-shell*.test.ts` | — |
| 08 P2 | Terminal | **DONE** (font size, tab rename, live cwd + open-cwd, tab restart, search) | `src/ui/terminal-{panel,tabs,keys,clipboard,transcript,links,connection}.ts(x)`, `src/ui/terminal-preferences.ts`, `src/ports/terminal-cwd.ts`; xterm + `@xterm/addon-fit`; `tests/terminal-*.test.*` | — (search added, see below) |
| 08 §6 | Process Manager UI | **DONE** (terminal processes unified; pid now reported) | `src/ui/processes-panel.tsx`, `tests/processes-panel.test.tsx` | §6.2's `pid` is **now carried end-to-end**: the kernel's pty surface reports it (`KernelPtyLike.pid`), `TerminalSession` declares it, `terminal-process.ts` forwards it, `ProcessInfo.pid` holds it and the panel's detail row prints it. The old note claiming "the adapter genuinely does not report one" was **wrong** and is corrected. Agent commands stay `null` because the piped surface has no pid. Still not available: resource usage, ports |
| 08 P4 | Development servers | DONE (via 07) | `src/ports/http-probe.ts` readiness probe, `ports-panel.tsx` Open in Browser / New Tab / Copy / Stop | "Restart server" action absent |
| 08 P5 | Integration and hardening | **PARTIAL — §8 path links and §8 Explorer refresh done** | `src/ui/terminal-paths.ts` (pure, 22 tests), `terminal-links.ts` (`createWorkspacePathLinkProvider`), `terminal-panel.tsx` (second provider), `App.tsx` (`onOpenPath` → `openFile`); 14 provider tests. Explorer refresh: `src/ui/terminal-activity.ts` (quiet-output watcher, 12 tests), `terminal-panel.tsx` (`onCommandFinished` from the pty reader loop, 3 integration tests), `App.tsx` (`reconcileNow`). | §8's "copy file paths into the terminal" is done: `src/ui/terminal-insert.ts` (POSIX single-quoting; a name with a space stays one word), `absoluteWorkspacePaths`, the `insertInTerminal` intent, and `insertAtPrompt` on the panel. §10's "on reconnection, reconcile displayed process state with the actual backend" is done as far as this layer can honestly go: `ProcessRegistry.reconcileDisconnected` marks running processes `disconnected` ("Lost") when the machine leaves `ready` (`src/ui/runtime-transition.ts`), because the adapter exposes no query for which processes survived and §10 forbids promising persistence across a restart. **This closes 08 P5.** §8's "copy file paths into the terminal" is now **done**: the Explorer's context menu inserts the selected paths at the active prompt (`src/ui/terminal-insert.ts` — POSIX single-quoting so a name with a space, `$`, or a quote stays one word; `absoluteWorkspacePaths` because the shell's cwd is not the workspace root), which also works when the browser refuses clipboard access. §8's "detect files created/modified by commands" and "refresh Explorer after filesystem changes" are now **done as far as this layer can honestly go**: nothing reports that a command finished (the pty is a byte stream and `ls` and `rm -rf src` are identical from here), so the trigger is output going quiet — see the module's header for why that is the only signal. "Open the terminal at the selected Explorer directory" and "open a process's cwd in Explorer" are done (08 §5.3). |
| 09 | Concurrent agents / subagent orchestration (all 7 phases) | **PARTIAL — §6/§7/§9/§10/§11/§12/§13 decision logic done, but NONE OF IT IS WIRED (no subagent runtime exists); §8 unblocked (bootstrap install)** | `src/agent/orchestration.ts` (`OrchestrationGate`, `validateDependencies`, `normaliseMaxConcurrent`), `src/agent/subagent-result.ts` (`classifyResult`, `isReadyToIntegrate`, `integrationBlockers`, `describeResult`), `src/agent/worker-protocol.ts` (`WorkerPool`, `parseWorkerEvent`, `explainWorkerEvent`), `src/agent/cancellation.ts` (`planCancellation`, `planFailureIsolation`, `decideRetry`, `sendInstruction`), `src/agent/integration.ts` (`detectConflicts`, `conflictFreeVerdict`, `planIntegration`, `describeConflictReport`), `tests/orchestration.test.ts`, `tests/subagent-result.test.ts`, `tests/worker-protocol.test.ts`, `tests/cancellation.test.ts`, `tests/integration.test.ts` | **DONE**: §7 concurrency (workspace-wide limit, default 3, bound 12, queue + fill-on-free, active/queued, lowering never preempts); §9 dependencies (reference validation, cycle + self-cycle detection, diamond is not a cycle, `a → b → a` rendering); §10 result reporting — **status is derived from evidence, not self-reported**, so §10's prohibition ("must never report success solely because its agent loop ended normally") is structurally enforced: the type has no `status` field, and `classifyResult` returns `failed` for a result that produced nothing however confident its prose, `partial` for work with no tests or failing tests or zero passes, `needs-intervention` when a blocker remains, `cancelled` when the parent cancelled. §6 worker protocol + pool bookkeeping: typed `WorkerCommand`/`WorkerEvent` with validation and a bounded-payload rule, worker reuse, duplicate-execution refusal, crash → `unknown` (not `failed`), and `reconcile` against the authoritative state rather than against silence, per §6.3's "do not assume a Worker provides durable execution"; §12/§13: `planCancellation` (individual + deterministic parent propagation, active **and** queued), `planFailureIsolation` (a failure names what it must *not* touch — §13.3's guarantee is a negative), `decideRetry` (**refuses by default**: idempotency is a declaration the caller must make, because a crashed worker may have half-applied a write and re-running it doubles the damage), `sendInstruction` (foreground-only; a subagent-originated message is **refused**, not thrown, per §12's no-peer-to-peer rule), and `preserveWorktree` typed as the literal `true` so preserving it is not a policy option; §11 integration: `detectConflicts` (file overlap, stale base, shared generated files) with a **three-valued verdict** — `conflictFreeVerdict` returns `incomplete` when a check could not be performed, so an empty conflict list can never be read as clearance; `planIntegration` **refuses to merge anything not `completed` per §10** and, with no explicit `approved` list, emits review/test steps and not one merge; order is fewest-overlap-first then task id, so it is a total order and the same facts always give the same plan. Deliberately NOT measured: 'conflicting commits' and 'merge conflicts' need the commit graph and `git merge-tree`, so they are reported `not-performed` with the reason rather than approximated by file overlap; **THE BIG CAVEAT, updated 2026-12-04 — a registry now exists, and it is still not a feature.** `src/agent/task-registry.ts` (+37 tests) is the mutable tree the planners were missing, with a call path into `planCancellation`, `planFailureIsolation`, `classifyResult` and `explainWorkerEvent`; it refuses duplicate ids, orphans, and any state that would move backwards, because evidence only accumulates. But it **has no caller**: no UI, no orchestrator, and it does not host a worker, so a task can be created, cancelled and reported on while the registry still cannot make one *run*. Five unwired modules became six modules with one call path among them. That is real progress on the blocking gap and it is not the feature; the row stays PARTIAL. **Still open:** §6 worker *hosting* (the thread and the agent loop inside it), and everything that would give the registry a consumer. **OPEN**: §6 worker *hosting* (constructing the `Worker` and running an agent loop inside it — protocol and pool are done, the thread is the caller's), §8 worktrees — **unblocked, and my earlier \"distro change\" claim was wrong**: the image has no `git` binary, but the real app's guest is online (`probe-live-guest-network.mjs`) and `probe-git-install-progress.mjs` **installs git at runtime in ~5 min**. §8 is a bootstrap step, not an image rebuild; the open question is a product one — install lazily on first use, or bake git into the image so it is instant |

## What can be verified in this environment (corrected)

An earlier note in this file implied guest-level work was unverifiable here. It is verifiable:
`LARPABLE_GUEST_TESTS=1 vitest run tests/guest/environment.guest.test.ts` boots the real Unkernel
Debian guest and passes in ~16.5 s (measured 2026-12-03). Seven guest suites exist under
`tests/guest/` — `environment`, `preview`, `build`, `netlify`, `nextjs`, `agent-workflow`,
`runtime-bootstrap` — and are skipped without the variable.

So "needs the guest" is **not** a reason to leave something untested; "needs a real `git` binary
in the guest" (PRD 09's prerequisite) is a different and genuine blocker, because nothing in the
repo installs one.

## Highest-value next three

1. ~~**PRD 08 §6 — Process Manager UI + unified process model.**~~ **Done** (commits `3bb789f`, `12634fd`, and the `source` field after them): the panel exists, and `ProcessInfo` gained `cwd` and `source`. What is left of this item is the *terminal half*: `ProcessRegistry` still only sees agent commands, because a terminal session is a pty with no exit status to record. That is the next step for this area, not a fresh start.
2. **PRD 07 Phase 5 — agent browser tools.** The gateway, WebSocket bridge and discovery already provide every capability needed; add a browser tool module under `src/agent/tools/` that drives the preview frame / port browser. Without it the agent cannot see the app it built — the biggest remaining product gap in 07.
3. **PRD 08 Phase 2 gaps — terminal search, font size, tab rename/restart, live cwd.** Small additive changes (`package.json` search addon, `src/ui/terminal-*.ts`, `App.tsx`) that separate a good terminal from a finished one.

## Cannot be completed or verified in this environment

- **Full Chromium acceptance renders** (`bun run acceptance:ports`, `acceptance:hmr`): both need a headless browser plus a ~5 min guest boot per viewport. Chromium and network exist, but `docs/evidence/ports/summary.md` shows the guest's `bun` download failing on TLS, so these runs are flaky by environment rather than by code.
- **PRD 09 §8 (worktrees)** — **CORRECTED 2026-12-04: this is not blocked on a distro change.** The earlier note here said it was, on the strength of `scripts/probe-guest-git.mjs` finding `git: not found` (exit 127). That measurement was real but the conclusion drawn from it was wrong, because the probe booted the image with `network: "direct"` (Node-only) while the real app uses `network: "wisp"`. In the real app the guest is online (`scripts/probe-live-guest-network.mjs`), and `scripts/probe-git-install-progress.mjs` watched the apt log grow and measured **git installing at runtime in ~5 minutes**. So §8 is a *bootstrap step*, not an image rebuild. What remains is a product decision — install git lazily on first worktree use, or bake it into the image so it is instant — and neither is a code blocker.
- **Multi-workspace isolation** (07 §8/§15, 09's "one shared Unkernel workspace"): the app boots exactly one `ExecutionEnvironment` (`src/ui/use-environment.ts`), so cross-workspace routing is unit-tested only.
- **Separate preview origin** is user-deferred (`docs/preview-origin-plan.md`): not missing work, do not implement without the user asking.

### PRD 08 §5.3 — working directory (done after the table above)

The audit said "cwd constant (`App.tsx:837`)". That was true of the *display*, and §5.3 explains why the obvious
fix is wrong: "The application must not maintain a fake working directory disconnected from the actual shell."
Parsing the user's `cd` out of terminal input would be exactly that fake.

What was built instead is the channel terminals actually use for this:

- `src/env/shell.ts` exports `OSC7_PROMPT_COMMAND` and puts it in `PROMPT_COMMAND` for **every** shell attempt —
  bash, the `/bin/sh` fallback, and an explicitly named program. It prints `ESC ] 7 ; file://<host><PWD> BEL`
  before each prompt, so the shell reports its own `$PWD`.
- `src/ports/terminal-cwd.ts` parses those reports. Pure and total: `file://` and bare paths, BEL and ST
  terminators, percent-decoding that keeps the raw text when a path has a lone `%`, and a **carry** for an escape
  split across two reads (without it the directory lags one `cd` behind for ever).
- `src/ui/terminal-panel.tsx` scans each chunk on the way to xterm, keeps the last report per tab in the existing
  `statuses` map, and shows `activeStatus.cwd ?? cwd`. Before the first report it shows the directory the session
  *opened* in — a fact, not a guess. The directory is a button when the caller passes `onOpenCwd`, which `App.tsx`
  wires to the Explorer through the same `revealDirectory` intent the Processes panel uses.

Verified: 15 parser/shell tests in `tests/terminal-cwd.test.ts`, 6 pane tests in `tests/terminal-panel.test.tsx`
(108 across the five affected suites). Two of them run a **real bash** and parse its bytes, so the two halves cannot
agree with each other while both are wrong about the format. Mutation-checked: disabling the carry, ignoring reports
in the pane, and dropping `PROMPT_COMMAND` from the bash attempt each fail a test. And measured in a real browser
against the real guest: typing `cd /tmp` moved the header from `/workspace` to `/tmp` in under a second, no page
errors.

### PRD 08 §5.2 "restart a terminal" (done)

`ShellTab` gained an optional `generation`. `restartTab` (`src/ui/terminal-tabs.ts`) bumps it and changes nothing
else — same id, same label, same position — and the pty effect in `terminal-panel.tsx` lists `tab.generation` in its
dependencies, so a bump closes the old session and opens a new one in the same tab. The tab strip gained a
`RotateCcw` button per tab (`data-testid="terminal-tab-restart-<id>"`) at the same 24 px inline floor as its
neighbours. Restarting clears that tab's connection status (the old connection says nothing about the new one) and
clears the reported directory, since the new shell starts in the opening directory again.

`generation` is *absent*, not `0`, on a fresh tab: absent means "never restarted", which is the same thing, and
writing the 0 would have made every fixture disagree with a freshly added tab for no gain.

Verified: 6 `restartTab` tests, 3 pane tests (a restart is a second `openShell` call; only the pressed tab restarts;
a renamed tab keeps its name). Mutation-checked both ways — removing `tab.generation` from the deps fails 2 tests,
and making `restartTab` not bump fails 3. Live in Chromium against the real guest: after `cd /tmp` read `/tmp`,
pressing restart returned the header to `/workspace` with one tab still named `Shell 1`, no page errors.

### PRD 08 §5.1 "search within output" (done — this closes P2)

`@xterm/addon-search` 0.16.0 added to `package.json`. `src/ui/terminal-search.ts` holds the rules as pure
functions (what counts as searchable, how matches are counted, the result list, the sentence the bar shows), and
`terminal-panel.tsx` adds a search bar beside the directory: a toggle, an input that searches incrementally as you
type, a case-sensitivity toggle, previous/next stepping, and a live count. Escape closes the bar from the input.

Three decisions worth recording:

- **An empty query clears, never searches.** Handed `""`, the addon matches everywhere, which paints the whole
  scrollback and makes the log unreadable — the opposite of the feature. The guard is in `TabHandle.search`, so no
  caller can forget it.
- **The count comes from the transcript, not the addon.** `findNext` reports the viewport, so its number answers
  "how many can I see", which would change as the user scrolls. The pane already mirrors each tab's transcript for
  the screen reader, so the count is computed from that with `countMatches`, and is reported per tab so closing a
  tab cannot leave its output behind.
- **Closing always clears the highlights.** A scrollback left painted yellow with no bar on screen to explain it is
  worse than no search. The query is kept, because reopening on the same word is the common case.

The addon's API was checked in a real Chromium before writing against it (`findNext` returns a boolean,
`findPrevious`/`clearDecorations` exist); jsdom cannot host a real xterm, which is why the suite mocks it.

**Two gaps found later by mutation-checking the merged code (2026-12-03, commits `70c167e` and this one).**

1. **`incremental: true` was never asserted.** Flipping it to `false` passed all 40 tests across
   `terminal-panel` and `terminal-search-ui`, even though the implementation comment calls it the
   thing that "makes the highlight follow the typing instead of only jumping when Enter is pressed" —
   so the one option the feature's own documentation relied on was unverified. Now pinned.
2. **A wrong `isSearchable` hung the runner instead of failing.** Forcing it to `true` produced no
   failing test and no output at all: `countMatches` scanned with `indexOf("", n)`, which always
   answers `n`, so the loop never advanced. A synchronous infinite loop is worse than a wrong number —
   it takes the tab with it, and a timeout reports nothing to look at. `countMatches` now returns 0 on
   an empty needle (unreachable while `isSearchable` is correct, so it is defence in depth), and the
   mutation fails fast with four named failures.

Verified: 22 tests in `tests/terminal-search.test.ts`, 15 in `tests/terminal-search-ui.test.tsx`, 109 across
the terminal suites. Mutation-checked: searching an empty query instead of clearing, counting from a constant,
and skipping the clear-on-close each fail a test.

**The count's provenance was re-checked directly (2026-12-03).** "Comes from the transcript" is a claim with
three independent ways to be wrong, so all three were mutated against current `main`: replacing the computation
with a constant (`'1 match'` where `'2 matches'` was right), reading a transcript key other than the active
tab's (`'No matches for “error”'` where `'2 matches'` was right), and ignoring `caseSensitive` (`'2 matches'`
where `'1 match'` was right). Each fails `the match count` tests. The empty-query path was re-mutated in the
shape that matters most — calling `findNext(query)` instead of `clearDecorations()` on the empty branch — and
fails on the method identity itself (`expected [{method:'findNext'}] to deeply equal [{method:'clearDecorations'}]`),
which distinguishes "does not search" from "clears existing highlights". Live in Chromium against the real guest: the bar opens with the
input focused, typing `error` over real output reported the true count, a nonsense query said `No matches for
“zzzznope”`, and Escape from the input closed the bar with no page errors.

### PRD 08 §6 — terminal sessions in the process manager (the unification)

The panel listed only the agent's commands, because the registry is what `execute_command` fills. A shell the
*user* opened is a process too, and §6 asks for one place that shows what is running.

- `ProcessRegistry.track` (`src/agent/tools/processes.ts`) records a process the registry does **not** run: no
  command to execute, no exit status to collect. `pid` stays `null` because the adapter genuinely does not report
  one, and `terminate` on a tracked row calls the owner's own `stop` rather than a controller it never had.
- `src/ui/terminal-process.ts` composes the row label from facts — `Shell 1 · shell in /workspace` — rather than
  from what the user typed, and returns an idempotent `finish` because a pty really can end twice (it exits *and*
  React unmounts the tab).
- `terminal-panel.tsx` tracks the session after the pty exists (so a tab that fails to open leaves no phantom row)
  and finishes it on exit, error and unmount. `App.tsx` passes the registry and the running count, so the Tools
  badge and the panel's rows come from one list.

`ProcessSource` is `"terminal"` for these, which is the seam the field was added for.

Verified: 11 tests in `tests/terminal-process.test.ts` and 2 pane tests (one row per tab; closing retires only that
tab's row), 88 across the affected suites. Mutation-checked: not tracking at all, and never retiring the row on
unmount, each fail 2 tests. Live in Chromium against the real guest: opening a terminal tab made the Processes
panel show `Shell 1 · shell in /workspace`, source `Terminal`, state `Running` with a live duration, and the Tools
badge read `1`, with no page errors.

### PRD 07 §9.3 + §9.1 P5 — interaction arbitration, and the mutating browser tools (done)

§9.3 states the requirement and leaves the mechanism open. The reading implemented here is the narrow one that is
actually enforceable: **an agent may not act while the user is actively interacting, and may not act without having
been granted the tab.** Reading is not a takeover, which is why `browser_snapshot` could ship earlier with no
arbitration at all.

- `src/ui/tab-arbiter.ts` — three states, three transitions (`grant`, `release`, `interrupt`). The load-bearing
  detail is `beginAction()` returning a token that is **re-checked after the action**: a grant at the start does not
  survive the user touching the page during it, so the reply is "abandoned, may be partly applied" rather than a
  false success. A monotonic epoch means a token minted under one grant cannot validate under a later one.
  `release()` is refused while an action is in flight, so a running tool is not robbed of the tab mid-write.
  Snapshots are frozen and identity-stable, because `useSyncExternalStore` compares by reference and a listener
  must not be able to mutate arbitration state.
- `src/ui/browser-port.ts` — `resolveTarget` (by selector, or role + accessible name as a snapshot reports them;
  **refuses an ambiguous match** rather than clicking the wrong `Delete`, and never throws on a selector a model got
  wrong), `clickElement`, `typeIntoElement` (native prototype setter, so React's controlled inputs observe it),
  `navigateFrame` (same-app paths only). Each mutating port method runs under `beginAction` / re-check / `endAction`.
- `src/agent/tools/browser.ts` — `browser_click`, `browser_type`, `browser_navigate`, offered only when the run has a
  browser. A §9.3 refusal becomes a `failure` whose text says the tab is the user's, so the model stops rather than
  retrying blindly.
- `src/ui/preview-pane.tsx` — `OwnershipStrip`, always visible: "You have this tab…" or "The agent is using this tab:
  <why>. Typing on the page takes it back." A press anywhere in the pane interrupts, **except on the strip itself**
  (found live: interrupting first made "Take back" re-grant instead of release).

Verified: 17 arbiter tests, 17 port/action tests, 7 ownership-strip tests, 25 tool tests; 95 across the five affected
suites. Mutation-checked on five paths — ignoring arbitration, acting on an ambiguous target, dropping the
post-action token re-check, ignoring the epoch, and allowing release mid-action — each fails a test. Live in
Chromium: the strip renders, "Let the agent use it" takes ownership to `agent`, "Take back" returns it to `user`,
no page errors.
