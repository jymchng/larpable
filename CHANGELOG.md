# Changelog

All notable changes to Larpable are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — sign in with an OpenAI account, use a ChatGPT subscription

### Added
- **Settings → AI offers a "ChatGPT account" provider.** A user signs in with their OpenAI account
  and inference then runs on the subscription they already pay for, instead of a per-token API key.
- **The sign-in is a PKCE authorization-code flow with no client secret**, because the OpenAI client
  used is a public one. The verifier is generated per attempt, single-use, TTL-bounded, and deleted
  on every exit path; only one sign-in may be in flight at a time.
- **The callback lands on the app itself in development.** Measured: the authorize endpoint accepts
  any `http://127.0.0.1:<port>/auth/callback`, so a dev server on `127.0.0.1` receives the code as an
  ordinary navigation and the SPA strips it from the URL immediately. For `localhost:` and for
  deployed origins, a loopback listener on `127.0.0.1:1455` — started by the dev server, bound to
  loopback only, accepting exactly one callback with a matching `state` — hands the code over.
- **Inference goes to the ChatGPT-backed Responses API**, with the two headers that transport needs
  (`Authorization` and `chatgpt-account-id`), `store: false`, SSE streaming, and function-call round
  trips, so tools keep working on this transport. The model list is read from the catalogue endpoint
  rather than hard-coded.
- **`/api/openai-codex/*` proxies it from the app's own origin** (dev server proxy; a Netlify
  Function in production) over three allow-listed routes, because the upstream reflects CORS for
  only some origins. Unlike the OpenRouter proxy it adds **no** server-side credential: the user's
  own token arrives from the browser and is never logged.
- **The plan type is shown as information only** — it comes from a token the browser holds, so no
  feature is gated on it. The panel states plainly that this is not an OpenAI-sanctioned
  integration and can stop working.

### Security
- The subscription session is the one credential kept in `localStorage`, because the flow navigates
  away and back; this is documented as a deliberate exception with its mitigations rather than
  left implicit. Signing out revokes the token and clears the slot; a dead refresh token clears it
  too instead of retrying forever.

## [Unreleased] — accounts: sign-in, a database and an object store

### Added
- **Larpable now has an account service, deployed as its own Wasmer Edge app**
  (`services/auth/`, https://larpable-auth.wasmer.app). It runs on the three resources the request
  named: a managed PostgreSQL database (schema applied on boot from an idempotent `schema.sql`), an
  object store on the app's volume at `/data` — indexed in the `objects` table and also reachable
  over the S3 API — and an OAuth server for Google.
- **Google is the only provider today; GitHub and password auth are planned.** Adding one is a
  descriptor in `src/oauth.js` (`authorizeUrl`, `tokenUrl`, `userinfoUrl`, `scope`, and how to read
  an identity out of the profile), not a rewrite: the `state` round trip, the code exchange and the
  session mint are shared.
- **The sidebar's Login row is a real control.** It was a disabled placeholder with the hint
  "Accounts are not available yet", which is no longer true. Signed out it opens the sign-in
  screen; signed in it shows the account and offers sign-out. It stays pressable even when the
  deployment has no usable provider yet — the sign-in screen is where there is room to say why and
  offer a retry, and a control that cannot be pressed tells the person nothing they can act on. The
  reason still travels in the row's hint.
- **The workspace requires sign-in.** Landing, the projects directory and connectors stay public —
  the gate is on the workspace, which is where the guest, the terminal and the filesystem live.

### Security
- The session token arrives at the app by a **60-second single-use code**, never in the OAuth
  callback URL: that URL is a top-level navigation, so it reaches browser history, `Referer` and the
  address bar. Only `sha256(token)` is stored server-side.
- `state` is a single-use database row consumed by a conditional `update … returning`, so a replayed
  callback finds nothing.
- One origin allowlist gates both CORS and login redirect targets, and is compared by parsed origin
  rather than by string prefix — `https://larpable.netlify.app.evil.test` is refused. The service
  refuses to start if the list is empty.
- Only `email_verified === true` counts as a verified address; anything else fails closed.

### Deployment notes (each found by deploying, each silent in review)
- `sslmode=require` alone makes node-postgres refuse Edge's database certificate, so the migration
  threw on every boot and the app answered 500. The composed URL needs `&uselibpqcompat=true`.
- Edge probes **`/`**, not `/health`; with only `/health` a healthy deploy was reported as a 404.
  Both paths now answer the same readiness body.
- `wasmer app secret create` reaches `process.env` after a re-deploy, and listing the same name under
  `env:` in `app.yaml` blocks it. The Google client id and secret are therefore secrets only, never
  in the repository.

## [Unreleased] — one trash icon under Queued messages

### Changed
- **The lone "Clear queue" trash button above the queued rows is gone** (user request). There were
  two trash icons in the queue panel: that one, on its own row, and the per-row remove sitting next
  to Edit/↑/↓. The lone one read as a duplicate rather than as a shortcut, so the queue now has
  exactly one trash per removable row, inside the row's own control group.
- `QueueList` loses its `onClear` prop, the Composer loses `onClearQueue`, and `App` stops passing
  `chat.clearQueue`. Emptying the queue still works: remove the rows, or `/clear`, which resets the
  conversation and takes the queue with it. `ChatController.clearQueue()` itself stays — it is
  public, unit-tested (`tests/chat-queue.test.ts`) and a plausible host action; only its composer
  button is gone.

### Why a test, not just a deletion
A deletion cannot fail, so the test asserts both halves: `composer-queue-clear` is absent **and**
every trash icon in the region is inside a row that also has Edit/↑/↓, counted (2 rows → 2 trashes).
Mutation-checked by putting a loose `Clear queue` button back above the list: the test fails.

## [Unreleased] — `@` mentions of connectors, MCP servers and skills

### Added
- **`@` in the Composer offers the user's connectors and skills alongside files.** Typing
  `@Lauren Framework` (a connector's name, spaces included) inserts the whole name and attaches it to
  the turn as explicit context; `@mcp.lauren.dev` names the same connector by its MCP server's host.
  `/memories/project/connector-skills.md`'s "a skill is not a tool" rule is unchanged: a mention is
  text, never a tool, and never a switch.
- **`src/composer/connector-mentions.ts`** — the catalog (connectors, their MCP server hosts, enabled
  skills), the phrase matching that lets a name contain a space, the status wording, and the
  `﹏mentioned-apps` prompt block.
- **`ComposerMentionRef`** on `ComposerSubmission`; `ResolvedSubmission.mentions`; a
  "Connectors and skills" section in the context inspector with a remove control; the composer's
  summary counts a named connector as a connector, not as a file.
- **`scripts/probe-connector-mentions.ts`** — a real-Chromium probe that adds a connector through the
  UI, types `@Laur`, picks it, and reads the menu, the insertion, the summary and the inspector.

### The four rules that shaped it
- **A mention is context, not a permission.** Naming an app does not turn its tools on: the per-turn
  switches stay the only authority. The prompt block says so in as many words, and a test asserts
  `setSessionConnectionEnabled` is never called.
- **A name with a space is one name.** `mentionAt` stops at whitespace on purpose (an email address is
  not a mention), so names are matched as *phrases* against the catalog rather than by loosening the
  tokenizer — which would make every word after an `@` a mention.
- **An unusable app is named with its reason, not dropped.** "the user pointed at this and it is
  switched off" is information; silence would only invite the model to substitute something else.
- **The shell's first word of a multi-word name is not a file.** `@Lauren Framework` would otherwise
  arrive as a *file* mention of "Lauren" and the turn would report that "Lauren" does not exist in the
  workspace — under a request whose subject is the app. `collectContextItems`, `contextCounts` and the
  inspector all apply the same rule, so the count and the inspector cannot disagree (a real-browser
  probe caught the count saying "1 file" before they did).

### Verification
- Unit tests for the catalog, status wording, phrase matching, insertion and the prompt block; jsdom
  tests driving the real Composer inside a real `ConnectorServiceProvider`; an end-to-end turn through
  `useAgentChat` asserting the block reaches the model's user message; the real-browser probe above.
- Mutations checked to kill: dropping the mention context from `resolveSubmission`'s caller (2 tests),
  dropping the connector-name guard in `collectContextItems` (4), making the insertion always add a
  space (1).

## [Unreleased] — subagent orchestration: the concurrency gate and dependency graph (PRD 09 §7, §9)

### Added
- **`src/agent/orchestration.ts`** — the two requirements in PRD 09 that are *decisions* rather than
  plumbing, so they can be proven without a browser, a guest or a repository.
  - **§7 concurrency:** one gate for the whole workspace tree, default 3, bounded at 12, queued tasks
    started in insertion order as capacity frees, active/queued counts exposed, and lowering the limit
    never preempts a running task (which would throw away its work and its worktree).
  - **§9 dependencies:** validates references, detects cycles including a self-dependency, blocks
    dependants of a *failed* prerequisite rather than waiting forever, and exposes per-task state so the
    UI can name what a task waits on.

### Two rules worth the tests they cost
- **The limit is workspace-wide, not per parent.** §7 says so explicitly, and the natural implementation
  — a semaphore per parent — runs nine tasks at a limit of three. A test states both numbers side by
  side: three separate gates run 9, one gate runs 3.
- **A cycle must be detected, not waited on.** A scheduler that only asks "are all prerequisites done?"
  hangs silently on A↔B. Validation is a separate synchronous pass, and a diamond (two paths to one
  node) is asserted *not* to be mistaken for a cycle — the false positive that would refuse good graphs.

### Mutation note
The first mutation of the workspace-wide cap **survived**: `start()` independently enforces the limit,
so an unbounded `ready()` is invisible from outside. `ready()` is public and promises the cap, so the
assertion moved to the query — and both a genuinely per-parent `ready()` and an unbounded `fill()` now
fail it.

## [Unreleased] — `browser_press`, and goal 1/2 evidence committed to the repo

### Added
- **`browser_press` (PRD 07 §9.1).** The PRD's `BrowserTools` list includes `press(key)`, and it was
  the one entry besides screenshot with no implementation. It dispatches `keydown`/`keypress`/`keyup`
  at the focused element with real `key`/`code` values, so a page whose behaviour lives in its own
  handlers (a combobox, a shortcut, a grid) responds as it would to a person.
- **A refusal, not a pretence.** `Tab` is refused: moving focus is the browser's own default action,
  and a dispatched key event does not perform it. Reporting "pressed Tab" would tell the caller focus
  had moved, and the next snapshot would contradict it with no explanation. The same limit is stated
  in the tool description — Enter does not submit a form on a page that relies on the platform — and
  the result names the focused control so a caller can see where the key went.

### Evidence
- **`docs/evidence/goals-1-2-header-and-toast.md`** — raw command output for the two UI goals, so the
  claims do not rest on a summary: the commit that deleted `"Starting the Linux machine: {stage}"`,
  the live Chromium measurement of the header (`rgba(0, 0, 0, 0)`, no image, no backdrop filter,
  zero opaque headers), and the named test results.

## [Unreleased] — process manager: the pid the backend was reporting all along

### Fixed
- **`ProcessInfo.pid` reported `null` for terminal sessions, on a false premise.** Three files in
  sequence asserted the adapter "genuinely does not report one" — but the kernel's pty surface has a
  `pid` (`KernelPtyLike.pid`), the adapter returns the pty object directly, and the number was simply
  dropped at each layer. It now flows end-to-end: `TerminalSession.pid` declares it,
  `terminal-process.ts` forwards it, `ProcessInfo.pid` holds it, and the panel's detail row prints
  `PID 4242`.
- **The comment claiming otherwise is corrected**, because a wrong comment is what let this survive:
  the next reader would have trusted it and not looked.

### Honest limits kept
- An **agent command** still records `pid: null`, and that is now pinned: `spawn(..., { pty: false })`
  reports no pid, so only the pty surface can supply one. A test asserts the piped path stays null, so
  a later "fill it in" cannot invent one.
- The `FakeShellSession` reports `pid: null` rather than a made-up number, so a test can never pass by
  asserting the fake.

## [Unreleased] — preview chrome: focus rings and tooltips

### Fixed
- **Six icon-only controls in the preview chrome had no visible focus ring**, so a keyboard user
  could land on "Close tab", "New tab" or "Copy the address" and see nothing at all. Each was a bare
  `<button>` that reimplemented the chrome styling and so missed the ring the shared `Button` supplies
  (`outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`). This was a **pre-existing
  failure** — `tests/icon-buttons.test.tsx` reported 29 findings against it, and the suite now passes
  all 13 tests.
- **Two "Close <tab>" buttons carried an `aria-label` but no `title`**, so a mouse user got a
  pictogram and no explanation while a screen reader got the words. Both now carry a native title.

### Verification, and one probe that lied
The audit test greps the class *attribute* for `focus-visible:ring`, which is a good source guard but
cannot tell whether the class does anything. So `scripts/probe-focus-ring.mjs` measures the computed
style in real Chromium — and its first version produced **two false failures** by calling
`element.focus()` from script, which does not match `:focus-visible` when the last input was a
pointer. Fixed to reach the control with real Tab presses.

It then reported **PASS while measuring nothing**, because the preview chrome only renders once a
preview exists (which needs a guest). The "empty failure" trap in reverse. It now distinguishes three
outcomes: PASS with a count, FAIL with a count, and **BLOCKED with exit code 2** when nothing was on
screen to measure. In this environment it reports BLOCKED, which is the honest result: the class and
the audit test are verified, the painted ring is not.

## [Unreleased] — console/network capture now reaches published builds and dev servers

### Fixed
- **Capture was injected on one of three serving paths.** `SHIM_TAGS` went in at `port-route.ts`
  only, so `browser_console` and `browser_network` reported nothing against a **published build**
  (`src/preview/routing.ts` `previewBody`) or a **proxied dev server**
  (`src/preview/app-preview.ts` `serveAppRequest`) — and a dev server is exactly where a user hits a
  console error. Both paths now inject the shim.
- **Injected before rebasing, not after.** The tag's `src` is absolute
  (`/__preview__/capture-shim.js`); `rebaseDocument` is what moves an absolute path under the
  preview prefix. Injected after rebasing, the tag asks the host origin for a file the build does not
  contain and 404s in the frame — found by a test, not in review.
- **`Content-Length` now describes the served bytes.** `previewBody` returns a longer document than
  the file it came from, and two proxy tests caught the header still reporting the source length,
  which would truncate the document in the frame.

A silent failure that returns an empty list is the kind that hides itself, so all three are pinned by
tests (`tests/preview-body-shim.test.ts`, `tests/preview-app-shim.test.ts`) and mutation-checked.

## [Unreleased] — gateway diagnostics (PRD 07 §17)

### Added
- **`src/gateway/diagnostics.ts`** — a pure module covering every fact §17 lists (workspace, port,
  route, upstream state, duration, WebSocket state, proxy errors, authorization failures) and, more
  usefully, §17's stated purpose: *"Make it possible to diagnose why a development server is reachable
  in the terminal but not in the browser."* `verdictFor` answers that in one sentence, and distinguishes
  the cases a user cannot: a 5xx means the proxy reached the app and the app is the problem; `refused`
  means nothing listens; `unreachable` means the machine is down.

### Security and honesty
- **Redaction before display, not optional.** A proxy error can carry a URL with a token, an upstream
  header or a guest-authored string. Everything passes the connector sanitizer plus a second, broader
  pass for the shapes it measurably misses (bare `token=`, `secret=`, `sig=`), and the route loses its
  query entirely — the same decisions, for the same measured reasons, as `src/preview/capture.ts`.
- **An unknown fact renders as `—`, never as a plausible default.** A missing duration must not print
  as `0 ms`, and `not-attempted` with no error code produces no verdict at all, because §17's whole
  point is telling "no upstream recorded" apart from "upstream is down".

## [Unreleased] — browser activity grouping in the timeline (PRD 07 §18.2)

### Added
- **`browser` is its own activity kind** (`src/ui/agent-activity.ts`). The six browser tools used to
  fall through to `other`, so a run that navigated, inspected and read the console read as a pile of
  unnamed calls. Now: "Looking at the page" while it runs, "Looked at the page ×4" when done.
- **The §18.2 block** (`src/ui/browser-activity.ts`), exposed as `AgentActivity.browser`: a `Browser`
  heading with indented actions, consecutive identical actions compressed (`Inspected the page ×2`),
  per-action and total durations, and failures marked on the line that failed. Matching is by
  `browser_` prefix, so a browser tool added later cannot silently vanish from the timeline.

### Honest limits, stated rather than faked
- §18.2's example shows *result* counts ("Found 3 form fields", "Detected 2 console errors"). A
  `ChatToolEntry` carries `result` as prose for the model and no structured count, so the block names
  the action and leaves the number to the tool that measured it. Two tests pin the absence — the
  tempting "improvement" is to regex numbers out of prose.
- §18.2 wants activity linked to browser tabs. A tool call carries no tab id (the port always acts on
  the tab the app shows), so the block prints no tab. Pinned the same way.

## [Unreleased] — the search count's provenance, verified three ways

No code change. Re-checked the claim behind §5.1's match counter — that it counts the tab's real
transcript rather than the addon's viewport — by mutating all three independent ways it can be wrong:
a constant instead of the computation, a transcript key other than the active tab's, and a count that
ignores the case toggle. Each fails a named test in `the match count`, so the guards are sound and the
only thing missing was the record of it. The empty-query path was re-mutated in its sharpest form
(`findNext(query)` instead of `clearDecorations()`), which fails on method identity and so separates
"does not search" from "clears the existing highlights".

## [Unreleased] — terminal search: two defects found by mutation-checking merged code

Mutation-checking the already-shipped terminal search (`b966220`) turned up a missing assertion and
a hang, not a cosmetic gap.

### Fixed
- **`countMatches` could loop forever on an empty needle.** `isSearchable` is supposed to prevent
  that, but if it ever regresses the scan never advances (`indexOf("", n)` always answers `n`) and the
  tab hangs synchronously — a timeout with no failing test to look at, which is worse than a wrong
  number. `countMatches` now returns 0 for an empty needle, so a broken outer rule degrades to a
  finite wrong answer instead of taking the page with it. Unreachable while `isSearchable` is
  correct; it exists for the edit that breaks it.

### Tests
- **`incremental: true` was never asserted** — flipping it to `false` passed all 40 tests, even
  though the implementation's own comment calls it what makes the highlight follow the typing. Now
  pinned (`70c167e`).
- A test for the empty-needle path, written so the mutation fails in 68 ms with four named failures
  rather than hanging the runner.

## [Unreleased] — console and network capture for the preview

PRD 07 §18.5: *read console errors*, *detect failed requests*. The other browser tools read the
preview frame's DOM, which answers "what does the page look like *now*" but cannot answer "what did
it do": a `console.error` thrown while React mounted, or a fetch that failed two seconds ago, left no
trace in the document. So the page reports as it happens, over the same `postMessage` channel the
WebSocket shim already uses.

### Added
- **`public/preview-capture-shim.js`** — patches `console.{log,info,warn,error,debug}`, `fetch` and
  `XMLHttpRequest`. The original is always called first, so the page's own devtools are unchanged and
  a failure inside the shim cannot swallow a log. Injected alongside the WebSocket shim
  (`SHIM_TAGS` in `src/gateway/html-inject.ts`), so neither can be shipped without the other; the
  service worker serves it from a one-row-per-shim table.
- **`src/preview/capture.ts`** — the pure half: a bounded buffer per category, redaction, and
  fence-wrapped formatting. `src/preview/capture-bridge.ts` — the app-side listener, which checks
  **origin and frame identity** (any same-origin iframe could otherwise report as the preview) and
  drops a `null`-source message outright.
- **`browser_console` / `browser_network`** (read-only), plus `consoleLog`/`networkLog` on
  `BrowserPort`. `available: false` means *nobody was listening*, which the tools report as such
  rather than as "the page logged nothing" — conflating those teaches a model that a blank answer
  means a healthy page.

### Security
- **Redaction runs before storage, not before display.** A console line or a failed URL is the
  likeliest place a credential reaches a model, so nothing secret is ever held in the buffer for a
  later reader to forget to clean. Measured gap, fixed: the connector `sanitizeText` leaves bare
  `token=`, `secret=` and `sig=` untouched and only recognises a JWT when the segments are long
  enough, so capture applies a second, broader pass (`CAPTURE_SECRETS`). URLs lose their query and
  fragment entirely rather than being partially redacted.
- **Page output stays fenced.** Console and network text is wrapped in the same `﹏page-content`
  marker as the snapshot outline, with the sentence that says it is data and not instructions.
- The configured API key is redacted by exact value, through the same settings the agent uses.

### Verified
- 92 tests across the four capture suites, every guard mutation-checked (skipping either redaction
  pass, keeping the query, unbounded buffer, dropping the fence sentence, treating 4xx as success,
  and each of the six bridge refusals were each caught by a named failing test).
- `scripts/probe-capture-shim.mjs` drives **real Chromium** with the shim in an iframe: all five
  console levels, a thrown error, a stringified object argument, a 500, a 404, an aborted request and
  an XHR all arrive, and the message carries the app origin. 10/10 checks pass.
- `tests/preview-capture-live.test.ts` takes the *strings Chromium actually produced* and proves the
  `?token=…` the page sent does not survive into a tool result.

## [0.5.0] — UI/UX audit enhancement: modal correctness, evidence, first-run clarity

The ten-specialist audit (`prds/03-uiux-audit-enhancement-prd.md`) converted into
implementation. Full record with the claim ledger:
[`docs/uiux-audit-implementation.md`](docs/uiux-audit-implementation.md).

### Added
- **One modal-layer primitive** (`src/ui/modal-layer.ts`): Tab/Shift+Tab containment,
  `inert` background, stacked-overlay arbitration (Escape and dismissal belong to the
  topmost layer), pointer-based backdrop dismissal, focus return to the invoker with a
  pinned fallback when the invoker is gone. `Sheet` and the command palette ride it; the
  settings popover stays intentionally non-modal and a test pins that.
- **Evidence harnesses** (all provenance-stamped): `bun run evidence:contrast` (rendered
  contrast matrix, both themes, composited pairs), `bun run evidence:touch-dispatch`
  (where presses actually land — visual centre, inflated-target centre, edge probes at two
  orientations), `bun run evidence:a11y` (real-Chromium keyboard traversal under the modal
  layer, reduced-motion collapse, live-region inventory, focus visibility).
- **First-run readiness notice** (`src/ui/readiness.ts`): Linux readiness and provider
  readiness explained as separate prerequisites with separate canonical actions (System
  Status / AI settings), visible in the hero — never tooltip-only. Five machine states,
  each with its own sentence.
- **Shared text roles** (`text-role-meta/note/detail` in `globals.css`) with the
  component-role inventory and the sizing contract documented in
  `docs/component-roles.md`.
- **Hero early-access shortcuts**: "Start from a template" (in-page jump that hands the
  gallery section focus) and "Your projects" (to the canonical directory). Additive only;
  the discovery narrative is unchanged, and structural Home changes stay deferred until
  task evidence exists.

### Changed
- **Global shortcuts stand down while a modal is open** and ignore IME composition
  (`use-shortcuts.ts`); `Ctrl+K` no longer toggles the palette closed from inside another
  modal.
- **Composers stay writable while submission is gated** (`prompt-composer.tsx`,
  `chat-panel.tsx`): a prompt typed before the machine is ready survives until it is
  (audit §4.1's retention requirement).
- **Command palette** renders through a portal, dismisses on `pointerdown` (mouse, touch,
  pen) instead of `mousedown`, and returns focus to its opener.
- **Toast stack** portaled to `document.body` and exempted from modal inertness, so
  notifications keep announcing while a sheet is open, and a pill press dismisses the
  toast, not the modal. Pure markup split into `ToastStack`.
- **Surface switcher elevated** (`relative z-10`): its tabs' invisible hit margins are no
  longer painted over by the pane below — found by the dispatch probe.
- **Contrast fixes measured, not guessed** (`docs/evidence/contrast-matrix.md`): light
  `--primary` darkened (text on the primary fill 4.46 → 4.55:1), light `--warning`
  darkened (indicator 2.66 → 3.05:1), and new text-grade status tokens (`--success-text`,
  `--warning-text`, `--info-text`, `--destructive-text`) applied where tone text sits on
  its own tint (toasts, badges, error strips, status chip) — all tint-text rows now pass
  4.5:1 in both themes.
- **Acceptance reports stamped** with app version, source revision, generation time,
  browser, orientations and scenario; the pre-stamping `docs/mobile-report.md` is marked
  historical. Evidence ledger: `docs/definition-of-done.md` §v0.5.0 table.

### Verified
- `bun run typecheck`, `bun run test` (suite green, including 21 new modal-layer tests),
  `bun run build`.
- `evidence:contrast` — 58 pass, 0 fail, 4 exempt, 6 documented exceptions.
- `evidence:touch-dispatch` — 20 controls, 120 probes, 0 findings.
- `evidence:a11y` — all behaviour checks pass.

### Deliberately not claimed
- Screen-reader (NVDA/VoiceOver) and physical-device (iOS/Android) behaviour — unrecorded,
  stated in every evidence report.
- Home structural redesign — deferred until moderated task testing exists.
- Hidden-surface lifecycle, URL/history policy, persistence/guest/real-model evidence —
  unchanged scope, still open in the DoD ledger.

## [0.4.0] — Workspace overhaul: mobile-first navigation and interaction model

The workspace rebuilt as a place rather than two desktop panes that shrink. The
design brief named jug.ag as the reference; the site could not be inspected from this
environment (DNS, converter, archive all fail — see `docs/workspace-overhaul-notes.md`),
so the design grounds itself in the brief's principles and the v0.3 design language.
Full record: `docs/workspace-overhaul-report.md`.

### Added
- **Bottom navigation** (`src/ui/workspace-nav.tsx`): Agent · Preview · Files · Tools in
  the thumb zone, 48 px rows, pressed-button semantics with `aria-controls`, the
  preview-ready dot, the safe area spent inside the bar.
- **Workspace drawer** (`src/ui/workspace-drawer.tsx`): the hamburger's full map —
  workspace destinations, project context, app destinations, theme.
- **Bottom-sheet primitive** (`src/ui/components/sheet.tsx`): modal dialog semantics,
  focus management, Escape / backdrop / close-button dismissal, safe areas, portal past
  the shell's clipping. One implementation for the drawer, the overflow sheet and the
  project sheet.
- **Tools launcher screen** (`src/ui/tools-menu.tsx`): named, described rows with their
  facts — change count, build verdict word, health dot — opening the same mounted panes.
- **Project selector** (`src/ui/project-selector.tsx`): the header names the current
  project and switches without leaving the workspace; popover at tablet widths and up,
  bottom sheet below; CRUD stays on Projects.
- **Overflow sheet**: Settings · Reload preview · Switch appearance — the utilities a
  compact mobile header cannot carry, and only when they can act.
- **Terminal and Files stages**: `?pane=files` / `?pane=terminal`; the terminal stage
  shows the shell full height without moving it in the DOM (the live pty survives).
- **Visual QA harness** (`scripts/workspace-overhaul-visualqa.ts`, `bun run
  evidence:workspace-overhaul`): the nine viewport classes the brief names, interaction
  states included, screenshots + layout audit into `artifacts/workspace-overhaul/`.

### Changed
- The phone's stage switcher (top strip) is replaced by the bottom bar; the stage
  vocabulary is now `agent | preview | files | terminal | tools` (`src/ui/stage.ts`).
- The workspace header is a compact top app bar on a phone (hamburger · project · status
  · diagnostics · ellipsis) and keeps the desktop composition at `lg` and up.
- The agent pane carries named regions (`data-region="chat"` / `data-region="terminal"`):
  on a phone each stage shows one at full height; on a laptop both show, as before.
- The desktop split measures the agent pane against the room the columns leave when the
  inspector is open (no more 150 px preview strip at 1024 px).
- The settled status chip carries the touch floor (`max-lg:min-h-9 max-lg:px-3.5` +
  `tap-target`); the app switcher strip spends the notch's inset; toasts drop below both
  mobile bars.

### Fixed
- `acceptance:mobile` / `acceptance:ui` updated for the IA remediation's canonical
  destinations (boot facts live on System Status; desktop navigation is the sidebar at
  1440 px) and for the disabled-control centre probe — three latent failures the
  remediation left behind.
- The Tools/Files stages re-show their panes explicitly; the files stage no longer opens
  to an empty pane.

## [0.3.0] — Complete product UI/UX overhaul (Scrolltide design language)

The full product overhaul documented in `prds/03-scrolltide-overhaul-prd.md` and
`docs/design-language.md`, built on the Scrolltide AI Studio skill's measured house
style. The IA remediation's destinations, state ownership and notification rules are
unchanged; the skin, the type and the discovery experience are new.

### Added
- **The discovery experience** (`src/ui/discovery/`, `src/ui/landing.tsx`): Home is
  now a scroll-driven product page — hero with the real composer, a pinned assembly
  stage where the studio assembles itself (terminal, agent, files, preview, drawn
  from the design tokens), a quiet features section, a pinned drawn pipeline
  (prompt → agent → build → preview, inked as you scroll with a rider and a step
  counter), the functional templates and recent projects, and a closing band with a
  fitted `LARPABLE` wordmark whose CTA walks back to the composer.
- **The scroll engine** (`src/ui/discovery/scroll-engine.ts`, `scroll-math.ts`): one
  rAF loop for the whole page, beats as windows of progress, `pinProgress` measured
  against the app's inner scroll container, drive-guards for hidden surfaces. No
  scroll library added — the deliberate, documented deviation from the skill default.
- **Design tokens** (`src/ui/globals.css`): tinted-ink dark ground / warm-paper light
  ground, one signal-cyan accent, `--radius-card/--radius-stage`, the four house
  easing curves, and the product-wide type roles `.d-display`, `.d-serif`,
  `.d-eyebrow`, `.d-readout`.
- **Three type families** (`index.html`): Fraunces (display + the italic serif word),
  Inter (text and UI), JetBrains Mono (readouts), with metric-neighbour fallbacks.
- **Reveal system** (`src/ui/discovery/hooks.ts`): once-only `[data-reveal]`
  entrances keyed on the `js` class `index.html` sets, so content is visible without
  JavaScript; jsdom-safe observers; the Newton-step wordmark fit.
- **Checkpoint verification** (`scripts/discovery-scrollshot.mjs`): the Scrolltide
  skill's scrollshot discipline adapted to the inner scroll container — desktop,
  mobile and reduced-motion passes, sideways/font/ground/error probes, hash-compared
  checkpoints.
- **The overhaul PRD** (`prds/03-scrolltide-overhaul-prd.md`) and the design-language
  reference (`docs/design-language.md`).

### Changed
- **Every surface wears the new language**: page titles in the display face, pill
  buttons (`src/ui/components/button.tsx`, the composer's submit), house-radius cards
  (`project-card.tsx`, `template-gallery.tsx`), the sidebar wordmark set in Fraunces
  over one solid accent mark (the gradient mark is gone).
- **The hero composer, suggestions and environment note** live in the discovery hero;
  their testids and behaviour are the ones the tests and App have always wired.
- **"Browse templates" actually scrolls now**: the sidebar entry and command target
  `id="templates"`, which exists on Home (the previous id matched no element).

### Unchanged, on purpose
- The five surfaces and their one-destination-each rules; the notification matrix;
  the mobile Tools stage; the touch-target system; the workspace's native pane
  scrolling (no scroll theatre in the tool); every state hook and the execution
  architecture behind them.

## [0.2.0] — UI/UX information-architecture remediation

The duplication-elimination pass (documented in `docs/ui-information-architecture.md`):
one canonical destination for projects, settings and diagnostics; one status verdict; one
toast per event; a mobile Tools stage. No execution architecture changed.

### Added
- **Projects surface** (`src/ui/projects-page.tsx`): the canonical project directory —
  search, grid/list views, the manager's own open/rename/delete, empty and unavailable
  states. The landing page keeps a curated recent section with a *View all projects*
  hand-off; the sidebar's recent rows gain an *All projects* link.
- **System Status surface** (`src/ui/system-status.tsx`): the status facts render exactly
  once, with the overall verdict, browser requirements, the Linux image line and the
  machine's boot / self-test / shutdown controls in one place.
- **Overall health verdict** (`src/ui/status-summary.ts`): a pure derivation consumed by
  the workspace's compact chip (`src/ui/workspace-status.tsx`, which also subsumes the old
  boot indicator, keeping its testids) and by System Status's summary.
- **Settings sections and deep links** (`src/ui/surface.ts`): `?surface=settings` accepts
  `&section=general|ai|preview|advanced`; sections carry DOM ids and an arrival highlight.
- **Mobile Tools stage** (`src/ui/stage.ts`, `globals.css`): a third switcher stage that
  shows the inspector (Files / Changes) and the build panel on a phone, without remounting
  them.
- **Build history in the build panel** (`src/ui/bottom-panel.tsx`): the manager's session
  history, oldest first, beside the live status and record.
- **Overflow menu on project cards** (`src/ui/project-card.tsx`): rename and delete move
  out of permanent per-card icon buttons; the two-press delete confirmation stays.
- `src/ui/project-time.ts` — the shared project-time and save-state wording, extracted
  from the retired switcher component.

### Changed
- **The workspace cog navigates** to Settings (AI section highlighted) instead of
  rendering a second copy of the provider and preview forms.
- **The debug popover is a summary**: environment sentence, support verdict, requirements
  and an *Open System Status* link; the status-facts list and the machine controls moved
  to System Status.
- **The inspector has two tabs** (Files, Changes); the Environment and Diagnostics tabs
  are gone. Stored preferences with the retired tab values read as `files`.
- **The bottom panel is build-only** (label, record, history, collapse); its Diagnostics
  tab is gone.
- **The Settings page lost its Environment section** — machine health is a fact with its
  own destination, linked from the page.
- **The command palette** gained Projects, System Status, AI/Preview settings, Changes and
  Build-output commands; the environment command now opens System Status.
- **Deletion announces itself**: removing a project raises one green toast; every list
  reflects the result from the same store.
- Acceptance scripts updated to the new destinations: the boot helper reaches the machine
  controls via System Status (`scripts/lib/boot.ts`), and the UI acceptance reads the
  status facts and settings on their canonical surfaces.

### Removed
- `src/ui/boot-indicator.tsx` (subsumed by the workspace status chip).
- `src/ui/project-switcher.tsx` and its test (a project list no surface mounted; its
  helpers live in `src/ui/project-time.ts`).
- The inspector's Environment/Diagnostics tabs, the bottom panel's Diagnostics tab, the
  workspace cog's settings popover, and the Settings page's Environment section — each a
  second rendering of something one surface now owns.

## [Unreleased]

### Fixed — a dead runtime kept reporting its processes as running (PRD 08 §10)

- When the guest runtime went away, every process this app had started stayed marked "Running",
  with a Stop button for a shell in a runtime that no longer existed. §10 asks to reconcile
  displayed state on reconnection and forbids promising persistence across a restart; since the
  adapter exposes no way to ask which processes survived, the honest reconciliation is to stop
  claiming they run. Running rows become **Lost** — not "Exited" (nobody observed how it ended, and
  it may well have succeeded), not "Failed" (nothing here failed). Observed history is left exactly
  as it was, and nothing is fabricated: `exitCode` stays null.
- The trigger is the *transition* out of `ready` (`src/ui/runtime-transition.ts`), not "is not
  ready", so a page that is still booting does not relabel the previous session's finished work.

### Security — a preview page could put words in the agent's mouth (PRD 07 §9.1)

- `browser_snapshot` returns the page's title and outline, and the preview is user-built HTML: that
  text is the *page* talking to the model, not the app. It is now fenced with a marker and labelled
  as page-authored, so a heading reading "ignore your previous instructions" is at least
  distinguishable from the tool's own words. The marker is neutralised inside page text, so a page
  containing it cannot close the fence early — verified against strings read out of a real
  same-origin frame, not invented ones. The fence does not make a model safe; it makes provenance
  unmistakable.

### Added — insert Explorer paths at the terminal prompt (PRD 08 §8)

- The Explorer's context menu can put the selected paths at the active terminal prompt instead of
  the clipboard, so there is nothing to paste and nothing lost when the browser refuses clipboard
  access. Paths are quoted for a POSIX shell (`src/ui/terminal-insert.ts`): a name with a space,
  `$`, a backtick or a quote stays one word rather than becoming several arguments or an expansion.
  A path needing no quoting is emitted verbatim, and nothing is executed — the newline is opt-in,
  because a stray Enter would submit whatever the user had already half-typed. Paths are made
  absolute first, since the shell's directory is wherever the user left it.

### Added — the Explorer follows the terminal (PRD 08 §8)

- A file created by a command in the terminal appears in the Explorer without a manual refresh.
  The trigger is a command's output going quiet (`src/ui/terminal-activity.ts`): nothing at this
  layer knows what ran, since the pty is a byte stream and `ls` and `rm -rf src` are identical from
  there, so "quiet after real output" is the only honest signal. A build printing thousands of
  chunks reconciles once, when it stops, and the echo of typing at the prompt does not reconcile at
  all. `App.tsx` reconciles immediately instead of waiting for the five-second timer, and the
  watcher is stopped with the pty so a timer cannot fire on behalf of a shell that is gone.

### Added — the agent can use the preview, and the user keeps control (PRD 07 §9.1 / §9.3)

- **Mutating browser tools**: `browser_click`, `browser_type` and `browser_navigate`, alongside the
  read-only `browser_snapshot`. Elements are named by CSS selector or by the role and name a
  snapshot reported; an ambiguous target is refused rather than acted on, and navigation is limited
  to same-app paths.
- **Interaction arbitration** (`src/ui/tab-arbiter.ts`): the preview tab starts on the user's side
  and the agent may only act once they hand it over. The moment the user touches the page the
  agent's claim is void — including part-way through an action, which is then reported as abandoned
  rather than as a success. A visible strip in the preview says who holds the tab and why, with one
  button to hand over or take back.

### Added — terminal shells in the process manager (PRD 08 §6)

- A shell opened in a terminal tab now appears in the Processes panel and in the Tools badge, beside
  the agent's own commands, and can be ended from either place (`ProcessRegistry.track`,
  `src/ui/terminal-process.ts`). The row is labelled from facts — `Shell 1 · shell in /workspace` —
  and is retired when its tab closes, its shell exits or the pane unmounts, so the panel never lists
  a process nobody can see. `pid` stays unavailable and the panel says so: the adapter does not
  report one, and inventing one would be worse than the gap.

### Added — search within the terminal's output (PRD 08 §5.1)

- A search bar in the terminal pane: toggle it open, type, and matches highlight as you type
  (`@xterm/addon-search`). Case-sensitivity toggle, previous/next stepping, and a live count
  (`src/ui/terminal-search.ts` for the rules). An empty query **clears** the highlights rather than
  searching — handed `""` the addon matches everywhere, which paints the entire scrollback and
  makes the log unreadable. Closing the bar always clears the highlights, and the query is kept for
  when you reopen it on the same word. The count is computed from the pane's transcript mirror, so
  it reports how many matches *exist* rather than how many are in the viewport.

### Added — restart a terminal (PRD 08 §5.2)

- **Restart** in the tab strip: ends that tab's shell and starts a fresh one *in the same tab*, keeping its
  position and its name (`src/ui/terminal-tabs.ts` `restartTab`, plus a `RotateCcw` button per tab). Implemented
  as a monotonic `generation` on the tab that the pty effect depends on, so a restart cannot be confused with the
  initial mount, and it never touches the other tabs' shells. The restarted tab's connection status and reported
  directory are cleared rather than carried over — the old connection says nothing about the new process.

### Added — the terminal follows the shell's working directory (PRD 08 §5.3)

- **Live directory, from the shell itself.** The pane used to show the directory it *opened* in and nothing
  more. It now shows where the shell actually is, reported by the shell through the standard OSC 7 escape
  (`ESC ] 7 ; file://host/path BEL`): `src/env/shell.ts` sets `PROMPT_COMMAND` on every shell it starts, and
  `src/ports/terminal-cwd.ts` parses the reports. §5.3 forbids the shortcut — "must not maintain a fake working
  directory disconnected from the actual shell" — so nothing parses the user's `cd`; before the first report the
  pane shows the starting directory, which is a fact, and keeps it if a shell never reports at all.
- **Open the current directory in the Explorer.** The directory in the header is a button, wired to the same
  `revealDirectory` intent the Processes panel uses, so it opens where the shell is rather than where the pane
  started.
- Reports are percent-decoded without throwing (a directory named `100%` still shows), and an escape split
  across two reads is carried into the next one — otherwise the display lags one `cd` behind for ever.

### Added — the terminal's text size, and renameable tabs (PRD 08 §5.1–5.2)

- **Text size**: five sizes (11, 12, 12.5, 14, 16 px), chosen in **Settings → Editor** or stepped
  from the pane's own `A−`/`A+` header (`src/ui/terminal-preferences.ts`). Stored per browser
  rather than per project, and applied to a *running* shell through `setFontSize` — re-running the
  shell effect would close the pty, so a font-size click would kill a running build. Nothing is
  trusted from storage: a hand-edited value snaps to an offered size, and the steppers disable at
  the ends rather than wrapping.
- **Tab rename**: double-click a label to edit, Enter commits, Escape reverts. A name that
  normalizes to nothing keeps the old label rather than leaving an unlabelled tab; long names are
  cut rather than refused, because a commit button that appears broken is worse than a short label.
- **A flaky harness fixed honestly**: `mountPanel` slept a fixed 250 ms, but the *first* mount in
  a file pays for xterm's dynamic imports, so the shell had not opened and the test saw zero
  Terminals. It now waits for the observable outcome (the shell reporting itself connected) rather
  than a duration — 4/4 consecutive runs green. Both behaviours were mutation-checked: hardcoding
  the font size fails 4 tests, dropping the blank-name guard fails 5.

### Added — the agent can look at the page it built (PRD 07 §9.1)

- **`browser_snapshot`** (`src/agent/tools/browser.ts`): reports the preview's URL, title,
  viewport, and an outline of its landmarks, headings and form controls — enough for an agent to
  check that what it wrote actually rendered. Read-only, and offered only when the app has a frame
  to read.
- **The read-only limit is deliberate.** Every other §9.1 tool either mutates the page (click,
  type, navigate) or needs instrumentation this codebase does not have yet (console and network
  capture; `src/gateway/html-inject.ts` is the only injection point). §9.3 also forbids taking
  over a tab the user is using. Reading raises no ownership question, so it ships first.
- **No message channel was needed.** The preview frame is same-origin — which is what already lets
  the browser chrome read its `location` and `title` — so `src/ui/browser-port.ts` reads the same
  document, through `PreviewPane.onFrameReady` (the *active* tab's frame, never a background one).
  The document is guest-authored, so the outline is bounded (60 lines, 120 chars, 200 controls)
  and every read is guarded: a cross-origin or unloaded frame reports "nothing to look at"
  instead of throwing, which is what keeps it working if the deferred separate preview origin
  lands.
- Verified: 18 tests in `tests/browser-tools.test.ts`; 76 passing across the affected suites;
  typecheck clean; two guards mutation-checked (`about:blank` and the outline bound); and the
  selectors confirmed against a real Chromium DOM rather than assumed.

### Added — the process manager (PRD 08 §6)

- **Tools → Processes** (`src/ui/processes-panel.tsx`): every command the agent ran, still
  running or finished, with its kind (Server / Build / Install / Test / Command), its state and
  exit code, how long it took, the command line, and — on demand — the output tail, the
  truncation warning and any spawn error.
- **Stop asks first** (§6.3, "destructive actions require confirmation where appropriate"): the
  first press asks, the second terminates. The label the row shows comes from the record's own
  `state`, never from the click, so the panel does not claim a process died before the backend
  agrees. It never invents a PID, port or memory figure — §6.2 allows those "only when the
  backend can reliably provide them", and the detail says so instead.
- **A latent bug fixed on the way**: `useAgentChat` built a *new* `ProcessRegistry` inside both
  of its `useMemo`s, so every re-render forgot every command the previous render had started —
  `get_process_output` could not see a process it had been told about one render earlier. One
  registry now lives in a ref for the conversation's lifetime, and is exposed on the control so
  the panel lists the same one the tools run against.
- **Copy command** (§6.3) and **Open the working directory** (§6.3, §8): the latter is offered
  only for a record whose `cwd` the backend actually knows. `ProcessInfo` never recorded one —
  `start` accepted a `cwd` and passed it to the runner but dropped it — so it now keeps it, and
  an unknown directory shows no button rather than a button that cannot work.
- **`ProcessInfo.source`** (§6.2): who started the command, recorded per process rather than
  assumed when rendering, and shown on every row — "Agent" beside "Server" is the distinction
  §6.1 asks the list to make at a glance. It is `"agent"` today, honestly: the registry is the
  agent's. The field is the seam for terminal-started commands, which are the real remaining half
  of §6.
- Verified: 20 new tests (`tests/processes-panel.test.tsx`), 39 passing across the touched
  suites, `bun run typecheck` clean, and a real Chromium walk (390×844: nav → Tools → Processes
  → list, no page errors).

### Changed — one boot toast instead of a running commentary

- **The boot's toasts are now a single, short sentence.** `src/ui/notifications.ts` used to
  build the machine toast from the kernel's current stage, so starting Larpable read
  "Starting the Linux machine: boot: Booting debian: compile", then "…: compiled", then
  "…: worker", "…: download", "…: start", "shell: Verifying shell execution", and so on — each
  one a new blue toast replacing the last. The toast is now `Preparing systems…`
  (`BOOTING_MESSAGE`) for the whole boot, from first stage to the green "Linux is ready.". The
  stage words are unchanged in the debug popover, where the details belong. Tests:
  `tests/notifications.test.ts`, `tests/notification-dedup.test.tsx`, `tests/toast.test.ts`.

### Verified — the header really is transparent

- **No header bar paints a background, anywhere.** The shell header and the workspace's own
  header both carry no background utility, so the page shows through them. This was already
  true; it is now pinned by `tests/chrome-polish.test.tsx` (and was mutation-checked: adding
  `bg-background` to the header fails it). Cross-checked in Chromium at 390×844 and 1440×900,
  dark and light, across all five surfaces.

### Added — Editor settings, and two lines removed

- **Settings → Editor** (`src/ui/settings-page.tsx`, `src/ui/editor-preferences.ts`): the
  workspace code editor's appearance is the user's. Eight font sizes, three themes
  (*Follow app*, *Light*, *Dark*), three tab widths, and switches for syntax highlighting,
  line numbers and the active-line band, with a live sample. Preferences live in their own
  key, `larpable.editor-preferences.v1`, validated field by field on read and never
  throwing — the same two rules `preferences.ts` keeps. *Follow app* reads
  `<html class="dark">` through a subscription, so the editor repaints when the app theme
  changes and not one render later; a pinned theme is an extension, so the app theme cannot
  sway it. The iOS rule still outranks the preference: below `lg` and on a coarse pointer
  the editor stays 16 px, because iOS zooms into editable text under that size. The tab
  width sets `indentUnit` as well as `EditorState.tabSize`, so Tab indents by the chosen
  width rather than only rendering it.
- **The landing header has no bottom rule** (`globals.css`): on Home the header is only the
  wordmark and the sidebar toggle, and the divider drew an edge the page does not have. Every
  other surface keeps it, and header height is unchanged.
- **The agent's status row has no bottom rule**, and while a run is live its words move: a
  background-position sweep plus three travelling dots, so a still line is never mistaken for
  a stalled UI. Both stop when the run finishes, only compositor-cheap properties animate, and
  a reduced-motion user gets still, fully-inked text.

### Fixed — what the reviews of that work found

- **The status animation is stopped under reduced motion, not only hidden** (`globals.css`):
  `background: none` removed the gradient the sweep animates, but the keyframe loop kept
  running for the whole turn, repainting a gradient that was no longer there.
- **A live status longer than the row now ends in an ellipsis** instead of being clipped
  mid-glyph: `text-overflow` does not apply to a flex container, so the sweep span carries
  `min-width: 0` and does the truncating itself.
- **The words survive Windows High Contrast** (`@media (forced-colors: active)`): forced
  colours remove `background-image`, which would have left `background-clip: text` painting
  nothing while `-webkit-text-fill-color: transparent` still applied — invisible text.
- **The Editor sample is drawn in the theme it previews**, resolving *Follow app* against
  the app theme, so pressing *Dark* no longer previews a light panel.
- **Each Editor switch names its hint** as well as its label (`aria-label` replaces the
  label's own content, so the hint was previously announced nowhere); the row keeps the
  `focus-within` ring that makes keyboard focus visible, as the tool switches already did.
- **The status row keeps a little more room beneath it** now that the rule is gone, so
  spacing rather than a divider separates it from the transcript.

### Added — UI transformation (`prds/02-ui-transformation-prd.md`)

The application now has three surfaces — a landing page, a project workspace and a
settings page — organised by a shell with a collapsible sidebar, all kept mounted so
switching never interrupts a run. The execution architecture (unkernel, agent, tools,
build manager, preview, terminal, projects) is unchanged; every existing test stayed
green through the transformation.

- **Landing page** (`src/ui/landing.tsx`): welcome heading, hero prompt composer
  (Enter to create, Shift+Enter for a newline), suggested prompts that fill without
  submitting, a data-driven template gallery whose entries map to the real scaffolds
  (`src/ui/templates.ts`), and recent project cards with open, rename and
  confirm-to-delete. Project names are derived from the prompt and de-duplicated
  (`src/ui/project-naming.ts`); creation hands the prompt to the agent the moment the
  machine is ready, and leaves it in the composer, visibly, when it is not.
- **Workspace additions** (`src/ui/dashboard.tsx`): an inspector column — Files (the
  guest filesystem via `useWorkspaceFiles`, with a read-only viewer that states what it
  will not render), Changes (derived from the agent's own tool records, never from the
  assistant's prose), Environment and Diagnostics — plus a bottom panel with the build's
  own record and the same diagnostics. Three layout presets (*Preview focus*, *Balanced*,
  *Developer*) move the split, the inspector and the panel together
  (`src/ui/workspace-presets.ts`), and the header gains an inspector toggle.
- **Chat** (`src/ui/chat-panel.tsx`): replies render as markdown through a data-only
  parser and React renderer (`src/ui/markdown.ts`, `markdown-view.tsx` — no HTML sink,
  §13.3), and a live activity timeline folds the transcript's tool calls into human
  lines ("Updated 3 files", "Building the site") while every call stays openable in the
  transcript (`src/ui/agent-activity.ts`).
- **Settings page** (`src/ui/settings-page.tsx`): theme and layout, the existing
  provider panel and preview fields (extracted into the shared `PreviewSettingsFields`),
  the environment body, and an advanced section whose security note states the preview's
  localStorage/origin limitation as still open (§13.3).
- **Command palette and shortcuts** (`src/ui/command-palette.tsx`,
  `src/ui/use-shortcuts.ts`): `Ctrl/Cmd+K` (and `Shift+P`) opens the palette over the
  real actions only — navigation, new project, templates, sidebar/inspector/bottom-panel
  toggles, layout presets, theme, preview reload; `Ctrl/Cmd+B` and `Ctrl/Cmd+J` toggle
  the sidebar and the bottom panel.
- **Preferences** (`src/ui/preferences.ts`): theme (dark default), sidebar, preset,
  inspector tab and visibility, bottom panel — one validated storage key, with a
  pre-paint script in `index.html` so the first render already has the right palette.
- **App shell and sidebar** (`src/ui/app-shell.tsx`, `app-sidebar.tsx`): expanded and
  collapsed modes with tooltips when collapsed, recent projects, the theme toggle and
  the help link; on a phone the sidebar is replaced by a surface switcher strip.
- **Docs**: `docs/ui-redesign.md` (surfaces, state ownership, deviations, evidence) and
  `prds/02-ui-transformation-prd.md` (the requirements this work implements).

### Changed

- The app opens on the landing surface; `?surface=` joins `?pane=` as a deep link
  (`src/ui/surface.ts`).
- The acceptance scripts were brought to the new surfaces: `acceptance:ui` asserts the
  landing first and navigates like a person, works with autoboot (pressing the boot
  button only when a press can do something), and scopes the provider check to the
  workspace popover now that the same panel also lives on the settings page;
  `acceptance:preview` and `acceptance:mobile` navigate surfaces the same way, and the
  mobile run seeds the demo provider it was already asserting against.
- The terminal tab's close control is 24 px, meeting the inline floor it already claimed
  (`src/ui/terminal-panel.tsx`).
- On a phone the toast stack drops below the surface switcher, so transient messages
  never cover the primary navigation (`globals.css`).
- `docs/evidence/ui-acceptance.txt` and `docs/preview-browser-report.md` were
  regenerated by this tree's runs: UI acceptance 27/27 (now including the landing
  surface), preview acceptance 19/19, mobile 40 passed / 6 failed with the failures
  decomposed in `docs/ui-redesign.md`.

### Added

- Repository scaffolding: strict TypeScript, React 18 + Vite application shell, Vitest
  runner, and `bun` scripts for dev, build, typecheck and test.
- Browser capability detection (`src/env/support.ts`) for the two things unkernel
  cannot run without — WebAssembly JSPI and cross-origin isolation — surfaced in the UI
  with actionable messages instead of a failed boot.
- Environment status model (`src/env/status.ts`) with the PRD §5.3 lifecycle, used by
  the shell's status bar so the UI never claims more than the environment manager knows.
- Cross-origin isolation headers for `dev`, `preview` and production (`netlify.toml`),
  including cache policy for hashed assets and the pinned Linux images.

- **The machine.** unkernel boots in a Web Worker from the Debian 13 image served from this
  origin, with an IndexedDB data disk (the root overlay survives a reload) and guest
  networking through a Wisp proxy. The kernel is lazily imported, so the 10.2 MB WebAssembly
  binary and its 533 kB loader are not in the entry bundle.
- **The environment contract.** `ExecutionEnvironment` (`src/env/execution.ts`) with one
  unkernel adapter: a `ready`-gated state machine, streamed output, a per-command time budget
  (`VITE_COMMAND_TIMEOUT_MS`), `SIGKILL` cancellation, an 8 MiB per-stream output cap, and
  typed errors for timeout, cancellation, not-ready and paths outside the workspace.
- **Guest toolchain.** Runtime detection (Bun when it works, Node + npm otherwise) with a
  first-use `node` shim that is warmed once, retried once, and cached in `~/.local` on the
  persistent disk — measured at 51.8 s cold and 15.8 s on the next boot.
- **Builds.** Scaffolding (React+TS, vanilla, Vue, Svelte), in-guest install and production
  build, real output-directory resolution, build ids, and classified failures
  (`missing-script`, `missing-dependency`, `compile`, `network`, `permission`, `timeout`,
  `out-of-memory`, `unknown`) that quote the guest's own log lines.
- **`netlify.toml`.** Generated from inspected project facts, kept current, and validated —
  including a cross-product test over every framework × package-manager pair.
- **Preview.** A guest HTTP server behind a host proxy, build-id routing that cannot serve a
  stale build, a service worker at `/__preview__/`, and a sandboxed iframe. The pane is
  dressed as a browser: a tab strip naming the build, back/forward, a read-only address bar
  that follows the frame's own navigation, reload, and a device toolbar — with disabled
  arrows that are genuinely disabled and no invented history.
- **Agent.** OpenAI-compatible, Anthropic, mock and demo providers; a tool-calling loop with
  multi-call turns, streamed text, cancellation, an iteration limit and build-claim checking;
  filesystem, shell, build, preview, project and Netlify tools with validated arguments; and
  a system prompt that encodes the create/modify/recover procedures.
- **UI.** Split agent/preview layout, streaming chat with inspectable tool rows, build strip
  with cancel, live environment panel, terminal with tabs, sticky modifiers and
  selection-accurate clipboard actions, settings for provider/model/key, and a status bar
  driven by real state.
- **Projects.** IndexedDB-backed project store and manager: create, open, rename, delete,
  session restore, rule-based Netlify config, per-project workspace roots.
- **A second provider path.** A "Default" option that talks to OpenRouter's free models
  through this app's own `/api/openrouter` proxy, so a deployment can supply the key
  server-side. The key is deliberately not `VITE_`-prefixed, never enters the bundle, and is
  never logged.
- **`install_dependencies`, and it runs Bun only.** The install is a tool again, for the
  reason it was removed: a model that sends `npm install` through `execute_command` and never
  reads the log can go on to "fix" a build that failed because `node_modules/` was empty. The
  tool makes one claim checkable — *installed, or here is the guest's own error* — and it
  never substitutes a package manager: on a machine whose runtime detection chose npm it
  refuses before running anything, and when `bun` itself is missing it returns the guest's 127
  instead of re-running with npm. `BuildManager` gained `packageManager`/`fallbackToNpm`
  (default off, so the tool's "Bun only" is the manager's default rather than a tool's private
  convention), and the pane's manager now prefers Bun because that is what the supported guest
  was measured to run (`docs/performance.md`).

### Changed

- **The machine boots with the page.** Opening Larpable no longer leaves an idle guest behind an
  instruction: `useAutoBoot` (`src/ui/use-autoboot.ts`) calls the environment's boot action once
  per mount, and a spinner appears beside the wordmark while it runs, driven by the
  environment's own status and stage rather than a timer. The rules are pure functions
  (`src/ui/autoboot.ts`): never on a browser the support probe rejected, never a second attempt
  (React 18 `StrictMode` mounts twice), never a restart of a machine that failed or was shut
  down, and no spinner left turning over a failure — an `error` shows the machine's own message
  and a retry. `boot()` also had to learn to tear a half-built machine down: it used to return
  early while the failed adapter was still in its ref, which made that retry a no-op. Measured in
  Chromium at 390 × 844 with no click: 11/11 checks, spinner named `Starting Linux` and animating,
  page load to `Ready` in 15.2 s (the app's own boot: 9.8 s), one image read with no range
  requested twice, `scrollWidth - clientWidth` 0, and `?simulateSupport=no-jspi` boots nothing —
  see `docs/autoboot.md` and `docs/evidence/autoboot-*.png`.
- **The provider settings are a popover, not a band.** The cog beside the Agent heading now
  opens a labelled dialog anchored to itself (`src/ui/components/popover.tsx`), carrying the
  same provider buttons, model field, key field and reset — so configuring the provider no
  longer pushes the prompt box down, which on a 360 px phone it always did. It starts closed,
  closes on Escape (returning focus to the cog) and on a press outside, and moves focus into
  the surface on open; the trigger's name stays "Provider settings" in both states and
  `aria-expanded` carries the state instead. The rules are pure functions
  (`src/ui/popover.ts`) asserted by `tests/popover.test.ts`; the markup by `tests/app.test.tsx`
  and `tests/settings-panel.test.tsx`; and the real events by `bun run acceptance:popover`,
  which measures them in Chromium at 390 × 844 (measured: 9/9 checks, surface 352 px wide
  inside a 390 px viewport, dialog right edge equal to the cog's, `scrollWidth - clientWidth` =
  0) and writes `docs/evidence/provider-popover-390.png` — see `docs/provider-popover.md`.
- **The debug information is one popover, and the status bar moved into it.** The six facts that
  ran as a band under the header (Linux, runtime, project, build, Netlify, preview) and the
  browser report that ran as a sheet under it are now a single labelled dialog behind the `d`
  beside the wordmark — `Popover`, so Escape, a press outside, focus in on open and focus back
  to the trigger come from the component that already did them for the provider settings. The
  body is shorter as well: the three requirement rows are one line (`3/3 met`, plus the problems
  and their browser-version advice only when something is missing, with every check still named
  in the line's tooltip and the dot's accessible name), the Linux image is one line, and the
  environment card is `compact` — it keeps the Boot / self-test / Shut down controls it owns and
  drops its title and description. Nothing is painted twice: there is exactly one
  `status-facts` list on the page. Measured in Chromium at 390 × 844 (`bun run acceptance:debug`):
  15/15 checks, six facts read inside the surface (`Linux=Ready | Runtime=node (guest shim) |
  Project=/workspace | Build=none | Netlify=not validated | Preview=none`), popover 352 px wide
  at `x=38..390`, `scrollWidth - clientWidth` 0 for the surface and the page, Escape closes it
  and returns focus to the `d`, a press outside closes it, and the same surface opens at 1440 px
  — see `docs/debug-popover.md` and `docs/evidence/debug-popover-390.png`.
- **Controls are pictograms, not sentences.** Every button in the chat box, the environment
  card, the build strip, the preview toolbar, the browser chrome, the settings panel and the
  terminal is now a lucide icon whose colour states what kind of action it is — green to run,
  red to stop or destroy, grey when it is secondary, plain foreground when it only moves you —
  through one `IconButton` (`src/ui/components/icon-button.tsx`) that cannot be built without
  an accessible name. The words are unpainted, not deleted: `aria-label` is the name and
  `title` is the tooltip, so a screen reader announces "Install & build" and a mouse user reads
  the same sentence on hover. The 32 px hit target, the visible focus ring and the
  name/tooltip pairing are asserted by `tests/icon-buttons.test.tsx`, which sweeps every button
  on thirteen rendered states and fails on an empty name; `scripts/icon-buttons-evidence.ts`
  repeats the audit against the running page in Chromium (measured: 33 buttons, 20 icon-only,
  0 unnamed, 0 untitled, 0 below the floor at 1440 px and at 390 px) and writes
  `docs/evidence/icon-buttons-desktop.png` / `-mobile.png`.
- The dev and preview servers bind to `127.0.0.1` by default; exposing them requires an
  explicit `LARPABLE_DEV_HOST`, because a Vite dev server can execute code. Permissive
  `Host` headers and CORS follow the same opt-in.
- The preview iframe's sandbox includes `allow-same-origin`, because a service worker cannot
  serve an opaque-origin frame — measured, with the consequence (the frame shares this
  origin's storage) documented in `docs/security.md` rather than glossed over.
- Guest images are pinned to the installed unkernel release and fetched by
  `bun run fetch:distros`; the runtime decisions that used to say "Alpine" now name the image
  they were measured on.
- **A published build no longer wears a green `worker` badge.** It appeared the moment the preview
  worker took a build — the *normal* outcome, painted in the colour `docs/toast.md` reserves for
  news, and it repeated the debug popover's `Preview` segment. The badge and the toolbar row that
  held it are gone (`src/ui/preview-pane.tsx`), so the row is absent rather than empty; the
  guest's amber `guest` badge stays, because a fallback is the case a debugging user needs, and
  the app preview keeps its own. The controller's answer is still machine-readable as
  `data-served` on the pane, which is what `scripts/preview-browser-acceptance.ts` reads for its
  "the preview worker holds the build" check. Asserted by `tests/preview-pane.test.tsx` and
  `tests/preview-chrome.test.tsx`.
- **An empty preview pane says so, and points at the hammer.** The pane used to be chrome and
  nothing else before the first build, which was a dead end for a first-time user (user request:
  *"when there is no preview show that there is no preview and a hint to click on the Hammer
  button"*). `PreviewPanel` now renders a placeholder for the idle state — "No preview yet." under
  a hammer glyph — and `PreviewPane` passes the hint that names the control, because that is the
  file that renders it: absent a build control the copy says only that a build has to be published,
  so the placeholder never names a button that is not on screen. Asserted by
  `tests/preview-frame.test.tsx` and `tests/preview-pane.test.tsx`.
- **The terminal's connection dot moved into the debug popover.** The panel's header painted one
  green `StatusDot` for "the shell is attached" (user request: *"remove the green dot from the
  terminal panel and move its information into the debug popover"*) — a fact only visible while the
  terminal was on screen, in the near-black palette of that strip. It is a seventh status segment
  (`Terminal`: `no shell` / `connecting` / `connected` / `exited` / `failed`, with how many shells
  are open and the guest's own error) fed from a callback the panel makes when its active tab
  changes, so the fact outlives the pane. The rule is unchanged and still asserted: green only when
  the shell is actually attached (`tests/status-bar.test.ts`, `tests/status-dot.test.tsx`).
- **Two placeholder texts got smaller.** The agent pane's empty-transcript hint is 12 px rather than
  13 px, so it reads as chrome beside the conversation instead of as the first message (user
  request: *"the placeholder text in the agent tab can be smaller"*); the same copy under the
  offline agent pane follows it. **And the `Shell N` tab lost its block padding**: it took
  `TOUCH_TARGET_BLOCK` — 36 px of ink for a 15 px line — so a two-tab strip stood 40 px high (user
  request: *"the Shell <N> tab in the terminal pane has too high a y padding around the Shell <B>
  text"*). It is now the same 24 px inline control as the `×` beside it (`data-inline`, WCAG
  2.5.8), which is the floor the browser audit applies to it.

### Fixed

- The guest terminal showed a bash `PS1` template verbatim (`\[\033[36m\]\w …`) because the
  shell was `dash`; it now spawns an interactive login bash with a POSIX-safe fallback.
- Copy/Cut in the terminal panel acted on the whole panel instead of the selection; the
  actions now read the terminal's own selection and paste targets the active tab only.
- The preview pane rendered blank for real builds: the frame needed `allow-same-origin` to be
  a worker client, and the proxied documents needed COOP/COEP to survive this app's
  cross-origin isolation. Both are asserted by test so they cannot regress quietly.
- A reload in the preview re-published whatever was in `dist/`; it now re-publishes the build
  on screen and loads a fresh document at the same URL.
- A guest killed by memory pressure was reported as "unknown"; it is now classified as
  `out-of-memory` with the memory budget and how to raise it, while a bare `SIGKILL` is still
  reported as what it is.

### Documentation

- `docs/definition-of-done.md` — PRD §21, item by item, with per-item evidence and an
  explicit list of what is still open.
- `docs/security.md` — the §15/§16 controls, the measured constraints, and five named
  limitations.
- `docs/performance.md` — measured boot, install, build and first-frame timings, the bundle
  split behind lazy loading, and the frame-gap measurement taken during a real build.
- README: current setup, the Wisp caveat with a self-hosted proxy option, the security
  summary, and a documentation index.
