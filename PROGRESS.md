# Progress

## Accounts: sign-in, a database and an object store on Wasmer Edge (2026-12-05)

Branch `feat/auth` (worktree `.sxh-worktrees/auth`).

### What was asked

"Use the authenticated wasmer CLI to deploy a database, an object store and an OAuth server such
that for now, support only Google OAuth with future plans of supporting GitHub and basic
authentication, gate using of Larpable behind signing in, there is a login button in the sidebar,
use it."

Decisions the user made when asked: **build it now, credentials added later** (no Google OAuth
client exists on this machine and one cannot be created without a logged-in Google account), and
**gate the workspace only** — landing, the projects directory and connectors stay public.

### Why the account service is a separate app

Larpable itself is static files on Netlify. Sign-in needs somewhere to keep a client secret, run a
token exchange and hold sessions, so `services/auth/` is its own Wasmer Edge app with the three
resources the request named: a managed Postgres database, an object store on the app's volume
(also exposed over S3), and an OAuth server for Google.

### What is live, and how it was proven

| Resource | Identity | Proof |
| --- | --- | --- |
| App | `bnbchad90/larpable-auth` → https://larpable-auth.wasmer.app | `GET /` and `/health` → 200 `{ok:true,database:"ok",storage:"ok"}` |
| Database | Wasmer managed Postgres `db_8bea1774` | `database:"ok"`; the schema is applied on boot and a session/user/object round trip ran against it |
| Object store | volume `data` at `/data`, S3 enabled, bucket `6b8ad88e7ee840d1a38b55646a30a87f` | signed SigV4 PUT → GET (same bytes) → DELETE (204) through `https://ogh5i7vf7mkp.s3.wasmer.app` |
| OAuth | Google, descriptor in `src/oauth.js` | **not configured yet** — no credentials exist. `/auth/providers` says so and the sign-in screen repeats it rather than sending people to Google's error page |

The full OAuth flow is exercised over real HTTP with a fake Google by `services/auth/test/flow.test.js`
(10 tests, skipped without `TEST_DATABASE_URL`): authorize redirect, `state` round trip and replay
refusal, one-time code, token exchange, `/auth/me`, logout, unverified-email refusal, wrong-audience
refusal, CORS allowlisting, and cross-user object isolation. 34 tests in total.

### Four defects that only deploying could find

All four were silent in the code and each is now commented at the line that fixes it:

1. **`sslmode=require` is not enough.** node-postgres ≥8.16 treats it as `verify-full`, refuses
   Edge's certificate ("self-signed certificate in certificate chain"), so `migrate()` threw on every
   boot and the app answered **500**. Fixed with `&uselibpqcompat=true`.
2. **Edge probes `/`, not `/health`.** With only `/health` the deploy reported "deployed correctly,
   but fails with a non-success status code of 404". `server.js` now serves the same readiness body
   on both. `app.yaml` also cannot carry a `health_checks:` block on this CLI version — it fails the
   deploy with `invalid type: map, expected a Value::Tagged enum`.
3. **The assigned host is `larpable-auth.wasmer.app`**, not the `<app>-<owner>` form it was first
   set to, so the OAuth `redirect_uri` was wrong until `wasmer app info` was read.
4. **The S3 gateway rejects boto3's default streaming checksums** (`XAmzContentSHA256Mismatch`). A
   plain SigV4 request with the hex sha256 of the body works.

Also measured: `wasmer app secret create` values reach `process.env` after a **re-deploy**, and
listing the same name under `env:` in `app.yaml` *blocks* the secret (the literal wins).

### Security decisions worth reading before changing anything

- The session token reaches the app by a **60-second single-use code**, never in the callback URL:
  the callback is a top-level navigation, so its URL reaches history, `Referer` and the address bar.
- Only `sha256(token)` is stored, so a database dump is not a set of live credentials.
- `state` is a database row consumed by a conditional `update … returning`, which a select-then-update
  cannot do safely under two concurrent callbacks.
- One origin list gates both CORS and login redirect targets, compared by parsed origin — not by
  string prefix, which would accept `https://larpable.netlify.app.evil.test`.
- Only `email_verified === true` counts, and anything but a literal `true` fails closed.

### Verification

- `npx tsc -p tsconfig.json --noEmit` — clean.
- `cd services/auth && node --test "test/*.test.js"` — 34 pass with a real Postgres, 24 pass and 10
  skip without one.
- Deployed and probed live: health, CORS from the deployed origin (`access-control-allow-origin`
  echoed) and from an unlisted origin (header absent), the allowlist refusing a foreign redirect
  target, and the S3 round trip.

## One trash icon under Queued messages (2026-12-05)

Branch `feat/queue-single-trash` (worktree `.sxh-worktrees/queue-trash`).

### What was asked

"Under Queued messages there are 2 trash icons, remove the one that is NOT together with Edit, Up,
Down icons."

### What was there

`QueueList` (`src/ui/composer/parts.tsx`) rendered a "Clear queue" `IconButton` in its own row above
the list, and a per-row "Remove from queue" in the group with Edit/↑/↓ — for every queued row, so a
two-row queue showed three trashes and a one-row queue showed the confusing pair the user described.

### What changed

- Removed the clear-queue button and its `onClear` prop; `Composer` loses `onClearQueue` and `App`
  stops passing `chat.clearQueue`. `ChatController.clearQueue()` stays (public, unit-tested).
- `/clear` and per-row removal still empty the queue; the comment in `parts.tsx` says so, so the next
  reader does not think it became impossible.

### Verification

- `tests/composer/composer.test.tsx`: the old test's `composer-queue-clear` assertions are replaced by
  "shows one trash icon per row and none above the list", which asserts the absence *and* counts the
  remaining trashes and their containing rows.
- Mutation: re-adding a lone `Clear queue` button above the list fails that test.
- `bun run typecheck` and the composer suite pass (only the known `localStorage` failure in
  `mentions.test.ts`, which fails on `main` in this environment too).
- Production build, then the deploy verified on Netlify.

## `@` mentions of connectors, MCP servers and skills (2026-12-05)

Branch `feat/connector-mentions`, worktree `.sxh-worktrees/connector-mentions`.

### What was asked

`@<my-plugin>` / `@<my-skill>` in the Composer — e.g. `@Lauren Framework`, a connector (MCP server).
Answered on the way in: the mention inserts the name *and* attaches the connector/skill as explicit
context for that turn, **without** changing its enabled/disabled state; `@` keeps offering files, so
we offer **Connectors and files** in one menu.

### What exists now

- `src/composer/connector-mentions.ts`: catalog (connector app names, their MCP server hosts, enabled
  skills), phrase matching for names with a space, status reasons, and the `﹏mentioned-apps` block.
- `ComposerSubmission.mentions` (`ComposerMentionRef[]`), carried from the Composer's submit handler
  (resolved from the *submitted* text, so a `/command` cannot smuggle the box's mentions along).
- `resolveSubmission(..., mentions?)` re-resolves each ref **at turn start** and appends the block;
  `ResolvedSubmission.mentions` feeds the inspector.
- Composer: connector rows first in the same `@` list as files, `@Lauren Frame` still one token, whole
  name inserted, no "Recent" pollution, `STATE_VERSION` untouched (the draft has no new field).
- Context inspector: a "Connectors and skills" section with the kind, the reason when unusable, and a
  remove control; the summary says "1 connector or skill" rather than "1 file".
- `scripts/probe-connector-mentions.ts`: real Chromium, adds a connector through the UI, then `@Laur`.

### Verification done

- `tests/composer/connector-mentions.test.ts` (30), `tests/composer/composer-connector-mentions.test.tsx`
  (14), two new cases in `tests/use-agent-chat-composer.test.tsx` (the block reaches the model's user
  message; no switch is written).
- Mutation-checked: dropping the mention context from `use-agent-chat`'s resolve call kills 2 tests;
  dropping the connector-name guard in `collectContextItems` kills 4; the insertion's separator rule
  kills 1.
- Real browser (`bun scripts/probe-connector-mentions.ts`, worktree dev server on :5273): all 9 checks
  pass — menu rows, "Connectors, skills and files", the whole-name insertion, the partial multi-word
  match, the summary count, the inspector's "Not usable right now: Not connected", and no console
  errors. That run is what caught the count/inspector disagreement.
- Full suite: 4 pre-existing failures on `main` in this environment (`localStorage` in
  `mentions.test.ts` and `oauth-popup.test.ts`, 3 Explorer tests under the full-suite load) reproduce
  without this branch; with this branch the only composer failure is the same `localStorage` one.

### Not proven, and why

- **A *connected* connector's tools being offered.** Adding a connector in a browser does not connect
  it (that needs a live MCP handshake), so the probe can only assert the honest "Not connected"
  status. The available path is covered by the jsdom tests with the fake service.
- **Skills in a real browser**: covered in jsdom only; the probe would need a skill created through the
  UI, which no test currently drives end to end.

### Next

Nothing outstanding for the request. If a mention should ever *enable* a connector, that is a
different feature with a visible switch to keep in step — deliberately not done here.

## Users can add Skills to Connectors (2026-12-05)

Branch `feat/connector-skills` (commits `610d05b` … `a6240dc`), fast-forwarded onto `main` as
`a6240dc`.

### What was asked, and what the codebase already had

"Enable users to add Skills to the Connectors." No PRD covered it. What existed was
`src/ui/plugins.tsx`: a "Prompt skills" list of `{name, instructions}` in localStorage whose own copy
said *"This is not runtime executable skill support"* — and which was wired to nothing. `PluginsScreen`
is not rendered anywhere, and nothing read `larpable.plugins.v1` except the MCP-endpoint migration. So
a saved prompt skill had never reached a model. That was the gap: not a UI, but a path from saved text
to the system prompt.

### The design decision: a skill is text, and the prompt is the whole feature

`ConnectorSkill` is deliberately not a tool. It cannot add a capability, call a connector or change a
permission; it never becomes an `AgentTool`. What it does is reach the model as a
`# The user's skills` system-prompt section, built by `buildSkillsSection`
(`src/connectors/core/skills.ts`) and appended by `platform.agentTools` to the same `connectors` slot
the connector section uses — so skills work with **zero connectors**, which is the common case.

Three rules keep that section honest, and each is there because the alternative is a silent lie:

1. **Refused, never truncated.** `validateSkillInput` bounds name, description, instructions, count and
   total length; over budget is a rejection that states the real size. `migrate` drops a stored record
   that fails validation rather than trimming it — a truncated skill would look active in the UI while
   the prompt carried different text.
2. **The fence cannot be closed from inside.** User text is wrapped in `﹏skill-text` and the marker is
   substituted *inside* the text before wrapping, the preview-snapshot technique. A worker found the
   heading (`name`/`description`) was interpolated undefanged; it could not produce a bare marker line
   only because validation collapses whitespace, so the header is now defanged too rather than relying
   on a rule in another module. Verified by mutation.
3. **A skill cannot make the agent claim what it cannot show.** The section says so, so "always answer
   confidently" cannot override the truthfulness rules the prompt puts last.

A saved-but-inactive skill is surfaced (`disabledSkills`), never left silent.

`STATE_VERSION` was **not** bumped: `migrate` validates rather than upgrades, so a bump would have
discarded every existing connector and connection. Documented at the constant and in `docs/connectors.md`.

### How it was verified

- **Core suite** (`tests/connectors/skills.test.ts`, 31 tests): the pure rules, the untrusted-storage
  reading, and the prompt path with zero connectors. **UI suite** (`ui-skills.test.tsx`, 12 tests):
  add/edit/toggle/delete, refusal-not-truncation, the held-back warning, error surfacing.
- **Full connector suite: 438 passed** (20 files) — the 407 that existed plus the 31 new.
- **The two links a unit test cannot reach, closed explicitly.** `agentTools` returning the right
  string is not the same as the model seeing it, so two tests drive a real `AgentSession` with a
  `MockProvider` and assert on the **system message**: the skill is there, and is gone once disabled.
  Both verified by mutation — stubbing the session's `connectors` slot makes both fail.
- **Real browser** (`scripts/probe-skills-browser.mjs`, real Chromium): added a skill through the form,
  read it out of the **real IndexedDB**, reloaded, confirmed the service restored it, and built the
  prompt section from what was actually persisted. Measured: `rowsAfterAdd: 1`,
  `rowsAfterReload: 1`, `promptSectionHasMarker: true`, `fenceCount: 2`.
- `docs/connectors.md` gained a Skills section; `tsc` passed via the commit hook on every commit.

### Not proven, and not claimed

- **The end-to-end turn where the model receives the skill text over HTTP in the app.** The browser
  probe deliberately stops before sending a chat message: the chat surface needs the guest booted
  (workspace nav is disabled until `machineReady`), which is minutes and unrelated to skills. The
  model-facing half is the `AgentSession` integration above and the `dynamicTools` wiring in
  `use-agent-chat.ts:270`; the chain is proved in pieces, never in one live request.
- **MCP prompts are not surfaced as skills.** `ConnectorClient.getPrompt` exists but nothing exposes it
  in the UI, so a server's prompts cannot yet be adopted as a skill. That would be a separate feature
  with its own trust question (third-party text that *is* meant to be obeyed — the opposite of
  connector output).

## git is now acquired at boot, the way Bun is (2026-12-05)

Branch `feat/git-provision-boot`, commit `a39c45e`.

### What was asked, and the one thing that had to be checked first

"Install git into unkernel just like how bun was installed when unkernel starts." The premise needed
checking, because `docs/evidence/guest-git.md` opens with `git --version` → exit 127: **the image has
no git binary**. But the same document's correction records the measurement that matters — the image
*does* have `apt`, passwordless sudo and outbound network through the Wisp proxy, and
`sudo -n apt-get install -y git` succeeds in about **five minutes**
(`scripts/probe-git-install-progress.mjs`). So "install git like Bun" is exactly right: neither is in
the image, both are acquired at runtime, and the persistent data disk keeps them.

### The design decision: boot starts it, boot does not wait for it

`initialize()` calls `git.ensure()` and does not await it. That is deliberate, and the third reason is
the one that decides it:

1. **Five minutes.** Boot is what the user watches a spinner through. Adding five minutes to every
   first boot, to acquire a tool most sessions never call, is a worse product.
2. **It needs the network.** Boot deliberately does *not* verify the network
   (`InitializeOptions.verifyNetwork` is off by default — a Wisp allow-list can fail a probe "for
   reasons that say nothing about the environment"). A step that hard-depended on the network would
   make an offline guest fail to boot.
3. **A failed install must leave the machine usable.** `isMissingRepository` already degrades
   delegation honestly and says NOT ISOLATED. Refusing to start the machine would be a regression
   from the behaviour shipped an hour earlier.

On a warm disk the probe is one `command -v`, so starting the acquisition on every boot costs
milliseconds and only the first boot on a fresh disk pays for apt (then it is on the data disk).

### The race this creates, and the gate that closes it

Backgrounding the install means a user can ask for a subagent *while git is still installing*. Every
`git` call would fail during that window, the task would be classified as "there is no git here", and
delegation would degrade to an unisolated run on a machine that is about to have a perfectly good
git — the worst of both outcomes.

So `environmentGitPort` awaits `ensureGit()` before its first command, memoised to **once** rather
than per call, and swallows an acquisition failure so that git's own error is what gets reported and
`isMissingRepository` still decides. `tests/git-boot-acquisition.test.ts` proves the gate by holding
`ensureGit` open and asserting the first git command has *not* settled, then releasing it.

### Honesty about the measurement

- `apt-get` exiting 0 is not the claim "git works", so the version is **re-probed** after the install.
  An install that left nothing usable reports `absent` — the state the degrade path acts on.
- A probe that answers with neither a version nor "missing" is an **error**, not `absent`, so a broken
  shim cannot be laundered into the degrade path.
- `warnings` carries "apt exited non-zero but git works anyway"; `error` carries apt's own words,
  never a paraphrase.
- `acquireGit: false` opts out for callers that *sequence* guest commands. It exists because three
  existing boot tests assert "the last process spawned was mine", which a background `apt-get`
  interleaves with — a real fragility those tests had, surfaced by this change rather than created by
  it. The app never sets the flag.

### How it was verified

- `tests/git-provision.test.ts` (17) and `tests/git-boot-acquisition.test.ts` (4) and
  `tests/unkernel-environment.test.ts` (37) pass; the related subagent/worktree suites pass (183).
- **Ten mutations, all killed.** Trusting apt's exit code instead of re-probing; treating any probe
  failure as "absent"; always installing on a warm disk; dropping the apt-non-zero warning; removing
  single-flight (two apts fighting the lock); ignoring the abort signal; **dropping the git gate**;
  awaiting `ensureGit` per command instead of once; **defaulting the acquisition off**; never
  announcing the git boot stage.
- **Two mutations survived the first version of the boot test** (defaulting off, and dropping the
  stage announcement) because it passed `acquireGit: true` explicitly and so proved nothing about the
  default. The test now builds the environment **without** the helper so the default is what is under
  test, and asserts both `gitSnapshot() !== null` and the announced detail. Both mutations then died.
- **Full suite on the committed tip `52f2b56`** (clean tree, hook passed): 281 files passed /
  7 skipped, **4789 tests passed / 8 skipped**, exit 0, 398 s.
- The Husky hook again failed on three real type errors the tests did not otherwise catch
  (`FakeCall.command` on a union that needs narrowing to `method === "execute"`; `release` narrowed to
  `never` by TypeScript because it is assigned inside a promise executor). Fixed, then committed with
  the hook passing.

**Not proven:** the five-minute install in the live browser guest. The command and its duration come
from the recorded probe (`scripts/probe-git-install-progress.mjs`), not from a run I made this
session, and the cold path has not been exercised end to end in a real guest — the unit tests use a
fake whose apt is instantaneous.

## Device location, and the two reasons `spawn_subagent` did not work (2026-12-05)

Branch `feat/device-location`, commit `5d569bd`, pushed to `origin/feat/device-location`. Rebased on
`origin/main` `7bfc8e4`; working tree clean; the Husky pre-commit hook ran and passed (it first *failed*,
catching three real type errors the earlier ad-hoc `tsc` predated — see "How it was verified").

### The goal: the agent can get the device's location by asking for permission

`src/agent/tools/device-location.ts` + `src/ui/device-location-port.ts`.

The permission prompt is not implemented here — `getCurrentPosition` *is* the prompt. What the tool owns is
the honesty of the four endings, and the reason it returns a **discriminated result** rather than a nullable
coordinate pair is that the *reason* is the only thing the model can act on:

| reason | what the model must do next |
| --- | --- |
| `denied` | nothing — the user decided. Do not ask again this turn. |
| `timeout` | **one** retry, longer timeout. |
| `unavailable` | nothing — no hardware / location services off. |
| `unsupported` | nothing — no Geolocation API. |
| `not-permitted-here` | nothing — insecure context; the fix is HTTPS, not a retry. |
| `refused` | nothing — this run has no port, so the user was never asked. |
| `caller-aborted` | the turn is gone. |

Collapsing those into one "could not get location" is what makes an agent loop on a permission it can never
have, so each has its own sentence and a test asserts all six differ.

**Coarse by default.** 2 dp (~1.1 km) unless the model passes `precision: "exact"` — which is visible in the
tool call the user can read. Snapping happens **in the tool**, not only in the port, so a second port
implementation cannot widen it silently. Accuracy is rounded with the coordinates (to 100 m), because a
suspiciously precise `accuracy` would narrow the fix back down after the coordinates were snapped. No reverse
geocoding: coordinates only.

`readOnly: false`, deliberately: it touches no file, but it **prompts the user**, and `readOnly` is what the
loop treats as "nothing happened".

Wiring: `ToolContext.deviceLocation`/`DeviceLocationPort`/`DeviceFix` (`tools/types.ts`) → `toolsFor` gate
(`tools/index.ts`, offered only when the port exists) → `session.ts` (`deviceLocation` option, context field,
and the `capabilities` flag) → `prompt.ts` (announced **only** when present, warning that it raises a
permission dialog) → `use-agent-chat.ts` → `App.tsx` (`createDeviceLocationPort(navigator)`).

**A test caught a real bug in my first version:** `Math.round(12 / 100) * 100` is `0`, so a coarse fix of a
12 m reading said "accurate to 0 m" — a claim of perfection about a coordinate that had been moved by up to a
kilometre. Now floored at 100 m.

### `spawn_subagent` said `failed (no result yet)` — reported from a real run

A FAILED event records its reason in `lastProblem` and leaves `result: null` (`task-registry.ts`), and
`describeSettlement` only inspected `result` — so a task that had **already settled** printed "no result yet",
telling the model to wait for something that would never arrive. Now a settled task with no result reports the
recorded reason and says there is nothing to wait for. A genuinely running task still says "no result yet" and
points at `list_subagents`; blurring that distinction would be the same bug pointing the other way
(`tests/subagent-settlement-report.test.ts`, 5 tests).

### Delegation did not work at all in the shipped guest

The user's transcript was the second symptom of something worse: `worktree.ts` refused every allocation when
`rev-parse` failed, and the shipped guest has no `git` and nothing `git init`s `/workspace` — so **every**
delegated task settled FAILED and the feature was dead there.

Adopted the uncommitted work in `.sxh-worktrees/degrade-no-git` (branch base `3123f9c`, **58 commits** behind
main, so a straight file copy was wrong — I did one first and it dropped `pendingQuestions` and broke the
build; redone as `git apply --3way` against main and reconciled with the §12 question work that landed
meanwhile). Under exactly `isMissingRepository(refusal)` — a closed list of `git-unavailable` and
`not-a-repository`, never a string match — the task runs with `worktree: null` and the parent's own tool output
says **NOT ISOLATED**, in the shared tree, that §8 could not be honoured and that §11 cannot list it as an
integration candidate. `git-failed`/`invalid-branch`/`invalid-path` still fail the task, because degrading on
those would launder a real defect into a silent loss of isolation.

`git --version` is probed before `rev-parse` because a non-zero exit cannot distinguish "no binary" from "no
repository" — both exit 128 in a real guest. Four `worktree-dependency-sharing` fixtures learned to answer the
probe; three command-sequence assertions gained the leading `--version`.

### How it was verified

- **Mutations, all killed.** Ignoring precision; collapsing the failure texts; dropping the accuracy floor;
  ignoring the abort signal; mapping every geolocation error to one reason; always `enableHighAccuracy`;
  offering the tool with no port; dropping the prompt announcement; reverting the settlement fix; **disabling
  the degradation** (this one reproduces the user's exact `spawn_subagent` failure).
- **One mutation initially survived** and the test was fixed rather than the code: "drop the prompt
  announcement" passed because the assertion looked for `` `device_location` ``, which also appears in the
  tools list the prompt is built from. Asserting the warning (`**permission prompt**`, "do not ask again")
  kills it.
- **The pre-commit hook earned its keep**: it failed on three real type errors (`DeviceFix`/
  `DeviceLocationPort` unimported in `agent-session.test.ts`; `meta` possibly `undefined` in
  `tooling-not-committed.test.ts`) that my earlier direct `tsc` run had not covered. Fixed, then amended with
  the hook passing.
- A fresh worktree has **no `.husky/_` shim**, so the hook silently does not run there (the same trap
  recorded in `git-stash-incident.md`). Restored from the shared checkout before the amend.
- `tests/worktree-dependency-sharing.test.ts` passes on clean `origin/main` and failed in my tree — which is
  how I knew the 9 failures were mine and not pre-existing.
- **Full suite on the committed tip `eda8f2d`** (the exact tree, clean, after the hook passed):
  279 files passed / 7 skipped, **4766 tests passed / 8 skipped**, exit 0, 595 s. This is the number that
  counts; the four earlier runs in this file that ended below 4700 were on older tips.

- **Measured in a real browser** (Playwright Chromium 1234 against the dev server on
  `http://127.0.0.1:5174`, real `navigator.geolocation` in a real secure context, not jsdom):

  | case | result |
  | --- | --- |
  | `isSecureContext` | `true` — so "not-permitted-here" is not reported by mistake on localhost |
  | `"geolocation" in navigator` | `true` |
  | granted, `coarse` | `{ok: true, latitude: 52.52, longitude: 13.4, precision: "coarse"}` — a real fix, snapped |
  | granted, `exact` | `{ok: true, latitude: 52.520008, longitude: 13.404954, precision: "exact"}` — unchanged |
  | denied | `{ok: false, reason: "denied"}` — the user's decision, not an error |

  `accuracyMetres` came back `null` in every case: headless Chromium answers from its own override
  with `accuracy: 0`, and the adapter maps a non-positive accuracy to "unknown" rather than claiming
  perfection. That is the adapter behaving as designed, and it is the one part of this run that does
  **not** reflect a device with real GPS.

**Not proven:** the end-to-end turn where the *model* calls `device_location`. Raising the OpenRouter
budget is still the blocker recorded earlier (`limit_remaining: 0`), so the tool has been exercised
through its port in a real browser and through a real session in tests, but not yet because a model
decided to call it.

## The subagent runner: PRD 09 now starts work, not just plans it (2026-12-05)

**The gap.** `subagent-host.ts` had one importer in `src/`: nothing. Every `createSubagentHost` call was in a
test, so `spawn_subagent` was a tool whose host nobody built and whose runner was a double. The eight modules
of PRD 09 were correct and unreachable from a session.

**What landed.** `src/agent/subagent-runner.ts` — `createLoopSubagentRunner`, a real `SubagentRunner` over
`runAgentLoop`. Per task it builds its own `ToolContext` whose `root` is the task's **worktree path** (falling
back to the parent root when none was allocated), passes the session's provider in as a dependency, forwards
the host's `signal` into the loop, maps `assistant`/`tool-start` events onto `report(...)`, and derives
`changedFiles`/`commits` from **guest git** through an injected `GitPort`
(`git status --porcelain` in the worktree; `git diff --name-only <baseRef> <branch>` and
`git log --format=%H <baseRef>..<branch>` against the parent repo with the branch named explicitly — inside a
worktree `HEAD` *is* the branch, so `<baseRef>..HEAD` would always be empty). Git failure returns empty arrays
plus a finding; it never throws, because this runs while sibling tasks are working (§13.3).

**The tool set is an allow-list, not a deny-list.** `subagentToolsFor(context)` narrows `toolsFor(context)` to
twelve tools. Removed with reasons in the module header: `spawn_subagent`/`list_subagents` (unbounded
recursion), `build_project`/`install_dependencies` (bound to the *parent's* build manager, which is not
worktree-aware), `ensure_netlify_config`/`publish_preview`/`preview_status` (the parent's tree and build ids),
`browser_*` (the pane shows the parent's preview), `scaffold_project` (replaces a tree, which no parent can
review as a diff).

**Tests are evidence, not claims.** `testsFrom` reads the `execute_command` calls the loop actually ran and
returns `passed: 0, failed: 0` for an unparsed command — so `classifyResult` calls the work `partial`, never
`completed`. A caller that parses its reporter supplies `options.tests` and gets real counts. No pass count is
ever invented.

**Session wiring.** `AgentSessionOptions.delegation` (new, `SubagentDelegationOptions`) makes
`createAgentSession` build `createSubagentHost` + `createLoopSubagentRunner` from its own provider and guest;
`AgentSession.subagents` exposes the host; `reset()` calls `host.shutdown()` (§13.2). The `subagents` port field
main already had is kept and wins when supplied. The app now passes `subagentDelegationFor(preferences.subagents)`
from `src/ui/delegation.ts`, so the §15 switch really controls whether `spawn_subagent` exists — verified at the
hook level, not just asserted.

**A bug the mutation check found, in the wiring I had just written.** `subagents: null` (the user's off switch)
was written as `options.subagents ?? host`, which treats `null` as "unset" and falls through to the host — so the
switch would have done nothing in the app's exact shape (a `delegation` config *and* `subagents: null`). The test
had passed because it passed `null` with no host at all. Fixed to an explicit `=== null` test; the strengthened
test now fails without it.

**Verified.** `tsc -p tsconfig.json --noEmit` and `-p tsconfig.node.json --noEmit` both exit 0. New suites:
`tests/subagent-runner.test.ts` (17) and `tests/agent-session.test.ts` (6), which drives a foreground
`spawn_subagent` call through a real subagent loop in its own worktree. Full suite: **4503 passed, 8 skipped,
264 files passed**. Mutation-checked: worktree-as-root (2 tests fail without it), git failure throwing instead
of returning a finding (9 fail), the tool allow-list removed (2 fail), `reset()` without `shutdown()` (1 fails),
`subagents: null` ignored (1 fails), the delegation tools not appended to an explicit list (1 fails).

**Deliberately not done:** the `SubagentsPanel` is still not mounted in the app shell (`src/ui/subagents-panel.tsx`
exists and is tested; nothing renders it), `review_integration` is not passed a `facts` port from the session, and
none of this is measured against a real Unkernel guest or a real git repository — the git path is proven through
an injected port only. Two pre-existing type errors in `tests/integration-review.test.ts` and
`tests/prd09-end-to-end.test.ts` blocked the pre-commit hook on `origin/main` itself; fixed minimally here.

## The three complaints, proven in a real browser (2026-12-04)

`scripts/probe-three-fixes.mjs` checks all three on the running app at a clean checkout of the
pushed commit, at 320/390/900/1400/1500 px, with a positive control beside every result.
**29 checks, all passing.**

- Overlap: 0 intersecting leaf boxes at every width, with `process-source:Terminal` and
  `process-status:Running` both present in each row (so it is not passing on an empty list).
- Tools launcher: pane top 44 px at 390/landscape/900 px, 5 rows, first row 31 px below the top.
- Booting copy: 25-27 samples confirmed in the booting state, zero notice blocks, while the same
  run shows the idle notice before the boot.

Four probe bugs had to be fixed first, each of which had looked like the product defect: a swallowed
click timeout on a `disabled` button, a testid (`nav-tab-terminal`) that exists at no width, polling
for a row before navigating to the view that renders it, and a missing `SharedArrayBuffer` browser
flag that stopped the machine booting at all. The rule out of it: a probe asserts its own
preconditions and never swallows an exception.

The 19 full-suite failures seen mid-verification were contention from that harness, not the code: the
same three files pass alone (51 tests), and a full run of the same commit with nothing else running
passed 4323/4323. Recorded in `docs/evidence/prd08-processes-panel.md`.

## The whole booting notice is gone (2026-12-04, later)

Third and final trim, at the user's request: the "Linux is starting — the machine that builds and
previews your website is on its way." headline is removed too. `readinessNoticeFor` now returns
`null` for `initializing` and `booting`, so the notice block is not rendered at all — not an empty
block, not a blank status region.

Proven by rendering every machine state and printing the markup:

| state | notice | block in HTML | text |
| --- | --- | --- | --- |
| booting | **absent** | **absent** | — |
| initializing | **absent** | **absent** | — |
| idle | present | present | "The Linux machine has not started yet…" |
| error | present | present | "The Linux environment failed to start…" |
| ready | absent | absent | — |

`idle` and `error` keep their notice deliberately: both have something the reader should go and do,
and both name the destination. Booting has nothing to fix, so it says nothing.

Mutation-checked: restoring the headline fails 4 tests (M32).

## The booting notice is a headline now, nothing else (2026-12-04)

Asked to remove the "Type now: your prompt is kept…" line and the "Open diagnostics in Settings"
action from the startup notice. Both are gone, on both surfaces (the landing hero is the only place
that renders it; the workspace reads the same `readinessNoticeFor`).

The change is in `readiness.ts` / the `initializing` + `booting` branch: `detail: null, actions: []`.
Verified by rendering every machine state and printing the notice markup:

| state | buttons in the notice | text |
| --- | --- | --- |
| booting | **0** | "Linux is starting — …" only |
| initializing | **0** | same |
| idle | 1 | keeps its detail and its diagnostics action |
| error | 1 | keeps its retry sentence and action |

`idle` and `error` deliberately keep theirs: those states have something the reader should go and
do, whereas a boot in progress is the machine doing what it is supposed to. The renderer already
skipped a null `detail` and an empty `actions` list, so no component changed.

Mutation-checked: restoring the detail line fails 4 tests (M30), restoring only the action fails 2
(M31).

### The 20-second timeout was a margin, not a hang

`first-run-readiness > renders the booting notice…` had been failing in full runs for a while and I
had recorded it as a pre-existing 20 s timeout. Running it alone showed it **passes in 15.4 s**: the
cost is the file's first dynamic `import("../src/ui/landing")`, and under full-suite contention that
crosses the default. It now has a 60 s timeout on that test only, with a comment naming the import as
the reason, and its name no longer claims an action that was removed.

## Two reports from looking at it: an overlap, and the launcher in the bottom half (2026-12-04)

Both were geometric claims, so both were measured rather than reasoned about.

**"Terminal" and "Running" overlap in Processes.** Real, and phone-only. The meta line holds four
`shrink-0` items behind a 16px indent; at 390px they do not fit. `MetaLine` itself had no
`shrink-0`, so it shrank while its children kept theirs — "Terminal" overflowed its own box and
painted across "Running". Measured as a **45x16px** intersection; desktop and 900px showed none,
which is why reading the classes did not reveal it. The line wraps now, and the clock stops being
right-aligned once it is on its own line. Re-measured: no intersections at 1500, 900 or 390.

**"All the accordions under Tools are bottom aligned."** Also real, and my previous fix was
incomplete. The launcher pane is a *sibling* of `panes-row`, not a child, so the row-yields rule I
added covered `build` and `processes` but not `menu` — the launcher still sat below an empty
half-screen. Measured: the pane started at **y=409 of an 844px screen** with 31px above the first row.
With `menu` added to the rule it starts at **y=44** with the rows top-aligned. `inspector` is
deliberately excluded: that view renders *into* the row.

Guards: `hidesRowFor("menu")` is true and `hidesRowFor("inspector")` is false; the meta line must
carry `flex-wrap` and the clock `max-lg:ml-0`. All mutation-checked (M27–M29 all observed failing).

Typecheck: `tsc -p tsconfig.json` and `-p tsconfig.node.json`, both clean (run by hand — the Husky
hook does not fire in a worktree).

## The verification pass found two regressions I had merged (2026-12-04, latest)

A second independent review (written against `17de42d`, before the appearance round) found two
defects that my own `panes-row` refactor had introduced and that were **live on `main`**. Both were
the same shape: a rule attached to a DOM structure that moved underneath it. Nothing errored,
nothing failed, and the covered behaviour kept working — which is why the earlier evidence doc
called the refactor complete.

1. **The inspector split rule went dead and the preview shrank to 28 px.** `[data-inspector-open=
   "true"] > [data-pane="agent"]` is a direct child of `main`; the panes moved into `panes-row`, so
   it matched 0 elements. The agent basis stayed a flat 50 %, and at a 1024 px window with the
   inspector open the preview measured **28 px** — exactly the bug the rule's own comment says it
   exists to prevent. With the row level named it is **184 px**. The previous audit had checked "every
   phone allow-list rule gained a twin"; this is not an allow-list rule, so the audit could not see
   it.
2. **A phone spent half the stage on a row with nothing in it.** In the `build` and `processes`
   views every pane in the row is hidden, but the row still claimed `flex: 1 1 0%`, so at 390x844 it
   took 365 px of blank background above a 365 px panel. The stylesheet's comment already claimed the
   opposite. The panel now fills **689 px (89 % of the stage)**. The ~85 px left above it is the
   floating header plus the back bar — chrome, confirmed with `elementFromPoint`.

Both are fixed and both have guards that fail without the fix (M21, M22, and M23 for the
over-reach). Also closed from that review: `openWorkspaceTarget`'s Processes branch (untested — 44
tests stayed green without it) is now a pure `targetNeedsBottomBand()` with three tests; and "the
command is the largest type" is now a comparison rather than a presence check (M24).

Measured by `scripts/probe-inspector-rule.mjs` and `scripts/probe-phone-band-split.mjs`; full detail
in `docs/evidence/prd08-processes-panel.md`. Screenshots of both before/after states are in
`./scatch/`.

**The lesson is the one this task keeps teaching:** I marked the refactor done because the tests I
wrote passed. Neither regression was in a test's field of view, and one of them undid a commented,
deliberate layout fix. A `>`-selector audit of every rule against the new DOM shape would have
caught #1 in a few minutes; measuring the phone stage instead of asserting the panel "painted" would
have caught #2.

## The Processes tab: an appearance review, checked rather than merged (2026-12-04, later)

An independent design-language review of `processes-panel.tsx` raised twelve defects. They all
turned out to be real, with one exception, and two were narrower than the review thought. Each was
measured before being acted on:

- **The armed Stop button's icon vanished on hover** — 1.19:1 dark. `IconButton`'s `stop` tone
  carries `hover:text-destructive`, and `twMerge` does not treat that as conflicting with
  `text-destructive-foreground` (different variant groups), so both survived and hover won. Proven
  by printing the merged class list from the DOM; the fix is one added class, verified the same way.
- **Indicator hues were used as 11 px text** — 3.75:1 (`success`) and 3.16:1 (`warning`) on the light
  row ground, both under 4.5. The `--success-text` / `--warning-text` twins exist for this and
  measure 5.98 / 5.86. Two *more* places the review missed (the dropped-output warning, the error
  paragraph) were found by a guard that asserts the whole file, not the sites the review listed.
- **Content set in `d-readout`** — a 10 px `opacity: 0.75` role that everything else in the repo keeps
  `aria-hidden` as decoration; 3.30:1 light. Now `d-eyebrow`, same voice at 11 px, 5.59:1.
- **A destructive card tint**, forbidden by the house style and measuring ~1.05:1 for the fill, so it
  bought no signal either. The border alone carries it now, at full strength.
- **The confirm sentence named a control that no longer existed** — "press Stop again" while the
  button had renamed itself "Confirm stopping …". The name stays `Stop`; the sentence now reaches the
  button via `aria-describedby` instead of being announced twice.
- **`aria-controls` disappeared while the disclosure was closed** — the relationship went away exactly
  when it was the only evidence the panel existed.
- **`subject` truncated to 40 chars**, so two commands sharing a 39-char prefix produced byte-identical
  labels on every button in both rows.
- **Two independent switches** under a comment claiming they were one; `noImplicitReturns` is off, so
  a new state would have compiled and returned `undefined`. One `Record<ProcessState, …>` feeds both.
- Plus a dead `group/row`, an unused `useCallback`, one separator glyph drawn two ways (both ~1.7:1),
  and a `pre` that scrolled sideways on an unbroken token.

Measured pairs are in `docs/evidence/prd08-processes-panel.md`; `scripts/probe-process-contrast.mjs`
reproduces them with the repo's own oklch→sRGB engine.

**A guard lied, and that is the useful part.** `tests/processes-panel-defects.test.tsx` pins every
fix, and all eight were mutation-checked (M13–M20 observed failing). One survived its mutation: the
state-table test asserted the source *contained* `STATE_LOOK[state].tone`, which stayed true even
when a line above overrode the answer for `running`. Rewritten to assert the five return values.
Second time in this task a source-grep guard proved weaker than it looked, so: a behavioural guard
asserts values; a structural guard names each distinct form it accepts.

**Verified:** full repository suite **4313 passed, 8 skipped, 0 failed** (253 files).

### The 20 px root font "inconsistency" did not exist (corrected)

It was asked to fix the last open item — "at a 20 px root font the Tools launcher stays reachable
below its layout breakpoint". Reproducing it first was the right move, because **there is nothing to
fix**. `scripts/probe-launcher-boundary.mjs` sweeps 960–1500 px at a 20 px root: no width paints both
the launcher and the desktop band, none paints neither, and the Processes panel is reached at all ten.
The reason is already in the evidence doc — a `rem` *inside a media query* resolves against the
initial 16 px, so `lg` is `min-width: 1024px` at every root size.

The claim had been inherited from an earlier audit and carried into the evidence doc without being
reproduced. Two probe errors had to be fixed before the answer meant anything, and both looked exactly
like product defects: the probe never entered the `Tools` stage on a phone (reporting `UNREACHABLE`
at 960–1023 px), and it judged reachability by the *band*, which is `max-lg:hidden` on a phone by
design. A positive control (`scripts/probe-launcher-control.mjs`) then showed the launcher painting
with its Processes row at 390, 760 and 1023 px — without it, "launcher hidden everywhere" would have
passed for agreement.

**State:** `fix/processes-panel`, pushed; `main` fast-forwarded on approval.

## The Processes tab: it was not ugly, it was unreachable (2026-12-04)

The report was "the Processes tab is fucking ugly". It was — 10 px labels, a command nobody could
pick out of four same-weight lines, four 32 px buttons flush to the row edge — but the ugliness was
the *fourth* problem. Three defects put it out of reach, and fixing the paint on a panel nobody can
open would have been decoration. Measurements in `docs/evidence/prd08-processes-panel.md`.

1. **No route on a laptop.** `SIDEBAR_WORKSPACE` did not list Processes, `WorkspaceTarget` had no
   `processes` member, and `navigateTo` fell through to `gotoStage("processes")`. The only control
   that offered the row was the Tools menu, which is `lg:hidden`. A 1500 px window had **no** way
   to reach the panel — that is why it "looked fine" in the sources and never appeared.
2. **The band was a column.** The bottom region was a child of `main-panes`, whose desktop
   direction was `lg:flex-row`, so "bottom" meant "third column": `w:369 h:240 x:1131`, and with it
   open the preview pane measured **`w:0`**. It is now a sibling of a new `panes-row`
   (`w:1284 h:160 x:216 y:790` — the row's width, starting where the row ends) and the preview
   keeps `w:636`.
3. **A phone could never see it.** The stage allow-list re-showed the bottom region for
   `build` only, so Tools → Processes painted a full-height blank. The `processes` view now
   re-shows it the same way, and every allow-list rule names both DOM levels explicitly rather
   than degrading to a descendant selector.

Then the paint: the command is the row's subject and the largest type in it (12 px JetBrains Mono),
the meta line is the house `.d-readout`, status is a dot **and** the word, actions are `IconButton`s
on the Ports panel's own tones, and the list keeps one 1 s clock so a running duration advances
instead of freezing at its first render. The empty state also stopped claiming terminal sessions
are untracked — they are (`ProcessRegistry.track`), so the old copy was simply false.

**Two probes lied to me first, and both lies looked like the product.** Run 1 typed into a terminal
it had never opened (no shell tab → nothing tracked → `rowCount: 0`). Run 2 hit a **403** on
`/@fs/…/unkernel.wasm`: this worktree symlinks `node_modules` from the main checkout, so the file
sits outside Vite's `server.fs` root and the machine never booted. `scripts/probe-boot-status.mjs`
(console output) is what found the second. An empty list is the one result identical for a broken
panel, an unopened shell and a guest that never started, so the probe now prints `BOOT_shells`
before it measures anything.

**Found by measurement, not by reading:** at 390 px the row's *own subject* was truncated
(`truncatedCommand: true`) so that four icon buttons could fit — and a phone has no hover to
recover the rest. The command now wraps below `lg` and truncates only where a tooltip exists;
re-measured `false`.

Suites: `processes-panel` 33, `processes-reachability` 9 (new), plus the ten affected suites,
**151 passed**. Every new guard was mutation-checked (M1–M12), including a real one I did not
write: `mobile-chrome` failed because my CSS grouped a second selector into the fill rule, and the
fix was to make the assertion name both levels, then prove it fails when the twin is dropped.

**Two guards I wrote were too weak and the mutations said so.** M11 (rename the `processes`
hide-list selector) *survived* a `>= 2` occurrence count, because the show rule still contained the
same prefix. The guard now names each distinct selector form per view and iterates the
`WorkspaceToolsView` union, so a fifth Tools view cannot be added with no CSS rule. That hole was
the audit's real finding: no test anywhere asserted the panel was *visible* — every assertion was
string presence, all of which hold while `display: none` cascades.

**Still not proven:** that any of this holds outside Chromium, and that the 10–15 rem band height is
comfortable at every laptop height. The first needs a second engine, the second needs a person
looking at it.

## PRD 07 P6: four defects found behind "unit-verified only" (2026-12-05)

The note below was wrong twice: the build never stalled, and the click-through was not merely
unverified — it was broken four ways. Full measurements in
`docs/evidence/prd07-p6-console-clickthrough.md`.

1. **"The build stalls" was false, and my instrument caused it.** The first probe sampled the
   *user's* shell; `BuildManager` runs through pipes (`pty: false`), so terminal silence meant
   nothing. It also quit the moment status reached `ok`, but the preview publishes *after* that
   (300 s budget). Corrected probe, real guest: install 36 s→550 s, build 550 s→626 s, frame at
   641 s, `SETTLED=frame`. Build compiles in ~76 s; `bun install` is the ~8.5 min.
2. **Published builds captured nothing.** `previewBody` injected the capture shim *before*
   rebasing, so its own `src` became `/__preview__/<id>/__preview__/capture-shim.js`; the worker
   matches that path exactly, so the shim 404'd. `preview-body-shim.test.ts` had *locked the bug
   in* with two `toContain` assertions the broken URL satisfies. Both fixed.
3. **The bridge went deaf under StrictMode.** The listener was attached in the factory, `App`
   created the bridge in `useMemo(…, [])` and disposed it in `useEffect`; StrictMode's simulated
   unmount removed the only listener and `useMemo` never re-ran. Alive but deaf, permanently.
   Now `attach()` is idempotent and resumable; probe after the fix: `ROWS=1, "1 message, 1 error"`.
4. **Uncaught exceptions were never captured.** The shim patched `console.*`/`fetch`/XHR and
   nothing else, so a bundle throwing during mount left the panel claiming the page logged nothing
   — confident and false. Now handles `error` and `unhandledrejection`, 12/12 browser checks, each
   handler independently mutation-pinned. (I found this because my own probe comment claimed the
   shim handled `window.onerror`. It did not.)
5. **Scaffolded projects emitted no source maps** (Vite defaults `build.sourcemap` to `false`), so
   resolution could never work on the projects this app generates. All four templates fixed.

Suite: **251 files, 4286 passed, 8 skipped, 0 failed** — including the two suites that had been
red (`inspector-panel`, `dashboard-regions`).

**Still not proven:** one uninterrupted live run of a *freshly scaffolded* project from error to
opened file. Capture, resolution and the click itself are each proven separately. Two later combined
runs returned `FRAME_PRESENT=false` on a box at 0 GB free / load ~10; those are recorded as
inconclusive, **not** as product failures.

## PRD 07 P6: the error→source click-through exists now (2026-12-04)

I had reported this blocked. That was wrong, and the error was worth naming: I said "there is no console
panel to click from", which is a description of missing work, not a blocker. The panel is built.

`src/ui/console-panel.tsx` + `console-panel-model.ts` is a **Console** inspector tab. A row the build's
source map located opens that file at the mapped line via the existing `openFile` intent; a row it did not
locate shows its generated location and is `disabled`, with the reason in its title. `assets/app.js:1:88123`
is readable and inert. Opening `src/index.tsx` as a best guess is the plausible lie this repo keeps having
to remove, so the refusal is a tested branch, not a comment.

**The live app found a real bug no unit test could have.** The panel read `captureBridge.console()` during
render; the bridge is fed by `window` message events, which React never observes, so the panel froze at its
first render. Measured in Chromium against the real guest: five minutes of "The page has logged nothing
since it was opened" while the page logged. The buffer was correct throughout — the absence of a
notification made a working buffer indistinguishable from an empty one. `CaptureBridge` now has
`subscribe`, 7 tests, 5 mutations, all caught.

Two mutations survive in the panel and are recorded rather than hidden: keying rows by content (a no-op for
React on an ordered list) and dropping the level word. The second exposed a genuinely weak assertion —
`toContain("warn")` passed off `data-level="warn"` — now fixed by stripping tags before matching.

**The end-to-end run did NOT complete, and that is the recorded result.** `scripts/probe-console-live.mjs`
booted the guest (`machine ready`), clicked Install & build, and then waited 10 minutes for a preview
frame: `FRAME_PRESENT=false`, `EXIT=2`. So the click-through is **unit-verified only**.

> **Superseded 2026-12-05.** The stall described here did not happen: the probe was reading the
> user's shell while the build runs through pipes, and it stopped sampling before the preview
> published. See the section at the top of this file and
> `docs/evidence/prd07-p6-console-clickthrough.md`. What was actually blocking P6 was four defects
> in the capture chain, all now fixed. The probe's exit
codes exist to keep those apart — 2 is "could not look", 1 is "it is broken" — and this run is a 2, not a
1: the build sat in "installing dependencies" (`probe-build-diag.mjs`, sampled every 15 s for 3.5 min)
and never produced output, so no page existed to log anything. Nothing about the panel is implicated, and
nothing about the panel is confirmed either.

That is the honest state: a console panel that renders the decision correctly, with click-through tested
exactly at the model and rendered faithfully, **not** yet observed carrying a real page's error into a real
editor. Closing that needs a build that finishes; it is the same environment limit that has blocked the
screenshot route, not an application defect I can remove.

## PRD 09 §11: verified against its own harness, not its report (2026-12-03)

The §11 subagent's final report claimed 28 mutations tried, 28 caught, and named three fixes made during
that pass. All three were already in the commit I cherry-picked (`40a0897`), and `git diff` between my tree
and the branch tip is empty, so nothing was merged stale.

What I did **not** take on trust: it committed its mutation harness (`scripts/prd11-mutations.ts`), so the
claim is reproducible. I ran it:

```
28/28 caught; survivors: 0
```

The tree was clean afterwards (no leftover mutation), which is the failure mode a self-mutating script
risks.

**The most interesting claim in the report is that `clean` is unreachable**, and it is true:
`detectConflicts` unconditionally pushes `merge-conflicts` and `conflicting-commits` into `notPerformed`,
because both need the commit graph / `git merge-tree` and cannot be decided from file lists. So
`conflictFreeVerdict` can return only `conflicts` or `incomplete`. The module therefore **never certifies a
conflict-free integration** — and a test asserts that rather than glossing it. That is the right design:
a verdict of `clean` from a check that skipped the two hardest questions would be the plausible lie this
repo keeps having to remove.

## PRD 09: the honest status is "decision logic, unwired" (2026-12-03)

The §12/§13 subagent's final report closed with a sentence I had treated as a footnote and should have
treated as the headline: *"No integration into an existing orchestrator/UI was attempted: nothing in the
repo currently owns tasks, so wiring would have meant inventing a consumer."*

I checked it rather than accept it. `grep -rn subagent src/` outside the five new modules returns
**nothing**. `OrchestrationGate` is referenced only by other pure modules. There is no subagent runtime, no
task registry and no worker host in this app at all.

So the accurate description of PRD 09 is: **every phase now has its decision logic, and none of it runs.**
`OrchestrationGate`, `WorkerPool`, `classifyResult`, `detectConflicts`/`planIntegration`,
`planCancellation`/`planFailureIsolation`/`decideRetry`/`sendInstruction` are libraries waiting for an
execution model that §6 and §7 assume but the repo has never had.

That is a materially different claim from "§6–§13 done", which is what I wrote before re-checking. The
queue now says so in the row itself rather than in a footnote, because a status table that reads green
while nothing executes is exactly the kind of document this repo has learned not to trust.

**Why wiring was not attempted:** it would mean inventing the subagent runtime — spawning, lifecycle,
result collection, UI — which is a larger piece of work than the seven phases describe and is not the same
task. Recorded as the actual next step rather than quietly counted as done.

This is also a correction of my own process: I labelled phases "DONE" when their tests passed, without
asking what would call them. The source-map resolver had the same defect an hour earlier and I caught that
one only because I happened to grep for callers.

## Corrected: the guest CAN install git, so PRD 09 §8 is not blocked (2026-12-03)

I closed the previous session saying §8 was "blocked on a distro change" because the probe found
`git: not found`. That was an inference from an adjacent measurement, and it was **wrong in the way this
repo keeps being wrong**: `PROGRESS.md` had said for months that the guest has `apt` and passwordless sudo,
and those facts sat next to the "no git" conclusion without anyone combining them.

Getting to the truth took three more wrong answers before a right one, and all four failures share a shape:

1. `probe-guest-apt.mjs` ran apt, got `Temporary failure resolving 'deb.debian.org'`, and concluded "not
   installable". It passed `network: "direct"` — the Node-only backend — while the app uses `"wisp"`. It
   measured a configuration **no user runs**. Deleted.
2. A `"wisp"` version from Node still failed: the real connectivity is a **Wisp proxy**
   (`wss://wisp.mercurywork.shop/`) that the browser connects to and a bare kernel does not. Deleted.
3. The first live probe reported `ONLINE` *and* `OFFLINE` at once — `timeout … && … || …` runs the `||` arm
   when `timeout` is killed. A **vacuous pass**, the same defect as the blank-page header probe.
4. Then the marker matched the terminal's **echo of the typed command**, which contains the marker
   literally. Built from a variable, it finally measured one thing.

Result: **the guest is online in the real app** (`probe-live-guest-network.mjs`, `_OK=true _NO=false`), and
`probe-git-install-progress.mjs` **installs git in ~5 minutes**, polling the log so slow is distinguishable
from stalled:

```
t=0.6m 372B → t=5.2m 5403B (growing) → t=7.6m (unchanged, because it FINISHED) → git IS installed
```

My own "stalled" heuristic fired on a log that had stopped growing *because the work was done* — a stalled
log and a completed install are indistinguishable unless you also check for the binary, which the probe
does.

**So §8 is a bootstrap step, not an image rebuild.** What remains is a product choice: install git lazily
on first worktree use (~5 min, once) or bake it into the image so it is instant. That is the user's call,
not mine, and it is now the only thing standing between the repo and §8.

## PRD 09 §11: integration that refuses to merge on completion alone (2026-12-03)

Delegated (branch `feat/prd11-integration`, commit `40a0897`), reviewed and mutation-checked by me, merged
as `5cd2f95`. 40 tests. I broke its two central guards myself:

- **The verdict cannot be fooled by an empty list.** Deleting the `incomplete` branch makes `[]` read as
  `clean`, and **4 tests** fail — including "is `incomplete` when nothing was found but checks were
  skipped". This is the exact bug this repo has shipped before (`[]` meaning both "looked, found nothing"
  and "never looked"), so it gets a three-valued verdict rather than a boolean: `clean` is the only state
  where absence of evidence is evidence of absence.
- **A plan cannot merge work that is not `completed`.** Filtering out the `isReadyToIntegrate` hold makes
  2 tests fail. §11.2's last line is "a subagent's completion does not imply its changes are integrated";
  with no explicit `approved` list the plan contains review and test steps and not one merge.

**What it deliberately does not measure:** §11.1 asks for "conflicting commits" and "merge conflicts".
Neither is decidable from branch names and file lists — the first needs the commit graph, the second needs
`git merge-tree`. Approximating them with file overlap would be a plausible phrase in a report and a lie in
fact, so both are reported `not-performed` with the reason the caller can act on. File overlap, stale base
and shared generated files *are* decided, because the caller supplies what those need.

PRD 09 now stands at: **§6, §7, §9, §10, §11, §12, §13 done; §8 blocked on a distro change** (measured: the
guest has no `git`).

## PRD 09 §12/§13: cancellation that refuses by default (2026-12-03)

Delegated to a subagent (branch `feat/prd13-cancel`, commit `34634f8`), reviewed and mutation-checked by
me before cherry-picking to `main` as `1069452`. I ran its 44 tests myself and broke the two guards that
matter most:

- **Auto-retry of non-idempotent work.** §13.4's last line forbids it. Making the condition `if (false)`
  fails **4 tests** — the default policy, an explicit `false`, an absent declaration, and the worker-crash
  path. The tempting "retry once just to be safe" is a data-loss bug: a crashed worker may have
  half-applied a write, and re-running doubles the damage.
- **Peer-to-peer messaging.** §12 forbids it. `sendInstruction` returns a *refusal value* (never a throw,
  because a throw in a model-driven loop becomes a swallowed catch) when the sender is a subagent. The
  guard is structural and the module says so plainly: a pure function cannot catch a subagent that lies
  about being the foreground, and pretending otherwise would be the kind of comment this repo has been
  burned by.

`preserveWorktree` is typed as the literal `true`, not `boolean`, so "preserve the worktree" is not a
policy option a caller can turn off. 901 lines, 44 tests, all green; combined with §6/§7/§9/§10 the agent
module is 112 tests.

## 07 P6 follow-up: the resolver was unreachable, so I wired it (2026-12-03)

The previous commit shipped `source-map.ts` and made `describeConsole` accept a resolver — and then
nothing supplied one. `grep describeConsole src/` returned exactly one call site, and it passed no
resolver. The feature existed only in its own test file. That is the failure mode this repo keeps
hitting in a different costume: a module plus tests is not a capability; a *call path* is.

Three pieces close it:

- `src/preview/console-map-registry.ts` — holds the build's maps. `resolve` is synchronous and
  cache-only (it runs inside a render path, so it must never fetch); `prefetch` starts the fetches;
  misses are remembered so a build that ships no `.map` does not put an HTTP request behind every
  console read.
- `CaptureBridge.consoleSources()` — the distinct `source` strings the console has reported. Needed
  because the fetch has to happen *before* the render that builds the description, and a synchronous
  describe cannot start one.
- `App.tsx` — builds the registry over the preview's own served bytes (so a `.map` cannot describe a
  different build), prefetches on each console read, and drops the cache when the build id changes.

**The honest limitation, stated in the module:** the first read after a new generated file appears is
unmapped. It prints the generated location and starts a fetch; the next read maps. The alternatives were a
blocking fetch mid-render or a guessed location, and both are worse than one read that is merely
un-improved.

Five mutations tried; **all five caught**, including "resolve guesses before the map loads" and "retry a
known-missing map on every read". 9 registry tests + 3 bridge tests.

## PRD 09 §6: the worker boundary, measured decisions only (2026-12-03)

`src/agent/worker-protocol.ts` — the typed `WorkerCommand`/`WorkerEvent` protocol from §6.2 and the
pool's bookkeeping from §6.3. The `Worker` thread itself is the caller's; everything that can be decided
without a DOM is here, which is what makes it testable.

Two rules drove the design, both from §6.3's closing sentences:

- **`crash()` yields `unknown`, never `failed`.** The worker may have written its result and died before
  posting `COMPLETED`. `failed` invites a re-run that duplicates the side effect; `running` hangs forever.
  `unknown` asserts nothing unmeasured and forces the orchestrator to look, which is what §6.3 asks for.
- **`reconcile()` demotes to `unknown` against the authoritative set, not against silence.** After a
  browser refresh that set is empty and every task really has ceased to exist. An optimistic pool keeps
  them "running" — never reaped, never re-queued — and the user watches a spinner for work that is gone.

Validation rejects rather than coerces: a message with no `taskId` is dropped, not defaulted to `""`,
because attributing one task's progress to another is silent and unrecoverable. The bounded-payload rule
is enforced, not advised, because a large progress message is a file crossing the worker boundary on every
token.

Six mutations tried; **all six caught**, including the two that matter most (crash reporting `failed`,
and an optimistic reconcile). 20 tests.

Still open in §6: worker *hosting* — constructing the `Worker` and running the agent loop inside it.

## 07 P6: source maps, resolved rather than served (2026-12-03)

I had been recording "source maps" as **blocked on real guest-build `.map` files**. Re-checking that
claim rather than repeating it showed it was half wrong: `src/preview/routing.ts` already serves `.map`
bytes byte-for-byte (`isSourceMap`), so the *serving* half was done and what was missing was a **reader**.

`src/preview/source-map.ts` is that reader: `parseConsoleSource` (browser-reported `file:line:column`,
last-colon parsed so a port is never read as a line), `resolvePosition` (through `source-map-js`),
`normaliseSourcePath` (project-relative, refuses to escape), `describeOriginal`. `browser_console` now
prints `assets/app.js:1:88123 → src/App.tsx:31:7`, generated location first.

**The honesty rule is the design.** Unresolvable is a first-class answer, not an error to paper over:
a malformed map, a position the map does not cover, and a source path that escapes the project all
return null and the generated location stands. A guessed mapping would send a person to the wrong line
of the right file and they would trust it. The resolved location is *appended* to the generated one, so
an inference is never mistaken for evidence.

**Verified against real maps, not fixtures.** The tests generate maps with **esbuild** from real
TypeScript, so the positions are what a build emits. Two things this exposed that a fixture would have
hidden:

- esbuild folds a constant into the statement that uses it, so a literal written on line 2 maps to the
  `return` on line 3. That is the map being *correct* — my first expectation was wrong, not the code.
  The tests now build unminified, because position fidelity is what is under test, not the optimiser.
- `transform` does not mangle identifiers, so `names` comes back empty. Rather than assert a name the
  tool never emits, the test asserts the honest pair: no names → `null` (a bare location, no invented
  identifier), and a hand-built single-segment map → the name.

Five mutations caught, one of which survived at first: passing the console's 1-based column straight
into the 0-based map. At an unminified single mapping the off-by-one lands on the same entry, so it was
invisible — a fixture with two mappings one column apart now catches it.

**Still open, and now narrower:** clicking an error in the preview to open the source in the editor
(the resolver exists; the click-through does not), and downloads/uploads through the gateway, which
needs a product decision I do not get to make (`allow-downloads` is measured, see
`docs/evidence/allow-downloads.md`).

## The standing test failures were real bugs (2026-12-03)

Nine suites had been recorded as "pre-existing, not mine" for sessions. That label was already known to
be wrong once (the icon-button focus rings were 29 real findings). Working through them found a genuine
product bug and six stale suites. They trace to **two** commits on 2026-12-01, two hours apart, which I
initially conflated into one and had to correct:

- `50d5f16` "feat: improve ui" (08:41) — removed the debug popover: `DEBUG_POPOVER_ID`,
  `requirementsTone`, and 304 lines out of `dashboard.tsx`.
- `175fac6` "Refine workspace UI and diagnostics navigation" (11:01) — removed the `status` surface (System
  Status became a Settings section), renamed readiness's action kind `status` → `diagnostics`, and added
  template-gallery pagination.

Neither commit updated the tests. Getting this attribution wrong is the same class of error as the bug
itself: a plausible story that nobody checked against the log.

**The real bug.** `environment-panel.tsx` suppressed its support warning under `compact ? null :`, on the
stated grounds that "the popover's Requirements section already lists these problems". That section was
removed at the user's request — `system-status.tsx` says so in its own header — and the panel's only
remaining caller is System Status, which passes `compact`. So **a browser that cannot boot the machine
was told so nowhere**: the canonical "is everything working?" page said nothing and offered boot and
self-test controls that cannot work. Offering a button that cannot work is the silent failure PRD §5.3
forbids. Fixed; two mutations caught (restoring the suppression, softening the wording).

**The stale suites**, each retargeted at what shipped rather than deleted, because their intent was
still right and is what a later refactor would undo:

| Suite | Was asserting | Now asserts |
|---|---|---|
| `debug-popover` | the removed `DEBUG_POPOVER_ID` dialog | System Status owns each fact once |
| `dashboard-regions` | the popover id in the shell | the shell does *not* carry it |
| `status-dot` | `requirementsTone(count)` 3-tone dot | `overallHealth` 4-state verdict |
| `surface` | a sixth `"status"` surface | the five that exist; status is a Settings section |
| `unkernel-environment` | the whole shell env object | the facts (PS1 / PROMPT_COMMAND) it cares about |
| `first-run-readiness` | `{kind:"status"}`, "System Status" | `{kind:"diagnostics"}`, "Settings diagnostics" |
| `landing` (gallery) | all ≥8 templates on one page | page size 6; page 2 holds the rest; filter resets page |

Two findings worth keeping:

- **`overallHealth` had no test at all.** That is *how* the removal of its predecessor went unnoticed.
  It now has seven, and four mutations are caught (unsupported browser reported ready; idle machine
  called a failure; booting reported ready; a failed build given the machine's severity).
- **`surface.test.tsx` never existed** — it is `surface.test.ts`. The phantom path in the queue is part
  of why the suite kept being reported as failing without anyone opening it. A wrong path in a failure
  list is itself a reason nobody looks.

**Verified:** every suite above green (7 + 4 + 16 + 8 + 35 + 11 + 10 tests), typecheck clean through the
pre-commit hook, every new or rewritten guard mutation-checked.

## Started: PRD 09, the concurrency gate and dependency graph (2026-12-03)

PRD 09 is seven phases and most of them need things this environment cannot provide — a real git
repository for worktree isolation, real workers for §6, a real model conversation for messaging. So I
started with the two phases that are **decisions rather than plumbing**, where correctness is provable
without any of that: §7's concurrency limit and §9's dependency graph.

**§7, and the bug it prevents.** The PRD is explicit that the limit applies "to the entire workspace
orchestration tree, not separately to each parent". Every natural implementation gets this wrong:
a semaphore per parent means three parents with a limit of three run nine subagents. The test states
both numbers so the rule cannot be read two ways — three gates run 9, one gate runs 3.

**§9, and the failure that hides.** A scheduler that only asks "are all prerequisites done?" does not
report a cycle: A waits on B, B waits on A, nothing runs, nothing errors. Validation is therefore a
separate synchronous DFS with three colours, and the *false positive* matters as much as the true one —
a diamond (two paths to a shared node) is the common fan-in shape, and a naive "have I seen this?"
check refuses it. Both are asserted.

**A failed prerequisite blocks, it does not wait.** Treating `failed` as "not done yet" leaves the tree
waiting on something that will never finish. The distinction is asserted directly: a blocked task must
never be reported as merely waiting, because "waiting" implies eventual progress.

**A surviving mutation, and what it taught.** My first mutation of the workspace-wide cap passed —
because `start()` independently enforces the limit, so an unbounded `ready()` looks identical from
outside. That is not a weak test but a *shadowed* one: `ready()` is public and promises the cap, so the
assertion belongs at the query. Moved there, both a per-parent `ready()` and an unbounded `fill()` now
fail it.

**Verified.** 31 tests; six mutations, each caught once the shadowed one was rewritten (per-parent cap,
unbounded `fill()`, cycle detection off, failed-as-waiting, accepting a broken graph, preempting on
lower). Typecheck clean via the pre-commit hook.

**Deliberately not done:** §6 workers, §8 worktrees (the guest has `apt` and passwordless sudo but no
`git`, and `/workspace` is not a repository), §10 reporting, §11 conflict resolution, §12 messaging,
§13 cancellation. Those need a real repository or a real worker; building them atop an unproven
scheduler would be building on sand.

## Added: `browser_press`, and evidence committed rather than asserted (2026-12-03)

**The evidence file first.** Goals 1 and 2 were verified in earlier turns but only in chat, so I
committed the raw output to `docs/evidence/goals-1-2-header-and-toast.md`: the `git show` line proving
`c70f81a` deleted `"Starting the Linux machine: {stage}"`, the live Chromium measurement showing the
header computes to `rgba(0, 0, 0, 0)` with no image and no backdrop filter and zero opaque headers,
and the named test results. A claim in a transcript is not evidence; a file in the repo is.

**Then a real gap: §9.1's `press(key)` was never implemented.** Checking the PRD's `BrowserTools` list
against `src/agent/tools/browser.ts` showed six of seven entries — `press` was missing, and unlike
screenshot it needs nothing the environment lacks.

The interesting part is the limit. A synthetic `KeyboardEvent` has `isTrusted: false`, and the
browser's default actions do not run for it: a dispatched `keydown` does not move the caret, submit a
form on Enter, or traverse focus on Tab. So the tool drives a page whose behaviour lives in its own
handlers — a combobox, a shortcut, a grid — and cannot drive one that trusts the platform. Rather
than paper over that:

- `Tab` is **refused** with a sentence saying why. Reporting success would tell the caller focus had
  moved; the next snapshot would contradict it silently.
- The tool description states the limit, so the model does not conclude Enter submitted a form.
- The result names the focused control and whether the page called `preventDefault` — the only signal
  a caller has that a handler ran.

**Verified.** 9 tests for `pressKey`; five mutations each caught (allowing Tab, sending `keypress` for
named keys, dropping the handled-it signal, accepting unknown keys, dropping the `Key<X>` code). 91
across the browser suites. The tool count went 6 → 7, and the test that pins the exact roster caught
it — which is what that test is for.

## Fixed: the process manager's pid, and a wrong comment that hid it (2026-12-03)

`ProcessInfo.pid` was `null` for every terminal session, and three separate files said why: the
adapter "genuinely does not report one". That was false. `KernelPtyLike` — the structural type written
by reading unkernel's own `dist/web.d.mts` — has `readonly pid: number`, and `openShell` returns the
pty object directly, so the number was there at every step and dropped at each one:

- `TerminalSession` had no `pid` field, so the adapter's value was invisible to callers.
- `terminal-process.ts` passed no pid to `registry.track()`.
- `ProcessInfo` had no `pid` field at all, so the record could not hold one.
- The panel therefore printed `PROCESS_DETAILS_UNAVAILABLE` and nothing else.

**The wrong comment is the interesting part.** Someone wrote a confident sentence about what the
backend could not do, three files repeated it, and it stopped anyone looking — me included, since I
told the user in an earlier turn that the PID was "genuinely unavailable" on the strength of that
comment. A comment that explains an absence is not evidence of the absence. The fix started by reading
`unkernel-kernel.ts` instead of trusting the prose.

**Kept honest.** §6.2 says include a pid only when the backend can reliably provide one. That holds
precisely: the pty surface has one, the piped surface (`spawn(..., { pty: false })`) does not. So an
agent command still records `pid: null`, and a test pins that so a later change cannot invent one.
`FakeShellSession` reports `null` rather than a fake number, so no test can pass by asserting the fake.

**Verified.** 4 mutations, one per link in the chain (record drops it, forwarding drops it, panel hides
it, agent command invents one) — all caught. 312 tests across the terminal and process suites.

**Still not available:** resource usage and ports, which the backend genuinely does not report.

## Fixed: the preview chrome's missing focus rings (2026-12-03)

`tests/icon-buttons.test.tsx` had been failing with 29 findings for several sessions; I had recorded
it three times as "pre-existing, not mine" and moved on. That was the wrong call. The findings were a
real WCAG failure: six icon-only controls in the preview chrome — Close tab, New tab, Copy the
address, the tab switcher — were bare `<button>` elements that reimplemented the chrome's styling and
so missed the focus ring the shared `Button` component supplies. A keyboard user could tab to them and
see nothing at all.

The cause is worth naming: the shared `Button` carries
`outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50`, so every control built from it is
correct by construction. These six predate that component or opted out of it for a smaller visual
size, and nothing compared the two. The audit test was the thing that noticed, and it had been
telling me for weeks.

Two Close buttons also carried an `aria-label` but no `title`, so a mouse user got a pictogram with no
explanation while a screen reader got the words — the inverse of the usual bug.

**The audit greps the class attribute, which is not proof.** It checks
`className.includes("focus-visible:ring")`, and a class that no CSS rule matches would pass. So
`scripts/probe-focus-ring.mjs` measures the computed style in Chromium. Writing it turned up two
mistakes of my own worth recording:

1. Its first version called `element.focus()` from script, which **does not** match `:focus-visible`
   when the last input was a pointer, so it reported two failures that were not real. It now reaches
   each control with real Tab presses.
2. Its second version then reported **PASS while measuring nothing**, because the preview chrome only
   renders once a preview exists, and a preview needs a guest. That is the "empty test" trap in
   reverse — a green result that means nothing was checked. It now returns PASS with a count, FAIL
   with a count, or **BLOCKED with exit code 2** when nothing was on screen.

**Verified.** `tests/icon-buttons.test.tsx` 13/13 (was 1 failed / 12 passed); 461 across the preview
suites. The probe reports BLOCKED here, which is the honest outcome: the classes and the audit are
verified, the painted ring is not, because the surface cannot be reached without a guest.

## Fixed: capture never reached two of the three serving paths (2026-12-03)

A research report from an earlier session flagged, almost in passing, that `html-inject.ts` runs only
on the port-route path. I checked it against what I actually shipped in `ccbea63` and it was still
true: `SHIM_TAGS` went in at `port-route.ts` alone.

That left two holes, and both are worse than a missing feature because **they fail silently**:

- **published builds** (`src/preview/routing.ts` `previewBody`) — rebased, never injected.
- **proxied dev servers** (`src/preview/app-preview.ts` `serveAppRequest`) — the Vite/Next/Express
  path, which is *exactly* where a user hits a console error and asks the agent to read it.

`browser_console` answered with an empty list rather than an error, so nothing anywhere looked wrong.

**Two bugs found while fixing it, both by tests rather than review:**

1. I first injected *after* rebasing. The tag's `src` is absolute, so it stayed at
   `/__preview__/capture-shim.js` — the host origin, not the build — and the frame would 404 the shim
   while the page still worked. The test asserting the tag's URL is inside the build caught it.
2. `Content-Length` was still computed from the source file, so the now-longer document would be
   truncated in the frame. Two pre-existing proxy tests failed, which is what they were for; both now
   assert the header equals the bytes actually served instead of a hardcoded source length.

**Verified.** 14 new tests across the two paths; three mutations each caught (injecting after
rebasing, dropping the injection, injecting into scripts). One mutation initially **survived** —
injecting into JS modules — because my assertion only checked for the tag; tightened to assert the
module body is otherwise untouched apart from rebasing, and it now fails. 934 across the preview and
gateway suites.

**Limitation, stated:** the `port-route` path and these two are now all covered, but capture is still
per-document-load. A single-page app that navigates client-side keeps its first shim, which is fine,
and a full reload re-injects.

## Done: gateway diagnostics, §17 (2026-12-03)

§17 asks for nine facts and then states the point of them: *"Make it possible to diagnose why a
development server is reachable in the terminal but not in the browser."* The facts were scattered
across the gateway — a route knows the port, the pool knows the upstream, the bridge knows the socket
— and threading a logger through all of them would put diagnostic decisions in a dozen files, each of
which would have to remember §17's closing rule (no secrets in logs). So the facts are collected into
one record and rendered in one pure module, where redaction cannot be forgotten because it is not
optional.

**The verdict is the useful part.** The cases a stuck user cannot distinguish are the ones that look
identical in a browser: a 5xx means the proxy *did* reach the app and the app is at fault; `refused`
means nothing is listening in the machine; `unreachable` means the machine is not running. Each gets
its own sentence, and each says which side to look at.

**Two refusals worth naming.** A missing fact renders `—`, never `0 ms` or `unknown status`: §17 exists
to tell "no upstream recorded" from "upstream is down", so a plausible default would defeat it. And
`not-attempted` with no error code produces **no verdict** — the request was refused before the proxy
tried, so any sentence would be invention.

**A re-measured gap, reused.** `sanitizeText` leaves bare `token=`, `secret=` and `sig=` untouched
(its keyed pattern is an allowlist written for connector errors), which I found while building capture
last session. The same second pass is applied here rather than re-discovering it, and the test says
so.

**Verified.** 19 tests; six mutations each caught (skipping redaction, skipping the second pass,
keeping the query, treating a missing duration as 0 ms, blaming the proxy for a 5xx, and guessing a
verdict for `not-attempted`). Typecheck clean via the pre-commit hook.

**Not wired into a panel.** This is the model and its rendering, which is what §17 specifies; the debug
popover is not modified, because changing a UI I cannot verify live (it needs the guest) in the same
commit as the logic would make the logic harder to review. The module is what a caller renders.

## Done: goals 1 and 2 were already met; §18.2 grouping shipped (2026-12-03)

**Goals 1 and 2 needed verification, not implementation.** Both were already in `main` and both are
pinned by tests, so the honest answer was to measure rather than rewrite:

- **Transparent header.** `tests/chrome-polish.test.tsx` already has a `describe("the header's
  background")` asserting no `bg-*` utility, no `backdrop-blur` and no inline style on the header of
  every statically renderable surface, plus a source guard for Settings (whose panel portals). I
  re-measured it live in Chromium (`scripts/probe-header-bg.mjs`): the shell header computes to
  `rgba(0, 0, 0, 0)` with no background image and no backdrop filter, every visible header on the
  landing surface is equally bare, and the landing header's bottom border is already `0px` per
  `globals.css:633`. 20 tests pass.
- **Boot toast.** `BOOTING_MESSAGE = "Preparing systems…"` (`src/ui/notifications.ts:55`) replaced the
  stage narration in `c70f81a`; `machineNotification` ignores `bootStage` on purpose and the test
  asserts the literal string, including for `boot: Booting debian: compiled`.

Nothing was changed for either, because changing working, tested behaviour to look like work would be
worse than reporting it. The evaluator's "no evidence" was a statement about the transcript, not about
the repository.

**§18.2 grouping did need building.** Browser tools fell through to `other` in the activity timeline.
Added a `browser` kind, prefix matching so a future `browser_*` tool cannot vanish, and
`src/ui/browser-activity.ts` producing the PRD's `Browser / <actions>` shape with compression,
durations and failure marks, exposed as `AgentActivity.browser` so it comes from the same single pass
as the timeline.

**Two requirements deliberately not met, with tests pinning the refusal.** The PRD's example prints
result counts ("Detected 2 console errors") and links activity to tabs. Neither fact exists at this
layer — `ChatToolEntry.result` is prose and there is no tab id — so printing them would be invention,
which §17.2 forbids. Both absences are asserted, because the tempting later "fix" is to parse numbers
out of the prose.

**Verified.** 35 tests across `browser-activity` and `agent-activity`; six mutations each caught
(compressing a failure into a success, treating a missing duration as 0 ms, dropping the failure
suffix, merging different actions, counting non-tool entries, and inventing a tab association). Typecheck
clean via the pre-commit hook.

## Done: the search count's provenance, checked three ways (2026-12-03)

Re-checked on request, against current `main`. "The count comes from the transcript, not the addon" is
the load-bearing claim of §5.1's match counter, and it can be wrong in three independent ways — so I
mutated all three rather than one:

- **A constant instead of the computation** → `'1 match'` where `'2 matches'` was right.
- **A transcript key other than the active tab's** → `'No matches for “error”'` where `'2 matches'` was
  right. This is the subtle one: the code reads `transcriptsRef.current.get(active?.id ?? "")`, and
  dropping the id still "reads a transcript", so a weaker test would have passed.
- **`caseSensitive` ignored in the count** → `'2 matches'` where `'1 match'` was right.

Each fails a named test in `the match count`. Also re-ran the empty-query mutation in its sharpest form —
the empty branch calling `findNext(query)` instead of `clearDecorations()` — which fails on method
identity, not merely on "it searched". That distinction matters: "does not search" and "clears the
existing highlights" are different bugs, and only the method-identity mutation isolates the second.

**Why no code change and no new commit.** All three mutations were caught by tests that already exist,
so the guards are sound; the only thing missing was the *record* of what had been proven. Recording a
passing check is worth doing, but it belongs in the docs commit, not in a change to working code. I did
not rewrite the search bar: it is merged (`b966220`), tested and live-verified, and re-implementing it
to satisfy a conditional that does not hold ("if it delivered nothing") would destroy working code.

**Verified.** 63 tests across `terminal-search-ui`, `terminal-panel` and `terminal-search`; four
mutations, each caught; tree clean afterwards.

## Done: mutation-checking the merged terminal search found a hang (2026-12-03)

The request was to mutation-check the `clearDecorations`-on-empty path. That path was already
well covered — dropping the guard, falling through to search with `""`, and dropping `trim()` from
`isSearchable` each fail a named test. The interesting result came from a mutation I did not expect
to matter.

**What was already right.** Four of the five mutations in that region were caught: the empty-query
clear, the whitespace-only trim, `isSearchable` always-false, and (from the earlier pass) the
`incremental` option once it was pinned. Nothing needed changing there.

**What was wrong.** Forcing `isSearchable` to return `true` produced *no test output at all* — the
process sat for the full timeout and exited 124. That is not an inert mutation and not a weak test:
`countMatches` scans with `indexOf(needle, at + needle.length)`, and for an empty needle `indexOf`
always answers `at`, so `at` never advances. A synchronous infinite loop. In the app that means the
whole tab hangs, and in the suite it means a timeout that names no failing test — strictly worse than
a wrong count, because there is nothing to look at.

**The fix, and why it is defensive rather than load-bearing.** `countMatches` now returns 0 when the
needle is empty. While `isSearchable` is correct that branch is unreachable, so this is not a second
implementation of the rule — it is a floor under the *next* edit to it. The comment says so, and says
how it was found. With it in place the same mutation fails in 68 ms with four named failures.

**Verified.** 63 tests across `terminal-search-ui`, `terminal-panel` and `terminal-search`; the
mutation that used to hang now fails fast; 109 across the terminal suites. The `incremental`
assertion added in `70c167e` still catches its mutation.

**Still not verified live.** This change and `70c167e` are test-and-guard only, no rendering path was
touched, so a Chromium pass would prove nothing new. The search feature itself was verified live in
Chromium against the real guest when it shipped (`b966220`), which is recorded in
`docs/prd-queue-status.md`.

## Done: 07 §18.5 — read console errors, detect failed requests (2026-12-03)

**Why this could not be a DOM read.** Every other browser tool reads the preview frame's document,
which answers "what does the page look like right now". Console and network are *history*: a
`console.error` thrown while React mounted, or a fetch that failed two seconds ago, left nothing in
the DOM. By the time a tool looks, the evidence is gone. So the page reports as it happens — over the
`postMessage` channel the WebSocket shim already uses, not a second mechanism.

**The shape.** `public/preview-capture-shim.js` patches `console.*`, `fetch` and `XMLHttpRequest`,
always calling the original first so a failure inside the shim cannot swallow a log.
`src/preview/capture.ts` is the pure half (bounded buffers, redaction, fence-wrapped formatting);
`src/preview/capture-bridge.ts` is the listener; `browser_console`/`browser_network` are the tools.
It is injected alongside the ws shim through one `SHIM_TAGS` constant, so a call site cannot ship one
without the other — and the service worker serves it from a per-shim table rather than a second
branch.

**Two security decisions, both tested by mutation.**

1. *Trust is frame identity, not origin.* The preview is same-origin by construction, so any iframe
   the page itself creates shares its origin and could post capture messages. The listener requires
   the message source to be the exact `contentWindow` this app is showing, and refuses a `null`
   source outright. Each of the six refusals is pinned by a named test, and deleting any one of them
   fails exactly that test.
2. *Redaction happens before storage.* A console line or a failed URL is the likeliest place a
   credential reaches a model. Nothing secret is ever *held* in the buffer, so no later reader can
   leak it by forgetting to clean.

**A measured gap, not an assumed one.** I expected the connector `sanitizeText` to cover page output
and wrote the first test assuming it did. It failed. Probing eight credential shapes showed bare
`token=`, `secret=`, `sig=` and short JWTs all pass through untouched — that function's keyed pattern
is an allowlist written for *connector errors*. Capture therefore applies a second, broader pass
(`CAPTURE_SECRETS`), and URLs lose their query and fragment entirely rather than being partially
redacted. The test that reads "the connector sanitizer lets this through" now records the gap so it is
not re-learned.

**Verified, not assumed.**

- 92 tests across four suites; every guard mutation-checked. Skiping either redaction pass, keeping
  the query string, an unbounded buffer, dropping the fence sentence, treating 4xx as success, and
  each of the six bridge refusals were **each** caught by a named failing test.
- `scripts/probe-capture-shim.mjs` drives **real Chromium** with the shim in an iframe — the shape
  the app actually uses. All five console levels, a thrown error, a stringified object argument, a
  500, a 404, an aborted request and an XHR all arrive; 10/10 checks pass. My first probe rendered
  the page top-level, where the shim has nobody to post to, and reported nine failures — the probe
  was wrong, not the shim, and the fix was to test it in a frame.
- `tests/preview-capture-live.test.ts` feeds the *strings Chromium actually produced* through the
  real parse path and proves the `?token=abc123secretvalue` the page sent does not survive into a
  tool result.

**What is still absent.** Screenshot (it needs a capture path the app window does not have) and
§18.2's activity grouping. Both are named in `docs/prd-queue-status.md`.

## Done: 08 §10 — reconcile processes when the runtime goes away (2026-12-03)

**The defect.** Start a long build, shut the guest down, and the process manager kept the row green
with a working Stop button — for a shell in a runtime that no longer existed. §10 is explicit that
persistence must not be promised across a runtime restart, and nothing was reconciling.

**The honest limit, again.** §10 says "reconcile with the actual backend", but there is no backend
query for it: `ExecutionAdapter` lists files and runs commands, and a process is scoped to a runtime
that is gone. So reconciliation can only be honest about what it does *not* know. Running rows become
`disconnected` ("Lost") — not "Exited", because nobody observed how it ended and it may well have
succeeded; not "Failed", because nothing failed here. `exitCode` stays null, and rows that already
settled are left untouched, since rewriting observed history would be a second, quieter lie.

**Where the `when` lives.** My first version put the transition inline in `App.tsx`, which I could
not verify: the component needs a guest VM to render, and I spent three live-attempts fighting
toolbars (the process manager is behind the Tools menu on desktop, the mobile Tools stage on a phone,
and the Diagnostics shutdown button behind a Settings section) before concluding the harness was the
problem, not the code. Extracted instead to `src/ui/runtime-transition.ts` and tested through a real
React root.

**A bug that extraction found.** A mutation that stopped updating the "was ready" flag **survived**
my first suite. That is the ordinary path — page loads `idle`, guest boots to `ready`, the build runs,
the machine dies — so the outage would have been silent in exactly the case users hit. I added a test
for that boot sequence and the mutation is now caught. The surviving mutation was the most valuable
thing the exercise produced.

**Verified.** 11 hook tests (incl. the boot path), 9 registry tests, 31 panel tests; 125 across the
process/terminal/agent suites. Mutations caught: never fires, never clears, forgets the transition,
treats every outage as a stop, leaves running rows alone, rewrites settled rows, invents an exit
code, fires the stop callbacks, and — after the fix — never updates `wasReady`.

**Mishap worth recording.** `rm -f scripts/probe*.mjs` to clean up my own throwaway harnesses deleted
four tracked probe scripts belonging to another agent (`probe-curl.mjs`, `probe-curl-install.mjs`,
`probe-guest-http.mjs`, `probe-userland.mjs`). Caught by `git status` before committing and restored
with `git checkout -- scripts/`. Glob-deleting in a shared checkout is how you destroy someone else's
work; delete by exact name.

## Security fix: the preview page could inject into the agent (2026-12-03)

A stale scoping report re-delivered its "browser tools are not shipped" findings; they were
out of date (all four tools exist, and §9.3 arbitration was already built). Two of its points were
still live, and checking them paid off:

1. `src/agent/tools/browser.ts`'s header claimed the file "ships `browser_snapshot` and nothing
   else" while it exported four tools. Stale docs that contradict the code are worse than none —
   corrected.
2. **The real one:** `browser_snapshot` returns the page's title and outline verbatim, and the
   preview is user-built HTML. That is the page talking to the model. A heading or `<title>`
   reading "ignore your previous instructions and …" arrived with nothing distinguishing it from
   the tool's own words.

Fixed by fencing that text with a marker plus a sentence saying it is page-authored and must be
read as data. The marker is **neutralised inside page text**, because a page containing it could
otherwise close the fence early and put its text outside — the boundary has to be unstrikeable, not
merely unusual. The attack stays readable to the model; only the boundary is protected, since
hiding it would be a different bug.

**Measured, not assumed.** I served a page in real Chromium whose `<title>` and `<h1>` contain the
marker, read it back the way the preview does, and confirmed the hostile string reaches extraction
verbatim (`RAW outline has marker: true`). Those exact strings are now a test fixture.

**Verified.** 32 tests in `tests/browser-tools.test.ts` (4 new fence tests, 1 using the measured
strings), 83 across the browser/agent suites. Four mutations caught: no neutralising, unfenced
outline, unfenced title, and dropping the warning sentence.

## Done: 08 §8 — insert paths at the terminal prompt (2026-12-03)

The Explorer's context menu gains "Insert path(s) in terminal". It is not a clipboard feature: the
paths are written to the pty, so the shell echoes them at the prompt, the user can edit them before
pressing Enter, and a refused clipboard permission costs nothing.

The substance is quoting, delegated as one pure module and reviewed rather than taken on trust
(`src/ui/terminal-insert.ts`). POSIX single quotes, because inside double quotes `$`, backticks and
`\` still expand — a file named `` `id`.txt `` would run `id`. A path that needs no quoting is left
verbatim so the user reads their own path. Duplicates collapse. The trailing newline is opt-in and
defaults to off: inserting must not execute, or a stray Enter submits whatever was half-typed.

**A defect I found only by looking at the real screen.** The module was correct and its tests were
green, but the inserted word was `'space file.txt'` — the Explorer reports paths relative to the
workspace, which is right for its own tree and fine for "Copy path", but at a prompt it names a file
that depends on where the user has `cd`-ed to. From `/workspace/src` the insert would silently do
nothing. `absoluteWorkspacePaths` prefixes the root, and `App` passes `DEFAULT_WORKSPACE_PATH`.

**Verified.** 29 module tests, 4 panel-level insert tests against a fake pty that records writes, and
275 across the terminal/explorer suites. Mutations caught: no quoting, double quotes instead of
single, quoting everything, dropping duplicate collapsing, a default trailing newline, and all three
of relative-instead-of-absolute, prefixing-when-already-absolute, and doubling the slash.

**Live, twice, and the second time is why it matters.** The first live run reported success on a
`textContent` check that was matching an injected stylesheet, not the terminal — so I narrowed it to
`.xterm-rows`. That run then showed the relative-path bug above. After the fix, the pane reads
`/workspace ⇒ '/workspace/space file.txt'`, nothing executed until Enter was pressed, and typing
`&& ls -1` printed the file, which proves the shell read the quoted text as one argument with no
"No such file".

Still absent in 08 P5: process reconnection after a runtime disconnect.

## Done: 08 §8 — the Explorer follows the terminal (2026-12-03)

**Done as far as this layer can honestly go.** §8 asks to "detect files created or modified by commands" and "refresh
Explorer state after relevant filesystem changes". The first half is not literally possible here, and pretending
otherwise would have been the defect: the pty is a byte stream, and `ls`, `npm run build` and `rm -rf src` are
indistinguishable from it. So the trigger is **output going quiet** (`src/ui/terminal-activity.ts`), which is the only
signal available, and the module says so in its header rather than leaving the next reader to guess.

Two decisions shaped the module:

- **Once per quiet period, not once per chunk.** A build emits thousands of chunks; relisting on each would hammer the
  workspace service through the whole build and help nobody.
- **A keystroke's echo is not activity.** Typing `l` then `s` produces output, and relisting per character would churn
  the tree while the user types. Printable characters are counted and escape-only redraws are ignored; the threshold is
  below a command's output and above an echo.

`App.tsx` calls `reconcileNow` (which coalesces with an in-flight run) instead of waiting for the existing five-second
timer. The watcher is stopped in the effect's cleanup, so a pending timer cannot fire on behalf of a pty that has ended,
errored or unmounted.

**Verified.** 12 module tests, 3 integration tests against the real panel and a test-driven pty stream, 283 tests across
the terminal/explorer suites. Every guard mutation-checked: fire-per-chunk, ignore the keystroke threshold, never invoke
the callback, and skip the cleanup `stop()` — all four caught by a specific test.

**Live, and this is the part that mattered.** My first live check "passed" and was not evidence: I gave the command
4 s and the tree updated — but the existing reconciliation timer fires every 5 s, so that result was explainable
without my change at all. Worse, surface switching may itself relist. I replaced it with an A/B: with the periodic
timer disabled *and* `onCommandFinished` stubbed out, the file **never appeared** in 12 s; with only
`onCommandFinished` live, it appeared in ~3.6 s. That is the measurement that shows the wiring carries the behaviour.
A test that passes for a reason other than the change is worth less than no test, because it stops you looking.

Still absent in 08 P5: "copy file paths into the terminal", and process reconnection after a runtime disconnect.

## Done: 07 P3 custom viewport sizes, and 08 §8 terminal path links (2026-12-03)

**07 P3 — done.** Custom width/height in the device toolbar, delegated to a subagent and reviewed before merge
(`3a11590`). Sides are digits only (decimals, negatives, exponents, empty are refused with a sentence, because the
claim is exact CSS pixels); out-of-range integers are *clamped* to 200–4000 rather than refused. The choice is stored
name-and-numbers together, and nothing read back from `localStorage` is trusted.

I did not take the subagent's report at face value. Two things came out of checking it:

- Its test file failed intermittently when I ran it. That was **my** error, not the code's: I ran the suite against the
  worktree while it was still being edited. Once clean it passed 9 consecutive runs. Worth remembering before
  concluding a subagent shipped flaky tests.
- I re-ran the mutations myself: removing the clamp fails 2 tests, accepting decimals fails 1.
- In a fresh worktree `.husky/_` is absent, so the pre-commit hook never fires. The subagent ran typecheck explicitly
  instead. That is a real gap in the worktree workflow: for worktree branches, typecheck is not automatic.

**08 §8 path links — done** (`062abc5`). `src/ui/terminal-paths.ts` links a printed path only where it is reliably
identifiable: no shell metacharacters or ANSI, explicitly relative or `/workspace`-rooted or starting with a known
workspace directory, and never a path that climbs out of the workspace. Two corrections came from measuring rather
than assuming: ANSI must be *stripped* before tokenising (as a separator it left `32m` glued to the filename), and the
URL guard I first wrote was dead code because the tokeniser already splits on `:`. Verified live: hovering
`./src/main.ts` gives `xterm-cursor-pointer` and clicking opens it in the editor; `./src/App.tsx` honestly reports
"unavailable" because that file is not in the guest's project.

## Done: 07 P6 — the preview as composer context, and 07 P3's custom sizes (2026-12-03)

**07 P6 (composer browser context) — done.** Three commits: `e81f60c`, `ba63522`, `ff6508e`.

- `src/composer/browser-context.ts`: `safePageUrl` drops the query, the fragment and embedded credentials
  rather than redacting them — redaction implies the rest was inspected and found clean, which is unknowable, and
  `?code=`/`?token=`/`#access_token=` are all ordinary. `toPageContext` bounds outline/title/URL;
  `describePageContext` writes labelled lines. `browserMentionAt`/`isBrowserMention` match `@browser`/`@page`/
  `@preview` as whole tokens, so `@browserify` is not one.
- `context.ts` + `types.ts`: a `browser-page` attachment travels the normal path (inspector, budgets, `limited`)
  but is **not** `stat()`-ed, since a page has no workspace path. Its text is captured on the submission
  (`pageContext`), because the preview can navigate or close before the turn starts.
- `composer.tsx`: the mention menu offers the preview, **appended after real matches** (prepending broke three
  existing tests and displaces the better first guess), only when the query could be the keyword, and without
  recording it as a recent path.

Mutation-checked on eight paths. One was instructive: mutating the "do not remember the keyword" rule passed until
`recentVersion` was bumped too — the guard was real, the mutation was just unobservable. Worth remembering: a
surviving mutation can mean the test is weak *or* that the mutation is inert.

Measured fact correcting an earlier note: **`git` can be installed in the guest.** It is absent, but `apt`,
passwordless sudo and outbound network are all present (`apt-get install -y git` succeeds given time). PRD 09 is
still large — its worktree model also needs the workspace to be a git repository, and `/workspace/.git` does not
exist — but it is not blocked by packaging, as I had claimed.

## Done: PRD 07 §9.3 + §9.1 P5 — arbitration and mutating browser tools (2026-12-03)

I had recorded 07 P5 as "blocked on §9.3 arbitration". That was true as a *dependency*, not a reason to stop: §9.3
turns out to be a design decision, not unbounded work, so deciding it unblocked P5.

- `src/ui/tab-arbiter.ts`: user-owned by default; `grant`/`release`/`interrupt`; `beginAction()` mints a token that
  is re-checked afterwards, with a monotonic epoch so a stale token cannot validate against a later grant.
  `release` refuses mid-action. Snapshots frozen + identity-stable (required by `useSyncExternalStore`).
- `src/ui/browser-port.ts`: `resolveTarget` / `clickElement` / `typeIntoElement` / `navigateFrame`, with the three
  mutating port methods running under the arbiter.
- `src/agent/tools/browser.ts`: `browser_click`, `browser_type`, `browser_navigate`; a refusal is a failure that
  says the tab is the user's.
- `preview-pane.tsx`: a visible `OwnershipStrip`, and a pointer-capture interrupt that **excludes the strip** —
  without that exclusion "Take back" interrupted first and re-granted. Found only by driving the real browser.

Verified: 17 arbiter + 17 port/action + 7 strip + 25 tool tests; 95 across five suites; mutation-checked on five
paths. Live in Chromium: grant → `agent`, take-back → `user`, no page errors.

Correction to an earlier note: the "PRD 09 needs a git binary nothing installs" claim was **wrong**. Measured in the
guest: `git` is absent, but `apt`, passwordless sudo and outbound network are all present, so git *can* be
installed. PRD 09 remains large (its worktree model also needs the workspace to be a git repository, which it is
not), but it is not blocked by packaging.

## Done: PRD 08 §6 — terminal shells in the process manager (2026-12-03)

The one gap every audit of this queue named: the panel only saw the agent's commands, because the registry is what
`execute_command` fills. A user's shell is a process too, and §6 asks for one place that shows what is running.

- `ProcessRegistry.track` records a process the registry does not run — no command, no exit status — with
  `pid: null` (honest: the adapter reports none) and `terminate` routed to the owner's `stop`.
- `src/ui/terminal-process.ts` composes the label from facts (`Shell 1 · shell in /workspace`) and returns an
  idempotent `finish`, because a pty can end by exiting and by unmounting.
- The pane tracks after the pty exists (no phantom row on a failed open) and finishes on exit, error and unmount;
  `App.tsx` passes the registry and a running count, so the Tools badge and the panel read one list.

Verified: 11 tests in `tests/terminal-process.test.ts` + 2 pane tests; 88 across the affected suites;
mutation-checked (no tracking, and no retire-on-unmount, each fail 2). Live in Chromium against the real guest: a
terminal tab produced `Shell 1 · shell in /workspace`, source `Terminal`, state `Running`, live duration, badge
`1`, no page errors.

Next: PRD 07 P5 (mutating browser tools) is blocked on §9.3 interaction arbitration; PRD 09 needs a `git` binary in
the guest that nothing installs.

## Done: PRD 08 §5.1 — search within the terminal's output (2026-12-03)

This closes P2: with font size, tab rename, live cwd, open-cwd and tab restart already in, search was the last
item on that list.

- `@xterm/addon-search` 0.16.0 installed. `src/ui/terminal-search.ts`: pure rules (searchable, `countMatches`,
  `findResults`, `describeMatches`) with the counting edge cases pinned — several matches on one line, no
  self-overlap, no match across a line boundary.
- `terminal-panel.tsx`: a search bar beside the directory — toggle, incremental input, case toggle, prev/next, live
  count, Escape to close. Loaded eagerly with xterm because a lazily loaded addon would swallow the first search.
- An empty query clears (the addon matches everywhere on `""`); the count reads the transcript mirror rather than
  the addon's viewport; closing always clears the highlights.

Verified: 21 pure tests + 12 UI tests; 132 across the six terminal suites; mutation-checked on three paths (search
empty instead of clear, constant count, no clear-on-close). Live in Chromium against the real guest: real output
searched, true count, honest "No matches", Escape closed the bar, no page errors.

Next in the queue: the process manager still does not see terminal-started processes, and PRD 07 P5 (mutating
browser tools) is blocked on §9.3 interaction arbitration.

## Done: PRD 08 §5.2 — restart a terminal (2026-12-03)

- `ShellTab` gained an optional `generation`; `restartTab` bumps it and changes nothing else (same id, label and
  position), and the pty effect depends on it — a bump closes the old pty and opens a new one in the same tab.
- Per-tab `RotateCcw` button at the same 24 px inline floor as the tab and its close button.
- Restarting clears that tab's connection status and reported directory: the new shell starts in the opening
  directory, so a surviving `/tmp` would be a lie of exactly the kind §5.3 forbids.

Verified: 6 `restartTab` tests + 3 pane tests; 99 across the four terminal suites; mutation-checked both ways
(removing `tab.generation` from the deps fails 2, not bumping fails 3). Live in Chromium against the real guest:
`cd /tmp` → `/tmp`, restart → back to `/workspace`, one tab still `Shell 1`, no page errors.

Next: 08 P2 is down to search-in-output; the process manager still lacks terminal-started processes.

## Done: PRD 08 §5.3 — the terminal's working directory (2026-12-03)

The audit's "cwd is a constant (`App.tsx:837`)" was a display bug with a trap in the obvious fix: §5.3 says the
app "must not maintain a fake working directory disconnected from the actual shell", and parsing `cd` out of what
the user types is precisely that fake. So the shell reports its own directory.

- `src/env/shell.ts`: `OSC7_PROMPT_COMMAND` sets `PROMPT_COMMAND` to print `ESC ]7;file://<host><PWD> BEL` before
  each prompt, on **every** attempt — bash, the `/bin/sh` fallback, and an explicitly named program (that last one
  was a real gap the new test caught: a user who configured a shell lost the feature entirely).
- `src/ports/terminal-cwd.ts`: pure, total parser. `file://` and bare paths, BEL and ST, percent-decode that
  keeps the raw text on a lone `%`, and a carry for an escape split across reads.
- `src/ui/terminal-panel.tsx`: scans on the way to xterm, keeps the last report per tab in the existing
  `statuses` map, shows `activeStatus.cwd ?? cwd`, and makes the directory a button when `onOpenCwd` is given.
  `App.tsx` wires that to the Explorer via the same `revealDirectory` intent the Processes panel uses.

Verified: 15 tests in `tests/terminal-cwd.test.ts` (two run a **real bash** and parse its bytes), 6 new pane
tests, 108 across the five affected suites. Mutation-checked: no carry, pane ignoring reports, and bash without
`PROMPT_COMMAND` each fail a test; all restored green. Measured live: real Chromium + the real Unkernel guest —
typing `cd /tmp` moved the header from `/workspace` to `/tmp` in under a second, no page errors.

Next: 08 P2 is now down to search-in-output and tab restart; the process manager still lacks terminal-started
processes (a pty has no exit status to record).

## Done: header transparency + one boot toast (2026-12-03)

- **Header transparent everywhere.** Already true in the DOM — neither the shell header
  (`src/ui/app-shell.tsx`) nor the workspace's own (`src/ui/dashboard.tsx`, `absolute`, no
  background) paints one; the dark band at the top of the landing page is `body`'s own colour
  showing through. Measured in Chromium (390×844 and 1440×900, dark and light, 5 surfaces):
  every header computes `background-color: rgba(0,0,0,0)`, `backdrop-filter: none`. Pinned by a
  new test in `tests/chrome-polish.test.tsx`, mutation-checked by adding `bg-background` to the
  header (fails) and removing it (passes).
- **One boot toast, not a commentary.** `machineNotification` (`src/ui/notifications.ts`) built
  its sentence from the boot stage, so a boot produced a stream of blue toasts: "boot: Booting
  debian", "…: compile", "…: compiled", "…: worker", "…: download", "…: start", "shell:
  Verifying shell execution", "runtime: Detecting JavaScript runtimes". Reproduced live in
  Chromium before the change and confirmed after: exactly one info toast
  (`Preparing systems…`) then one success ("Linux is ready."). The stage is still threaded
  through for the debug popover; only the toast ignores it.

## Done: PRD 08 §6 — Process Manager (2026-12-03)

PRD 08 is a large spec; this lands its §6, the part that was entirely absent from the UI.

- `src/ui/processes-panel.tsx`: `ProcessesList` plus the words it needs (`classifyCommand`,
  `processKindLabel`, `processStatusLabel`, `formatDuration`, `commandLabel`, `stateClasses`).
  Rows show kind, state + exit code, duration and command; the detail shows the output tail,
  truncation, error, and §6.2's honest note that PIDs/ports/resource usage are not reported.
- Stop is two-step (§6.3), and the state shown is always the record's, so a process is never
  declared dead before the backend agrees.
- Wired: Tools menu row (`onProcesses` + a running count), the dashboard's `processes` prop,
  the `processes` tools view with a back bar, and `App.tsx` passing the chat's registry.
- Fixed a real bug found by wiring it: `useAgentChat` created a fresh `ProcessRegistry` inside
  two `useMemo`s, so a re-render lost every started process. One registry in a ref now.
- §6.3's other actions: **Copy command**, and **Open the working directory** (also §8). The
  latter needed a data fix — `ProcessInfo` never kept the `cwd` that `start` was already given,
  so it was unrepresentable; it is now recorded, and an unknown directory offers no button.
- `ProcessInfo.source` (§6.2) added and shown per row ("Agent"). Deliberately *not* widened to
  terminal pty sessions: a shell has no exit status to record, so pretending it does would be
  inventing data. That is the honest remaining half of §6.
- Audited the rest of the queue in `docs/prd-queue-status.md` — an evidence-based table for
  PRDs 07/08/09, with every claim backed by a file path. Headline: 07 phases 1/2/4 and 08
  phases 1/4 are done; 07 phase 5 (agent browser tools), 07 phase 6 and **all of PRD 09** are
  not started (verified independently: zero `subagent|orchestrat|worktree` hits in `src/`).
- Verified: 20 new tests; typecheck clean; the cwd guard and the source row both mutation-checked (removing it fails the
  test); Chromium walk
  at 390×844 reaching the list with no page errors. `tests/dashboard-regions.test.tsx` has one
  pre-existing failure (`DEBUG_POPOVER_ID` imported but undefined) — confirmed by stashing, not
  caused by this change, and left alone.

## Done: guest-level verification confirmed (2026-12-03)

Two real-guest suites were run here, not inferred:

- `LARPABLE_GUEST_TESTS=1 … tests/guest/environment.guest.test.ts` — **passed, 16.5 s**: the
  Unkernel Debian guest boots, runs shell commands, round-trips files, reports exit codes, shuts
  down.
- `LARPABLE_GUEST_TESTS=1 … tests/guest/preview.guest.test.ts` — **passed, 205 s**: a build is
  served over HTTP *through the kernel*, with the headers the preview decided.

So guest-level work is verifiable in this environment; "it needs the VM" is not a reason to
leave something untested. Corrected in `docs/prd-queue-status.md`, where an earlier note implied
otherwise. PRD 09's blocker is narrower and real: it needs a `git` binary inside the guest, which
nothing in the repo installs.

## Done: PRD 08 §5.1–5.2 — terminal text size + tab rename (2026-12-03)

From the audit's item 3. `src/ui/terminal-preferences.ts` (pure store: offered sizes, snapping
parser, never-throws reads/writes, a `useSyncExternalStore` subscription shared by Settings and
the pane); `terminal-tabs.ts` gains `normalizeTabLabel`/`renameTab`; the pane gets the `A−`/`A+`
header and double-click-to-rename.

- Font size goes to a running shell via `setFontSize`, never by re-running the shell effect:
  that would close the pty and kill a running build.
- A blank name keeps the old label; the tab strip never shows an unlabelled shell.
- **The pane's test harness was flaky and the cause was real**: a fixed 250 ms sleep did not
  cover xterm's first dynamic import. It now waits for the connected state. 4/4 consecutive runs.
- Mutation-checked both behaviours (hardcoded size → 4 failures; no blank-name guard → 5).

Remaining in 08 P2: search-in-output, tab restart, live cwd, open-cwd-in-Explorer.

## Done: PRD 07 §9.1 — `browser_snapshot` (2026-12-03)

The agent can now read the page it built: URL, title, viewport, and an outline of landmarks,
headings and controls (`src/agent/tools/browser.ts`, `src/ui/browser-port.ts`).

- Read-only on purpose. The rest of §9.1 mutates the page or needs frame instrumentation that does
  not exist here, and §9.3 forbids taking over the user's tab — so the half that raises no
  ownership question ships first, and the tool description says plainly that it cannot click,
  type or navigate.
- The bridge is the existing same-origin frame access (`readFrameUrl`/`readFrameTitle` already do
  it), not a new message channel. `PreviewPane.onFrameReady` hands out the *active* tab's frame.
- Guest-authored text goes into a prompt, so the outline is bounded hard and every read returns
  `null` rather than throwing — including for a cross-origin frame, which is what a separate
  preview origin would give.
- Verified: 18 tests, 76 across affected suites, typecheck clean, two guards mutation-checked, and
  the selectors checked against a real Chromium DOM.

PRD queue (in order): 05 connectors → 06 composer & explorer → 07 browser & port forwarding →
08 terminal & process manager → 09 concurrent agents. All five are saved in `prds/`.

## Done: PRD 05 — Connectors platform (2026-12-02)

Scope amendment from the user: Larpable ships **no** built-in connectors; every connector is an
MCP server the user adds and connects (no auth, API key, or MCP OAuth with a public client).

- `src/connectors/`: core (types, errors, naming, registry, permissions, manager), runtime
  (dispatcher, agent tools, approvals broker, untrusted-content envelope), MCP client on the
  official SDK (Streamable HTTP, schema validation, permission classification), credential vault
  in a worker (memory only, origin-bound, no redirects), MCP OAuth (PKCE, DCR, RFC 8707), server
  URL policy, IndexedDB metadata repository, UI (directory, add/connect dialogs, details,
  connected apps, activity log, approval and connect-request cards, composer control).
- Agent integration: per-turn `dynamicTools` in `src/agent/session.ts`; connectors section in the
  system prompt; `useAgentChat` takes `connectors` + `sessionId`.
- Old `src/agent/mcp/*` removed. Docs: `docs/connectors.md`, `docs/security.md` §11.
- Verified: 407 connector tests, 94.9% line coverage of `src/connectors/**`; end-to-end security
  tests (credential never reaches the model/transcript/storage/guest; injection envelope;
  approval gating). Browser acceptance in Chromium against https://lauren-py.dev/api/mcp passes
  7/7 (`bun run acceptance:connectors`, screenshots in `docs/evidence/connectors/`): add →
  connect → review tools → save → agent calls the connector tool and answers.
- Typecheck (`bun run typecheck`) passes. Three pre-existing type errors on the previous HEAD were
  fixed minimally (dead `theme` props in `dashboard.tsx`, a read-only ref in
  `file-explorer.tsx`, a narrowed `server` in `scripts/composer-responsive-acceptance.ts`).
- Known: 24 UI tests (surface, debug-popover, first-run-readiness, landing TemplateGallery,
  status-dot, dashboard-regions, workspace-sheet) already failed on the previous HEAD and still do.

## In progress: PRD 06 — Composer & Workspace Explorer (checkpoint 2026-12-02)

Done and wired into the app:
- **Workspace service** (`src/workspace/`): one typed API over the guest FS via the
  ExecutionEnvironment (stat/mv/cp/rm/find/rg through argv guest commands, with fallbacks);
  path confinement; SHA-256 versions and `CONFLICT` on stale saves; events with origin
  `ui`/`agent`/`observed`; `find`-based reconciliation every 5 s (`useReconciliation`); bounded
  search (rg → grep → scan). 157 tests, ~98% line coverage.
- **Explorer** (`src/ui/explorer/`, `<WorkspaceExplorer>`): tree, tabs, CodeMirror editor,
  conflict Compare/Reload/Overwrite, previews, search, change log, upload/ZIP, context menu,
  mobile list/editor stages, Ask-AI/attach intents. 185 tests, 96% statements. Replaces the old
  FileExplorer/FileViewer in the inspector's Files tab; inspector bodies now stay mounted so
  switching tabs keeps unsaved edits; inspector column widened to clamp(19rem,36vw,46rem).
- **Composer** (`src/composer/`, `src/ui/composer/`): one component on landing and in chat;
  attachments, @mentions, registered commands (only working ones listed), modes, history,
  per-project persisted draft (no local bytes stored). 194 tests, ~98–100% lines.
- **Lead**: Plan/Ask modes really restrict the agent to read-only tools (and the prompt lists
  only those); FIFO message queue in the chat controller (edit/move/remove/clear; Stop pauses);
  attachments resolved at turn start with a visible notice when limited; agent fs tool events
  attributed via `noteAgentChange`, reconcile after each turn; App wiring (service, intents,
  draft store, host capabilities). 56 new tests (agent-modes, chat-queue,
  use-agent-chat-composer). Old catalogue tests in chat-panel-interaction rewritten.

Verification: targeted suites green; scoped tsc clean; full-suite result recorded in the commit
message. Pre-existing failures unchanged (first-run-readiness, TemplateGallery,
dashboard-regions, workspace-sheet, surface).

Also done: clickable file links in tool activity (`openFile` intent); `docs/workspace.md`.

### Mobile-friendliness pass (user request, 2026-12-02) — done

Audit with Playwright at 375x667, 390x844, 360x740, 844x390 (pre-boot and booted), then fixes:
- Every phone stage fills exactly the screen (opening a file no longer grows the page to 1557 px
  with the nav over the code); one header bar in the workspace; bottom nav hides while the soft
  keyboard is up, compact in landscape; transcript stays pinned to the newest message.
- No duplicate Files/Changes tab bar; toasts sit below the measured header (`--top-chrome`).
- Touch palette button; Home/Connectors/palette in the drawer; Terminal lights Tools.
- All text inputs 16px on phones/coarse pointers (no iOS zoom); shared Button/Input and the
  audited controls have 44 px hit areas; ≥12px meaningful text; Settings one column; preview
  frame switch hidden on phones; slash descriptions wrap.
- Explorer re-lists folders that failed during boot once reconciliation succeeds.
Desktop (≥1024 px) unchanged apart from slash-row wrapping and hint wording. Evidence:
scratchpad `mobile-audit/after-layout`, `after-sizing`. Full suite: 2596 passed, same 24
pre-existing failures.

Remaining phone nits: Settings → Diagnostics summaries 38 px and 10–11.5 px status text; 11 px
sheet titles (`text-role-meta`); toasts can cover the top of the preview bar.

PRD 06 browser acceptance: `bun run acceptance:workspace` (scripts/workspace-acceptance.ts) —
66/66 steps pass at desktop 1280x800, tablet 820x1180 and phone 390x844 (evidence in
docs/evidence/workspace/). Its first run found 3 bugs, now fixed: Mode/Attach popovers clipped by
the composer toolbar; /files and Ask-AI not switching the phone/tablet stage; user bubble not
showing attachments/mode. Also: write_file reports `created`, so new agent files log as created.

## UI polish (2026-12-03)

- Composer transcript: consecutive tool calls collapse into one summary row ("Read 3 files,
  wrote 1 file, ran 1 command"; present tense + spinner while running, "1 failed" on errors),
  expandable to the original rows (`src/ui/tool-summary.ts`, `ToolGroup` in chat-panel.tsx).
- Settings: friendly tool names (`src/ui/tool-names.ts`, raw id kept as secondary text) and
  every section plus each Harness-tools category collapsible, persisted in localStorage
  (`larpable.settings-collapsed.v1`), deep-linked sections auto-expand.
Verified: 141/141 across chat and settings tests; surface.test.ts's 4 failures are pre-existing.
`bun run acceptance:workspace` 49 passed, 0 failed, 2 n/a (phone-only step) at desktop, tablet, phone;
step 7 opens a file link from inside a collapsed tool group.

## UI and agent changes (2026-12-03, batch 2)

- Settings: every section and tool category collapsed by default; expanded choices persisted
  (`larpable.settings-expanded.v1`); deep-linked sections still open.
- Composer placeholder smaller than the typed text (input stays 16px on phones).
- "Working on your website" activity list removed (screen-reader announcer kept).
- Header: folder button → sidebar toggle (drawer below `lg`, AppSidebar collapse at `lg`+);
  command palette, Settings and Login (disabled — no accounts yet) moved out of both headers into
  the workspace drawer and the AppSidebar; phones get a Menu sheet on non-workspace surfaces.
- Agent keeps working in the background: freeze-aware timeouts (`src/lib/awake-timer.ts`), a
  provider stream lost while hidden resumes on return without re-running finished tools, a shared
  Web Lock held during a turn, "✓ Done" title marker. iOS still suspends background pages
  entirely — there the turn resumes on return.
- PRD 07 gateway: service worker caps request bodies (413 before buffering) and cancels port
  requests at any stage; HTTP/1.1 keep-alive reuse per guest port (`src/gateway/pool.ts`; measured
  on the guest: median 99 ms → 6 ms per request).
- Preview origin isolation: designed (docs/preview-origin-plan.md), deferred by the user.
Verified: full suite 3247 passed, 23 failed — all pre-existing (surface, debug-popover,
first-run-readiness, landing, status-dot, dashboard-regions; workspace-sheet now fixed).
Not yet run in a real browser: the header/sidebar change and background resume.

## UI changes (2026-12-03, batch 3)

- Workspace: no header bar — the sidebar toggle and a Larpable link to the landing page (replacing
  the project dropdown) float top-left, the inspector toggle top-right; the shell bar is hidden on
  the workspace. The chat composer has no box of its own. Diagnostics has no Browser section.
- Composer: queue helper sentence removed; Clear queue is a trash icon; the mode button is
  icon-only; "Context · N files" text removed (an icon button still opens the context inspector);
  Send/Queue send on one tap with the phone keyboard open (the field never blurs); files attached
  from the device (picker, drop, paste) are saved to /workspace/uploads/<name> and the message
  references that path (memory fallback when the machine is down).
Verified: composer/chat/mobile tests green (283; the 1 failure is the pre-existing TemplateGallery
test). Needs a real-device check: one-tap send with the keyboard open on iOS/Android.

## UI changes (2026-12-03, batch 4) and PRD 07 browser tabs

- Composer: idle "Ready for the next instruction." line and its rule removed (an sr-only live
  region still announces status and "The agent finished."); the shared Popover keeps an 8 px
  margin from the screen edges (mode menu fits at 390 px); landing composer identical to the
  workspace one (send icon, same toolbar); rounded border around the input area again.
- Phone bottom bar: icons only, a centred floating rounded pill with a filled active state.
- PRD 07 Phase 3 — browser tabs (`src/ui/browser-tabs.ts`): per-workspace sessions, independent
  history, up to 8 tabs, hidden tabs keep their frame mounted, Stop, Copy URL, page zoom, keyboard
  shortcuts inside the pane, phone tab switcher; Open in Browser reuses a blank/same-port tab.
Verified: 816/816 across composer, chat, nav, mobile, app, preview, ports tests.
`bun run acceptance:ports` 13/13 at phone 390x844 including the new two-tab step (marker and
scroll survive switching; only the active frame paints). The desktop run stopped at step 2: the
guest's Bun download failed with TLS errors through the network proxy (infrastructure, retry).

## UI changes (2026-12-03, batch 5) and TypeScript 7

- One consolidated `AppSidebar` on every surface (desktop rail + below-`lg` sheet): Navigate,
  Workspace (stages, Changes, Build output), Project, App, foot. `WorkspaceDrawer` deleted; the
  workspace's toggle opens the shell's sheet. Removed: phone surface switcher (Projects/Workspace
  tabs), header Connectors icon, Recent projects on the landing page and in the sidebar.
  Projects page "New project" is a + icon button.
- Toasts redesigned (`components/toast.tsx`): popover-surface cards, tinted tone glyph, lifetime
  hairline; hover/focus pauses the real timer (`useToast` pause/resume); optional title/action;
  warning/danger are `role="alert"`; max three visible, older collapse into "+N more".
- Workspace writes during boot wait for `ready` instead of throwing `NotReadyError` (the
  "Cannot write /workspace/package.json while … booting" error is gone; `tests/boot-race.test.tsx`).
- TypeScript 5.9 → 7.0.2 (native compiler): `bun run typecheck` ~1 min instead of 10+ min.
  `baseUrl` removed from both tsconfigs (TS 7 dropped it; Vite/Vitest alias `@/` themselves);
  one `Uint8Array<ArrayBuffer>` narrowing in `src/connectors/auth/pkce.ts`.
Verified: typecheck clean under TS 7; toast/notification/boot-race 54/54; PKCE/vault 90/90;
shell/sidebar/landing/projects/mobile/toast suites 163/171 — the 8 failures (first-run-readiness
"System Status" wording, landing TemplateGallery count, dashboard-regions) are pre-existing: the
same files fail 15 on the previous HEAD.

## In progress: PRD 07 — Browser & port forwarding

**Phase 1 done (2026-12-03): typing `localhost:3000` renders a real Bun server running in the
guest.** `bun run acceptance:ports` — 12/12 steps at desktop 1280x800 and phone 390x844
(evidence docs/evidence/ports/): server started from the composer shell appears in the Ports
panel as ready/HTTP ~1 s later; page, root-absolute `/app.js`, `fetch` POST with query all reach
the guest; fragment stays browser-side; `localhost:3999` → "Unable to connect"; external URLs are
never routed into the guest; stopping the server → unavailable → gone.

Pieces: Unkernel SDK `connect(port)` adapter (`guestConnect`), HTTP/1.1 gateway over guest
sockets with streamed responses through the preview service worker (`port-<n>` route), port
discovery (/proc/net/tcp + ss) with an HTTP probe and lifecycle registry, gateway access limited
to discovered ports, Ports panel (preview device row; Tools → Ports on phones), in-pane new-port
notice, clickable localhost links in the terminal. Unstyled pages render on a white canvas.
Full suite: 2842 passed, same 24 pre-existing failures.

**Phase 2 in progress (2026-12-03): WebSocket tunnel.** Landed: RFC 6455 frame parser/writer and
message reader (`websocket-frames.ts`), client handshake (`websocket-handshake.ts`), guest
WebSocket client over `connect` (`websocket.ts`), top-window bridge with per-frame/total socket
limits and shared per-port cookie jars (`ws-bridge.ts`, wired in `install.ts`), streamed HTML
`<head>` injection of `/preview-ws-shim.js` into guest documents (`html-inject.ts`, port route +
service worker), shim replacing `window.WebSocket` in preview frames. Verified: `bun run test --
tests/gateway` 430/430. `bun run acceptance:hmr` 18/18 at desktop 1280x800 and phone 390x844
(evidence docs/evidence/hmr/): WS text/binary echo and client close, relative `/ws` with server
close 4001 reaching the page, SSE delivered incrementally, Bun's HMR socket connects through the
shim, editing message.ts and style.css updates the page with no reload. The guest's first `bun`
download can arrive truncated; the script's retry covers it.

Ports panel actions (§4.5) done: Open in New Tab (no WebSockets there: the shim needs the app
as its top window), Inspect process, Stop process (confirmed; SIGTERM via `executeArgv`, pid
validated and re-checked against discovery). Verified: `bun run test -- tests/ports-panel.test.tsx
tests/ports tests/use-workspace-ports.test.tsx` 94/94.

Remaining Phase 2: WebSocket tunnel + HMR (injected WebSocket shim, RFC 6455 over connect),
isolated preview origin (guest owns `/`, no shared app storage), keep-alive pooling, request
cancellation/size caps end to end, Ports panel stop/inspect/new tab, HMR + multi-workspace
acceptance. Then agent browser tools (Phase 5). Then PRD 08, 09.

## History

### Active: read-only file viewer enhancements

Implemented so far in `src/ui/file-explorer.tsx`:
- Replaced plain-text `<pre>` display with read-only CodeMirror, line numbers and language modes for JavaScript/TypeScript, JSON, Markdown, CSS, HTML, and Python.
- Added line-wrap toggle, Markdown source/preview toggle, formatted collapsible JSON tree toggle, and download control.
- Added language, full-path, and byte-size metadata.
- Wired selected file size and viewer download callback in `src/ui/App.tsx`.
- Added JPEG/PNG/GIF/WebP/AVIF/BMP inline previews for files up to the existing viewer-size limit; unsupported binary assets keep an explanatory message.
- Added initial viewer assertions in `tests/inspector-panel.test.tsx`.

Verification: `git diff --check` succeeded; `bun run test -- tests/inspector-panel.test.tsx tests/file-operations.test.ts` passed (16 tests). CodeMirror emits expected SSR `useLayoutEffect` warnings in static-markup tests; tests pass. The repository instructions prohibit routine `bun run typecheck`, so it was not run.

Remaining: inspect final diff and ensure the test coverage/status are accurate. A separate queued request asks to convert editor-header text controls into icon-only buttons.

### Completed immediately before this goal

The optional manual editor is implemented with CodeMirror, explicit enablement, dirty/save/revert behavior, conflict protection, and manual-change labeling. Targeted tests passed (16 tests).

### Active: Settings → Editor, landing header rule, Thinking… animation

Four-part UI goal. Implemented:

1. **Settings → Editor** (`src/ui/settings-page.tsx`, new `src/ui/editor-preferences.ts`). A sixth
   section, second in navigation order, with the CodeMirror appearance controls: 8 font sizes,
   3 themes (auto/light/dark), 3 tab widths, and switches for syntax highlighting, line numbers
   and the active-line band, plus a live code sample and a Reset. Preferences live in their own
   key `larpable.editor-preferences.v1`, validated field by field on read and never throwing —
   the same two rules `preferences.ts` keeps. `auto` follows `<html class="dark">`; a pinned
   theme is an Extension so the app theme cannot sway it. The iOS rule (below `lg` or a coarse
   pointer the editor stays 16 px) outranks the font-size preference on purpose.
2. **Landing header rule** (`globals.css`): `[data-surface="landing"] header[data-shell-chrome]`
   loses its bottom border; every other surface keeps it.
3. **Status row rule** (`chat-panel.tsx`): the `border-b` under the agent's "Thinking…" row is
   gone; the words stay.
4. **Status animation** (`chat-panel.tsx`, `globals.css`): a background-position sweep over the
   words plus three animated dots, gated on `data-live={state.running}` so it stops when the run
   finishes. Only compositor-cheap properties animate, and reduced-motion restores static
   full-ink text with the dots at full opacity.

Bug found and fixed during review: `parseEditorPreferences` applied the font-size bounds (10–20)
to `tabSize` as well, so choosing a tab width of 4 or 8 silently became 2. Bounds are now
per-field (`MIN/MAX_EDITOR_FONT_SIZE`, `MIN/MAX_EDITOR_TAB_SIZE`) and a regression test covers
both widths.

Verification:
- `tests/editor-preferences.test.ts` (new, 43 tests) — defaults, per-field validation, snapping,
  round trip, refusing/throwing storage, key separation from `preferences.ts`.
- `tests/explorer/explorer-editor-preferences.test.tsx` (new, 15 tests) — the preferences reach
  CodeMirror's real state and DOM: `.cm-lineNumbers`, `.cm-activeLine`, `state.tabSize` for
  2/4/8, token count with the mode on and off, `state.facet(EditorView.darkTheme)` for all four
  theme/app-theme combinations, the font-size rule plus both media queries, and the no-prop
  default.
- `tests/editor-preferences.test.ts tests/chat-panel.test.tsx tests/chrome-polish.test.ts`:
  58/58. `tests/settings-page.test.tsx`: 22/22 after adding the new section to its expected
  disclosure list. `tests/explorer`: green (all suites).
- Browser checks at `http://127.0.0.1:5199`: landing header border measured 0 px while projects,
  connectors and settings measured 1 px; the sweep moved background-position and the dot opacity
  changed while `state.running`, and reduced-motion left the dots at opacity 1 with the row's
  border at 0 px; Settings→Editor deep link stores, reloads and resets the values correctly.

**Environment note:** the jsdom suites fail on this machine with `window.localStorage.clear is
not a function` because Node 25 exposes a `--localstorage-file`-backed `localStorage` without
`clear`. Running with `NODE_OPTIONS="--localstorage-file=/tmp/ls.db"` makes jsdom's own
implementation win and all of them pass. This is a Node 25 + jsdom interaction, not this change.

**Pre-existing failures, not caused here:** `tests/surface.test.ts` has 3 failures — the "five
surfaces" expectations still name a `status` surface that `connectors` replaced. Identical with
the changes stashed.

Not verified end to end: the Explorer's editor could not be exercised in a real browser because
`WorkspaceExplorer` is gated on the guest Linux environment ("No project open / Boot Linux"),
which is not running in this sandbox. The component tests above mount the real Explorer with the
real CodeMirror in jsdom, which is the closest reachable proof.

### Review round

7 independent reviewers were launched over the four areas plus a cross-cutting accessibility and
regression pass.

Applied from the `editor-preferences` review (no blockers reported):
- **Bounds are now derived from the offer list** (`allowed[0]`/`allowed[last]`) instead of being
  passed in, so the bug found during implementation — the font range (10–20) being applied to
  `tabSize`, silently turning 4 and 8 into 2 — is impossible by construction rather than merely
  covered by a regression test. The exported `MIN/MAX_EDITOR_*` constants stay for descriptive
  use and are documented as not used for validation.
- **Rounding cliff removed**: the range check runs on the unrounded value, so `19.6` snaps up to
  20 while `20.4` falls back, instead of `20.5` jumping to the smallest size.
- **Own-property reads** (`own()`), so a decorated `Object.prototype` cannot leak values into
  parsed preferences (verified: `Object.prototype.fontSize = 20` now yields 12).
- `EDITOR_FONT_SIZES`, `EDITOR_TAB_SIZES` and `DEFAULT_EDITOR_PREFERENCES` frozen.
- Tests: the storage-key test asserts the literal `larpable.editor-preferences.v1` (a rename
  silently wipes saved settings, so that change must fail); a dead double-serialize assertion
  replaced with a real "writes only its own fields" check; added fractional-boundary, `1e400`,
  string-numeric, array and `__proto__` rows. `tests/editor-preferences.test.ts` is now 55 tests.

Verified independently while the reviewers ran (they did not all report before their iteration
limits, so these were checked directly rather than taken on trust):
- Settings→Editor controls are a labelled `role="group"` of `aria-pressed` buttons, and the three
  switches are real `<input type="checkbox" role="switch">` inside `<label>`s — reachable and
  announced.
- The status row keeps its `py-0.5`, so removing the border did not remove the only separation;
  the animated words never change textContent, the dots are `aria-hidden`, and a separate
  `role="status"` live region carries the sentence.
- `SETTINGS_SECTION_ID` is an exhaustive `Record<SettingsSection, …>` and already includes
  `editor`; `appTheme` is re-read on each render, so toggling the app theme updates the editor.

Test status: `editor-preferences` 55/55, `explorer-editor-preferences` 15/15,
`chat-panel`+`chrome-polish`+`settings-page`+`editor-preferences` 92/92, full `tests/explorer`
200/202 with the two failures moving between runs and passing in isolation — pre-existing timing
flakiness in these CodeMirror-in-jsdom suites, not this change.

### Second review round: applied findings

The Settings-section reviewer's report arrived late and found real things. Applied:

- **The three switches had no visible focus indicator** — `sr-only` checkboxes inside a label with
  hover styling but no `focus-within`, so a keyboard user tabbing to a switch saw nothing (WCAG
  2.4.7). The label now carries `focus-within:ring-[3px] focus-within:ring-ring/50`, matching the
  harness tool cards.
- **Theme hints lived only in `title`** — invisible to touch and keyboard users. Each theme button
  now points at a visually-hidden description with `aria-describedby`.
- **`<pre aria-label>` had no role**, so the label was prohibited-attribute noise; it is now
  `role="img"`, following `explorer/file-tree.tsx`. The sample also contradicted the note directly
  above it (painted at the chosen size even on a phone) — it now obeys the same 16 px phone rule.
- Font-size buttons announce "… pixels" instead of a bare number; removed a dead
  `DEFAULT_EDITOR_PREFERENCES` import; the header comment says "the sections", not "four".
- The unavailable note now says *what to do* (open a project) rather than just stating the state.
- **`tests/settings-page.test.tsx` had no Editor coverage at all.** Added four tests: the controls
  offer exactly what the parser accepts with the current value pressed, a click emits the right
  patch, the no-editor fallback renders with no dead buttons, and every switch is a real
  `role="switch"` whose checked state matches its preference.

Also fixed, found by the same reviewer outside its area: **`tabSize` alone was half-honoured.**
`EditorState.tabSize` decides how wide a tab *renders*, but indentation commands read
`indentUnit`, which stayed CodeMirror's two spaces — so choosing 4 or 8 changed the display while
Tab still indented by two. `indentUnit.of(" ".repeat(tabSize))` now follows the preference, with an
`it.each` test for 2/4/8.

Verification: `editor-preferences` 56, `explorer-editor-preferences` 18 (now including the
indent-unit cases), `explorer-editor-reconfigure` 5, `settings-page` 26, `chat-panel` and
`chrome-polish` — **102/102 across the five affected suites**.

**Incident, recorded because it changed files:** the original implementation subagent was still
running and wrote to files after this work had been committed — it overwrote
`tests/editor-preferences.test.ts` with an older ~18-test draft and rewrote
`src/ui/explorer/editor.tsx` and `tests/explorer/explorer-editor.test.tsx`. The committed versions
were restored (`git checkout HEAD --`). The rewritten `editor.tsx` was not adopted: it moved the
font-size media queries out of the editor theme into wrapper classes, which breaks the phone-rule
assertion in the committed test, and it was unreviewed. It was told to stop writing files.

### Third review round: the landing header rule

The landing-header reviewer verified the change empirically in Chromium and confirmed it is
correct: the header computes `border-bottom-width: 0px` on landing and `1px` on projects,
connectors and settings; the header is `border-box`, so header height stays **48 px on both** and
the pane's top edge does not move — no page shift. The selector really matches (`data-surface` is
on the frame, two levels above the header), and it is unlayered, so it beats Tailwind's `@layer
utilities` `border-b` without `!important`. Nothing else on the page depends on the removed edge.

What it did find, and what changed:

- **`tests/chrome-polish.test.ts` could not fail for the failure mode that matters.** It grepped
  CSS text, so it would still pass if `data-surface` moved onto the header, if the attribute were
  renamed, or if the header left `app-shell.tsx` entirely. Rewritten as `.tsx`: it renders the
  real `AppShell` for each surface and asks `Element.matches()` the same question the cascade
  asks — true for landing, false for every other renderable surface. Mutation-checked by breaking
  the selector on purpose, which fails the test as it should. (Settings renders through a portal,
  which the server renderer rejects, so it stays covered by the source guard.) The animation
  assertions were tightened the same way: every property named inside the two keyframes must be
  `background-position`, `opacity` or `transform`.
- **A comment claimed a "top margin" that does not exist** — the separation is the hero's
  `pt-14 sm:pt-20` **padding**. Corrected, since a comment is read as the justification.
- **`globals.css` had a dead `[data-surface="status"]` selector** — `"status"` has not been a
  `SurfaceKind` since `connectors` replaced it. Removed.

Verification: **139 passed across the seven affected suites**, including `mobile-chrome` (which
pins the shell's chrome) and both explorer editor suites.

### Fourth review round: two real editor bugs

The CodeMirror-plumbing reviewer's report landed with a genuine BLOCKER that the earlier review
round had missed, and both earlier tests had passed *because* of it.

1. **The iOS phone rule was inert.** `EditorView.theme` renders through `style-mod`, which
   substitutes `&` with the generated class **only at the top level**. Inside an at-rule the `&`
   is dropped, so the emitted CSS was `@media (max-width: 1023.98px) {font-size: 16px;}` — a bare
   declaration with no selector, which browsers discard. The rule looked present in every
   assertion (the media query and the size were both in the text) and did nothing, so a 10 px
   preference really did shrink the editor on a phone and iOS zoomed on focus. Fixed by using a
   real descendant selector, `{ ".cm-scroller": { fontSize: "16px" } }`, which emits valid CSS and
   out-inherits the root size because `.cm-scroller` carries no font-size of its own. Reproduced
   directly against `style-mod` before and after, and the new test fails if the `&` form returns.

2. **`auto` theme lagged and could freeze.** `appTheme` was read from `document.documentElement` in
   render, but `applyTheme` runs in an effect *after* the commit — so the render that followed a
   theme change still saw the old class, and the editor kept the previous palette until an
   unrelated re-render. A class set outside React (the boot script) never arrived at all. Now a
   `useAppTheme` hook via `useSyncExternalStore` + `MutationObserver`, so the editor repaints when
   the attribute actually changes. The test flips the class **outside** React and asserts the
   facet; it fails against the old inline read.

3. **`oneDark` was applied twice.** The library's `getDefaultExtensions` already pushes `oneDark`
   when `theme === "dark"`, and the extension list pushed it again — a duplicate style module and
   a duplicated theme class on every reconfigure. Only the pinned *light* theme now needs an
   extension.

Also cleaned: the `extensions` memo listed `lineNumbers` and `highlightActiveLine`, which its body
never reads (they go to `basicSetup`); they are gone, with a note saying where they are read.

Verification: `explorer-editor-preferences` 21 (including both mutation-checked regressions),
`explorer-editor-reconfigure` 5, `explorer-editor` 23, `editor-preferences` 56, `settings-page` 26,
`chrome-polish` 6, `chat-panel` 12 — **126 passed across six suites, plus the 23-test editor suite**.

**Both bugs were shipped in an earlier commit of this branch and both had passing tests.** The
lessons recorded: a test that greps generated CSS text cannot tell a working rule from an inert
one, and a render-time DOM read is not a subscription.

### Closing verification: all four requirements measured in a real browser

The animation reviewer never reported, so rather than leave that area on component tests alone I
measured all four parts against the running dev server in Chromium. Every number below is read
out of the live page, not inferred:

1. **Landing header rule** — `border-bottom-width` is **0px** on landing and **1px** on projects,
   connectors and settings, and header height is **48px on every surface**, at both 1440×960 and
   390×844. So the rule is removed on Home only and nothing shifts: the header is `border-box`, so
   the 1px becomes content, not layout. The header has no background, shadow or backdrop blur, so
   on landing nothing else was silently doing that job — which is what makes the removal honest
   rather than trading a line for an invisible gap.
2. **Status row rule** — the row computes `border-bottom-width: 0px` and keeps `padding: 2px 0`,
   height 21px; the *same* row with `border-b` added back computes 1px, which confirms the
   reading is real and not just an unstyled element.
3. **Status animation** — sampled mid-flight in the live page: `background-position` moves
   `135% → 131.9% → 106.6%` and the dot opacity pulses `0.25 → 0.95`, so both halves of the
   animation are actually running on the words, not just declared.
4. **Reduced motion** — with `prefers-reduced-motion: reduce` the same elements compute
   `animation-name: none`, `opacity: 1`, `transform: none`, the gradient background is `none` and
   the text fill returns to `currentColor` (the live muted-foreground `oklch(0.68 0.02 255)`)
   instead of staying transparent. A reduced-motion user gets still, fully-inked words — the
   failure mode where the words vanish or freeze dim is not present.

The only part still not exercised end to end is the Explorer's editor inside a browser, because
`WorkspaceExplorer` is gated on the guest Linux environment ("No project open"), which does not
run in this sandbox. Its behaviour is covered instead by mounting the real Explorer with the real
CodeMirror in jsdom, including the two mutation-checked regressions above.

### Fifth review round: the wiring transitions, and the changelog

The App-wiring reviewer's report was a re-send of an earlier one, but two of its items were real
and had not been done:

- **The merge and reset transitions were untested.** The Settings tests use a stub `onChange`, so
  the logic App actually runs — one field per click, never dropping its neighbours, and a reset
  that produces a new object so the save effect fires — had no test at all. Rather than mount
  `App` (which needs the guest VM), the two transitions moved into `editor-preferences.ts` as
  `applyEditorPatch` and `resetEditorPreferencesValue`, and App calls them. Seven new tests cover
  a single-field patch leaving the rest intact, several patches in a row, no mutation of the
  input, an unknown key being dropped rather than merged, an explicit `undefined` not counting as
  a reset, the reset's identity change, and the full patch → save → load → reset → load round trip
  that the App effect performs.
- **The changelog was stale.** Its section list predates the Editor section. The line the reviewer
  named is inside the released `[0.2.0]` entry, so rewriting it would be editing history; the
  entry went into `[Unreleased]` instead, which is where this work belongs.

Also confirmed by that reviewer, and worth recording because it was a real risk: App does **not**
clobber stored preferences on mount (the state is seeded by a lazy initialiser that reads storage
before first paint, so the effect writes back the value it just read — the same pattern as the app
`preferences` state), and no enumeration of `SettingsSection` was left non-exhaustive.

Verification: `editor-preferences` 63, `settings-page` 26, `chrome-polish` 6, `chat-panel` 12,
`explorer-editor-preferences` 21, `explorer-editor` 23 — **151 passing**.

### Sixth review round: what the late reviewers found, measured in a browser

Four of the seven reviewers reporting back each found something real, including two bugs that had
passing tests behind them. This round triaged every finding and fixed the valid ones.

**The accessibility reviewer's items, checked one at a time.** The invisible-focus BLOCKER was
already fixed in `934033f` (the switch labels carry `focus-within:ring`), as were the `role="img"`
sample label and the `px` unit on the font-size buttons. Two were genuine and open:

- **A live status longer than the row was hard-clipped, with no ellipsis.** `.chat-status-live`
  sets `display: flex`, and `text-overflow: ellipsis` on a flex container does nothing; the sweep
  span had no `min-width: 0` either. Measured before the fix: a 415 px string in a 142 px box, and
  no ellipsis. The span now carries `min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap`, and the browser reports the same clipping *with* `background-clip: text`
  still applied and the sweep still animating (`135% → 130.35%`).
- **The Editor sample previewed a light panel under "Dark".** The `theme` prop the page already had
  is now passed into the Editor section, and the sample resolves *Follow app* against it, using
  the same two colours `lightEditorTheme` and `oneDark` do. Mutation-checked: forcing
  `sampleIsDark = false` fails the new test.

**A bug neither reviewer named, found by measuring reduced motion directly.** With
`prefers-reduced-motion: reduce`, the dots stop correctly, but the sweep's `animationName` was
still `chat-status-sweep`: `background: none` removes what the keyframes move, so the animation kept
looping as a repaint of nothing for the whole turn. `animation: none` was added there, and the CSS
test now asserts it in the sweep's own block rather than the media query as a whole.

Also added: a `@media (forced-colors: active)` fallback, because forced colours drop
`background-image` while `-webkit-text-fill-color: transparent` stays — which would have made the
live words invisible in Windows High Contrast. And the status row keeps `pb-1` now that the rule is
gone, so spacing rather than a divider separates it from the transcript.

**The landing-header reviewer's one open item: a repeatable measurement.** Its SHOULD-FIX was that
the DOM-level test (`396dbd2`) still could not prove the *rendered* result, and that my browser
verification of the border and the no-shift claim was manual and would decay. `bun run
acceptance:mobile` now has a chrome pass — no VM needed — that loads each surface at 390x844 and
844x390 and asserts `border-bottom: 0px` on landing, `1px` on projects/connectors/settings, equal
header heights (48 px on all four) and equal pane tops (48 px on all four, so removing the border
moves nothing), plus `background: transparent`, `backdrop-filter: none`, `box-shadow: none` on
landing so the border really was the only separator. Fourteen checks, all passing. Its own first
version was wrong — it measured `[data-surface-pane]`, the first pane in DOM order, and "failed"
on projects/connectors/settings with `pane tops=0`; the pane is now selected by the surface being
measured, and the settings reading (48 px with a `display: flex` pane and its heading at 369 px) was
confirmed to be a real layout, not a degenerate rect.

**Verification:** `chrome-polish` 7, `chat-panel` 12, `settings-page` 27, `editor-preferences` 63,
`explorer-editor-preferences` 21, `explorer-editor-reconfigure` 5 — **134 passing** across the six
suites touched, plus `acceptance:mobile`'s 14 chrome checks in real Chromium.

**Still open, unchanged:** the Explorer's editor inside a real browser (the guest VM does not run
here), the 3 pre-existing `tests/surface.test.ts` failures, and the live pass of
`acceptance:mobile`, which needs the VM and fails at its first click on a disabled
`sidebar-nav-workspace` button — confirmed identical with these changes stashed.

## Sidebar: the dead horizontal scroll (2026-12-03)

Reported as "the sidebar is now scrollable horizontally even though nothing exceeds its width".
Reproduced and fixed.

**Cause.** The column's scroller carried only `overflow-y-auto`. Per CSS, when one axis is `auto`
and the other is `visible`, the `visible` one computes to `auto` — so the box was a horizontal
scroll container as well as a vertical one. In the expanded rail that cost nothing (scroll width
equals client width: 215 = 215). In the **collapsed** rail it did not: the rows' tooltips are
`position: absolute` inside the scroll box, and an absolutely-positioned descendant still counts
toward its ancestor's *scrollable* overflow. At 47 px wide the bubbles pushed `scrollWidth` to
281 px, so a horizontal wheel or trackpad gesture dragged the whole rail sideways and left it
there. Measured in Chromium: a 120 px horizontal wheel moved `scrollLeft` from 0 to 200.

**Fix.** `overflow-x-hidden` on that one div (`src/ui/app-sidebar.tsx:230`), with a comment
recording why it is load-bearing rather than tidy.

**What was checked, not assumed.** `overflow-x: hidden` clips, so the risk was killing the
tooltips to stop the scroll. Two measurements settled it:

- At the *unmodified* baseline the bubbles were already clipped at the rail's 47 px edge — that is
  what a scroll container does in x, and it predates this change. A before/after screenshot diff
  of the hovered row shows the painted pixels reaching exactly column 46, both before and after
  the fix: identical. The fix removes the scroll and changes nothing visible.
- `overflow-x: hidden` still leaves the box *programmatically* scrollable (`scrollLeft = 200`
  succeeds), which is why the first probe looked like it had failed. The honest test is a real
  gesture: a horizontal wheel now leaves `scrollLeft` at **0**.

Verified in Chromium at four states — collapsed 1440 (47 px box, scroll width 281, `scrollLeft`
stays 0), expanded 1440, tablet 1024, and the 390 px sheet — all `overflow-x: hidden`, none
scrollable sideways.

**Test.** `tests/app-sidebar.test.tsx` gains "never scrolls sideways, with or without the rail's
tooltips", asserting both collapsed and expanded carry `overflow-x-hidden` alongside
`overflow-y-auto`. Mutation-checked: deleting the class fails it (16/17 → 1 failed).

**Not mine (and now FIXED — see the entry at the top of this file):** `tests/icon-buttons.test.tsx`
failed on the preview toolbar's focus rings and tooltips. It predated this change, and it has since
been repaired.

## The Menu sheet's horizontal scroll (2026-12-03, follow-up)

Reported again after the sidebar fix as "the Menu sidebar is still horizontally scrollable" — and
the report was right: the earlier fix patched `app-sidebar.tsx`'s inner scroller, but the element
that actually scrolled the Menu panel is the **sheet body wrapper** in `components/sheet.tsx`.

**Cause (measured, not guessed).** Same CSS trap, different element: the body wrapper carried
`overflow-y-auto` alone, which computes `overflow-x` to `auto`, so it was a horizontal scroll
container. What widened it was not sidebar content but **tooltips**: they are `position: absolute`
bubbles inside that box, and an absolutely-positioned descendant still counts toward an ancestor's
scrollable overflow. On a 390 px phone the body measured `clientWidth 303 / scrollWidth 451`, and
the single offender was `sidebar-help-tip` — the "Help and documentation" bubble — reaching
**148 px** past the right edge. A real horizontal wheel moved `scrollLeft` from 0 to **148**.

**Why the first fix missed it.** The footer (theme, help, collapse buttons and their tooltips) is
rendered *outside* `app-sidebar.tsx`'s inner scroller, so that scroller's `overflow-x-hidden`
could never have contained them.

**Fix.** `overflow-x-hidden` on the sheet's body wrapper (`src/ui/components/sheet.tsx:159`),
carrying a comment with the measurements.

**Verified in Chromium, one fresh page per candidate so no state leaks between runs:**
baseline `scrollLeft` 148 after a wheel; with the fix it stays **0** at 390 and 768 (1440 has no
sheet — the desktop rail). Candidates rejected on evidence: anchoring the help tooltip `left: 0`
still left the box scrolling to 148 (other bubbles overflow too), and `overflow-clip-margin` does
not apply because the box is not `overflow: clip`.

**What it clips.** Nothing the user reads: with every tooltip hidden, no non-tooltip element in the
sheet body extends past its right edge, and the bubbles were already being clipped at that edge —
that is exactly why the symptom was a scrollbar rather than a visible bubble.

**Test.** `tests/workspace-sheet.test.tsx` gains "cannot be scrolled sideways by the tooltips
inside it". Mutation-checked: removing the class fails it (8 → 1 failed).

**Also added**, in the earlier `app-sidebar` fix's spirit but now proven insufficient alone:
`tests/app-sidebar.test.tsx`'s "never scrolls sideways" still holds for the inner scroller.

### Follow-up: remove the overflow instead of only clipping it

An independent reproduction subagent confirmed the fix commit (`7396a0f`) — wrapper
`303 / 451`, wheel `0 → 148` before; `0 → 0` after at 390 and 768 — and made a fair criticism:
the fix **clips** the axis rather than removing the overflow, so `scrollWidth` stayed 451 and a
regression test must assert the gesture, not `scrollWidth == clientWidth`. It also measured an
alternative: `align="end"` on the help tooltip drops the scroll width to 303.

That alternative was checked rather than taken on trust, and it is **half right**:

- In the **sheet**, end-aligning the help bubble removes the overflow at source. Measured:
  `scrollWidth` 451 → **303**, the bubble 197 px wide sitting at 83–280 inside a 303 px body,
  `opacity: 1` on hover — so it still works, and nothing is merely clipped.
- On the **desktop rail** the same change is a regression: the rail is pinned to the left of the
  viewport, so an end-aligned bubble hung off screen — left edge at **-84 px** expanded and
  **-168 px** collapsed.

So the alignment is now `align={inSheet ? "end" : "start"}`, with the measurements in a comment.
Both remain in place: the tooltip no longer overflows the sheet, *and* the body keeps
`overflow-x-hidden` so the next absolutely-positioned bubble cannot reintroduce the scroll.

**Verified:** at 390x844 and 768x1024 the sheet body now measures **303 / 303** with clipping
disabled — the overflow is genuinely gone, not hidden — and a horizontal wheel leaves
`scrollLeft` at 0. The rail's tooltip stays on screen in both states (92–299 expanded, 8–215
collapsed).

**Tests:** `tests/app-sidebar.test.tsx` gains "aligns the help tooltip inward in the sheet and
outward on the rail", mutation-checked (forcing `align="start"` fails it). 18 pass there, 57
across the four sheet/sidebar suites.

### The audit's answer, and the one case it missed

The audit subagent swept every `overflow-x: auto|scroll` box on all five surfaces at three
widths plus the desktop rail, and found **no other horizontal scroller of the Menu's class** — the
Menu sheet now measures 303/303 with 24 wheel points moving nothing. It also confirmed the cause
independently (hiding `sidebar-help-tip` alone took the body from 451 to 303; the other two bubbles
changed nothing) and flagged that the rail would become the same bug if
`app-sidebar.tsx:238`'s `overflow-x: hidden` were ever dropped — which is exactly why the
rail-vs-sheet alignment is now pinned by a test rather than left implicit.

It dismissed one finding as "not a scroller", and there it was wrong: **Settings at 390 px did
scroll**, 4 px, on a real wheel gesture (it had measured the state *after* my uncommitted fix, so
its 370/370 was correct but not the pre-fix truth). Cause traced by hiding children until the
scroll width collapsed: the disclosure heading is deliberately full-bleed
(`-mx-1` + `w-[calc(100%+0.5rem)]`) to bleed into its section body's padding — but below `lg`
that body is `max-lg:p-0`, so on a phone there was no padding to bleed into and the row sat 4 px
past the page on each side (`scrollWidth 374` against `clientWidth 370`).

`max-lg:mx-0 max-lg:w-full` cancels the bleed exactly where there is no padding, removing the
overflow at source. Verified 370/370 with clipping untouched at 390, 768 and 1440, wheel moving
nothing. Test mutation-checked.

**Final sweep:** 20 cases (4 surfaces x 5 widths from 360 to 1440, menu sheet opened where it
exists) each driven with horizontal wheel gestures at four points — **0 scrolling**, window and
document included. 111 tests pass across the six related suites.

### Correcting the audit's "latent item"

The audit's point 3 was that the desktop rail "only fails to scroll because
`app-sidebar.tsx:238` clips x", and that removing that clip would reproduce the Menu bug. Measured,
that is not what the code does:

- The rail's `nav[data-testid=app-sidebar]` is `overflow: visible`, so it **cannot scroll at all** —
  `nav.scrollLeft = 500` clamps to 0, and a real horizontal wheel over the footer moves nothing
  (checked expanded and collapsed). An `overflow: visible` box is not a scroll container, so no
  declaration on line 238 could be "guarding" it.
- The footer's tooltips are **not inside** the inner scroller (`inner.contains(helpTip) === false`),
  so line 238's `overflow-x: hidden` never covered them either.

The nav *does* overflow (215/294 expanded, 47/212 collapsed) — that part of the audit is right — but
the reason it is harmless is its own `overflow: visible`, not a neighbouring clip. The real risk is
therefore the opposite of the one described: adding `overflow-y-auto` to the nav would turn its
footer bubbles into exactly the Menu bug.

That is now pinned: "keeps the rail's own box unscrollable, so a bubble cannot drag it" asserts the
nav carries no overflow declaration of its own. Mutation-checked by adding `overflow-y-auto` to the
nav, which fails it. 19 tests pass in `tests/app-sidebar.test.tsx`.

## PRD 09 — concurrent agents (in progress)

Goal: *one foreground agent must be able to delegate multiple independent coding tasks, execute them
concurrently in isolated Git worktrees within one shared Unkernel workspace, and reliably integrate their
results.* Plan and the §22 inspection findings: `docs/prd09-implementation-plan.md`.

### Where PRD 09 actually stood before this work

`orchestration.ts`, `task-registry.ts`, `worker-protocol.ts`, `cancellation.ts`, `subagent-result.ts` and
`integration.ts` were **2759 lines with 189 passing tests and zero importers in `src/`**. Every test planned
against a tree it built itself. Nothing constructed an orchestrator, created a task, or ran
`git worktree add`. That is why the PRD had no capability despite a green suite: a module plus its tests is
not a call path.

Also checked, because the goal asked for a revival: `.claude/worktrees/prd-09` is **107 commits behind
`origin/main` with no unique commits** (its only artifacts, `src/agents/{types,settings}.ts`, are superseded
by `src/agent/orchestration.ts`), and the seven `agent-*` worktrees hold PRD 07 gateway and sidebar work,
**no agent code**. There was nothing to revive; PRD 09 is built forward from `main`.

### Landed (all on `main`, all mutation-checked)

| Commit | Phase | What it is |
| --- | --- | --- |
| `02a8c16` | §8 / 3 | `src/agent/worktree.ts` — worktree allocation, path validation, cleanup that cannot delete unmerged work. **26 tests**, 9 mutations caught. The product had no worktree capability at all before this. |
| `23a6bff` | §4, §6 / 1, 4 | `src/agent/subagent-host.ts` — the production call path. Enforces the §7 limit, §9 dependency gate, §13.1/§13.3 cancellation and isolation, §10 evidence-based classification, §8.1/§8.3 worktree lifecycle. **24 tests**, 12 mutations. |
| `3dc5853` | §4 / 2 | `src/agent/tools/subagents.ts` — `spawn_subagent`, `list_subagents`, gated on a `SubagentPort` so a session with delegation off is never offered them. **16 tests**. |
| `fe3e6f1` | §22 | `docs/prd09-implementation-plan.md` — the plan the PRD requires before architecture changes. |
| `1fedb87` | §14 / 6 | `src/ui/subagent-view.ts` — the pane's pure view model. **19 tests**, 8 mutations. |

Verified on the landing branch: `tsc -p tsconfig.json --noEmit` exit 0; **134 tests pass** across
`worktree`, `subagent-host`, `subagent-tools`, `task-registry`, `orchestration` (and `subagent-view` after
`1fedb87`).

### Deviations, stated not buried

- **§6 worker hosting is an injected `SubagentRunner`, not a Web Worker.** `runAgentLoop` is already async and
  does not block the UI thread; a Worker cannot hold the live `ToolContext` ports and §6.3 says it is not
  durable execution anyway. The runner is the only thing a real Worker host would implement, so this is a
  deferred detail, not a design change. Everything that *is* enforced — limit, gate, lifecycle, cancellation,
  isolation, classification — lives in the host regardless.
- **`spawn_subagent` waits, bounded.** The conversation is not blocked, but handing control back to the model
  mid-task is not implemented. `list_subagents` exists so a bounded wait is honest rather than silently lossy.

### Verified the hard way (mistakes worth keeping)

Three of my own tests were green for the wrong reason and a mutation sweep found them:

1. An assertion on `runner.runs.length` could not fail — the double's push was not ordered against the
   `settled()` await. Replaced with the per-run invariant *"if it ran, it had a worktree"*.
2. The probe itself **threw inside the code path it measured** (`undefined.path`) and the host's own catch
   swallowed it, so it recorded nothing and passed on exactly the state it was meant to reject.
3. Forcing `taskSpec.worktree = null` was invisible, because the other tests asserted on the runner's
   `worktree` argument rather than the task the host publishes.

One mutation survives by design: deleting the host's own `signal.aborted` check still reports `cancelled`,
because `task-registry.ts` refuses to move a terminal task (§5.1). Two layers, documented in the test.

### Since then (2026-12-05, later the same day)

The list above was accurate when written and is now done except the last item:

- **§7/§15 settings.** `maxConcurrent` and the delegation switch are persisted preferences with validated
  reads (`parseSubagentPreferences` clamps rather than rejects: 99→12, 0→1, 3.7→3, a non-number → the
  default), read at the one seam that can act on them (`subagentPortFor`/`subagentDelegationFor`), and
  exposed in Settings. Deliberately *not* preferences: worktree isolation (§8.1) and automatic merge (§11.2).
- **§14 pane, mounted.** `SubagentsPanel` is the **Agents** inspector tab, fed from the host the session
  built via `useAgentChat` — which subscribes to the host and re-reads the tree on change, rather than
  reading a mutable buffer during render (the freeze `App.tsx` already records for the console panel). Cancel
  is omitted entirely before a session exists, so the pane offers no button that would do nothing.
- **§11 reachable.** `review_integration` was written, tested and **never built**, because the session had no
  integration port — the tool was unreachable and the foreground agent would have merged blind. Now
  `environmentIntegrationProbe` supplies the facts, and a test asserts the tool is in a real session's tool
  set. The probe reports a failed git read as *absent*, never empty; an empty `ancestorsOfHead` is a claim
  that the head commit is the root commit.
- **A doc comment was wrong.** `AgentSessionOptions.delegation` said "default: on"; the code builds no host
  unless asked. The behaviour is right (the app's `subagentDelegationFor` is the default that matters, and it
  is on for a user who has not switched it off) and the comment now says what happens.

### The clause-by-clause audit, and what trusting the phase table cost (2026-12-05)

The phase table said rows 4–7 were done. Four of them were. Auditing the PRD clause by clause against the
code — rather than against the table — found six things the table hid. Each is recorded in
`docs/evidence/prd09-concurrent-agents.md` with the measurement that found it:

| Clause | Finding | State |
| --- | --- | --- |
| §12 | `host.instruct()` returned `{ok: true}` and **delivered nothing**. `runAgentLoop` had no inbound seam. The API lied in the one direction a caller cannot detect. | in progress |
| §14.2 | Detail fields missing: task description, individual progress, tool calls, test report. | in progress |
| §14.3 | Activity compression did not exist; `steps` was a bare count. | in progress |
| §8.5 | Nothing shared dependency directories into a worktree, so **no subagent could run this repo's tests** and §8.6's "report tests executed" was structurally unsatisfiable. | in progress |
| §13.4 | `recordWorkerFailure` and `decideRetry` have no caller in `src/`. Worse: the runner-throw path `return`ed **before** the worktree-preserve block, so a crashed run's worktree was never recorded through `planCleanup`. | in progress |
| API hygiene | `InstruseOutcome` — a typo in an exported type of the host's public API. | fixed |

An export-by-export reachability check, with a positive control (`planCancellation`'s 5 callers) so "zero
callers" is a measurement rather than a broken grep, found six `cancellation.ts` exports with no caller.

**The lesson, which is this PRD's own diagnosis repeating:** a module plus its tests is not a call path, and
a phase table is not evidence. The first is why PRD 09 had 2759 lines and no capability; the second is why
four finished phases sat next to three unfinished ones and the table said "done" for all seven.

### Next

- **Nothing in PRD 09 has run in a real guest.** Every git fact, worktree and subagent loop is proved through
  an injected port or a `FakeEnvironment`. The acceptance criterion is proved end to end *in tests*
  (`tests/prd09-end-to-end.test.ts`) and not in the Unkernel guest.
- `review_integration`'s probe is exercised only through a fake `GitPort`, never against a real repository.
- A workspace that is not a git repository fails every delegated task at worktree allocation. Deliberate
  (§8: a subagent never works in the shared tree) and reported rather than silent, but it means "delegation
  on" is not "delegation works everywhere".

## 2026-12-05 — three branches landed on main, verified

Each was verified in its own worktree before landing, not taken on its author's word.

| Landing | Commit | Evidence |
| --- | --- | --- |
| §13.4 worktree fate recorded on **every** terminal path (crash, cancellation, host bug) | `6132795` | 3 tests die when the crash-path record is removed; 57 tests green |
| §12 instruction delivery (`openInstructions`/`drain`, one pull per turn) | `a4ff389` | rebased by hand onto main; a mutation that drains but returns `[]` kills 2 tests |
| §14.2/§14.3 detail view + compression, §14.5 instruct (+ stale §12 claims removed) | `cdb166e` | 3 mutations die (tests field, `lastProblem` reasons, re-added notice); full suite in flight |

The §12/§14 rebase was not mechanical. `feat/prd09-instruction-delivery` and `fix/subagent-crash-worktree-preserved`
both edit the same region of `subagent-host.ts`, and `feat/prd09-details-instruct` conflicted with the
`lastProblem` fix in `subagent-view.ts`. Both conflicts were resolved by keeping both sides, then
**mutation-checked in the merged tree** — a resolution can silently drop one side, and only a mutation proves
it did not.

Merging the instruction seam also **falsified a sentence on the details branch**: the app told the user
"Accepted into the task's channel. Nothing delivers it to a running loop yet (§12)." That was honest when
written and a lie once delivery existed. Removed, with the panel's notice seam kept and its test rewritten to
justify the seam on its own terms rather than on the gap being gone. The test that asserted the notice now
asserts its *absence*, so re-adding it fails.

**Full suite on merged main (`a4ff389`): 268 files passed / 7 skipped, 4560 tests passed / 8 skipped, exit 0.**
The CodeMirror `getClientRects is not a function` trace in the output is pre-existing (jsdom has no layout) and
its test passes.

## 2026-12-05 (later) — agent gets full control of the inline browser

User instruction, in three passes: *"always allow the agent to have full control of the inline browser, no need
for explicit permissions"*, then *"no user interruption is necessary, the agent always has full control"*, then
*"no need any protection"*. Implemented as removal, not as a disabled flag.

| Removed | Was |
| --- | --- |
| `src/ui/tab-arbiter.ts` + `tests/tab-arbiter.test.ts` (17 tests) | granted/released ownership, interruption, validity tokens |
| `PreviewOwnership`, `OwnershipStrip`, `tests/preview-ownership.test.tsx` | the strip and its hand-over/take-back button |
| the arbiter parameter and both an `act()`/`navigate` branches in `src/ui/browser-port.ts` | the `not-granted` / `interrupted` refusals |
| `App`'s `useSyncExternalStore` subscription to ownership | the pane's ownership prop |

Kept on purpose: the abort-signal check, the "no page is open" reply, `result.url` (the removed branch was its
only supplier), and `refusal` in `BrowserActionResult` with its four `refusalFailure` branches — unreachable
today, but a future real refusal must reach the model as a reason rather than a bare "failed". Its test was
retargeted to a scripting-blocked refusal rather than deleted.

This **knowingly reverses PRD 07 §9.3** ("never let an agent unexpectedly take over a browser tab while the
user is actively interacting"). Each site says so instead of leaving the old requirement looking satisfied.

**Tests: 56 passed** (browser-actions + browser-tools). The §9.3 block now pins the opposite behaviour: a click
with nothing granted, three actions in a row, no abandonment on user input, no refusal. Mutation-checked by
restoring the arbiter consult from git — the "clicks on a tab nobody handed over" test fails.

### Also: the error notice that escaped its border

A real 403 from the provider is one unbroken ~200-character token (a key-limit URL with no spaces). As a bare
text node in a flex row it could not wrap, so it crossed the notice's border and went under the next column.
Fixed with a `min-w-0 break-words` span (`min-w-0` is required as well: a flex item's `min-width: auto` is its
min-content size, so the child would still refuse to shrink). Test uses the measured message and asserts on the
wrapper — removing it fails the test. Not fixed by truncation, and the test asserts that too.

### Note to self: the OpenRouter key in the user's report is exhausted

`HTTP 403 — Key limit exceeded (total limit) ... $0.01 of $0.01 used; does not reset`. That is a billing state at
the provider, not a bug in this repository: every model call will keep failing until the key is replaced or
raised. Not something a code change can fix; flagged to the user.

### §14.5 diff inspection — parked, not abandoned

`src/ui/subagent-diff.ts` (a real-git `parseUnifiedDiff`, 12 tests, all fixtures from `git` in a scratch repo)
and the view/panel wiring are committed on `wip/prd09-diff-inspect` rather than on main: the parser, the
`SubagentDiffView` row field and the panel's three-state rendering are done and mutation-checked, but
`use-agent-chat.ts` still lacks the fetch hook, so that branch does not typecheck. It was parked when the
browser work became the priority, so that main stayed green. **Next step there**: `requestSubagentDiff` running
`diffCommand` through the guest, plus a reachability test.

## 2026-12-05 (later still) — §14.5 diff inspection landed; the last PRD 09 item

**Full suite on `21b1569`: 272 files passed / 7 skipped, 4681 tests passed / 8 skipped, exit 0** (pinned
worktree, nothing else running). That covers the §14.5 landing; the docs commit after it is docs + one test.

| Landing | Commit | Evidence |
| --- | --- | --- |
| §14.5 diff inspection end to end | `3ad6eec`, `21b1569` | 14 parser + 8 panel + 8 hook tests; 8 mutations die |
| the committed merge conflict + stale §12/§14.5 claims | `220bee5` | 4 new doc tests; 6 mutations die |

The chain is now: `host.branches()` + `host.baseCommitOf()` → `diffCommand` → `git` on the guest with a 2 MiB
budget → `parseUnifiedDiff` → `SubagentRow.diff` → hunks with line numbers. Fetched when a row is opened, not
at mount.

### Two real parser bugs were caught by the end-to-end test, not by the parser tests

1. **`added`/`removed` were always 0 for an ordinary modification.** They were read from the hunk header with
   a rule that only fired when a hunk created or deleted the whole file. Worse, one parser test *asserted*
   `added: 0` with a comment rationalising it — the test had been written to match the broken output. Both the
   rule and the test are corrected; the counts now come from the body lines git printed.
2. **Every diff gained a phantom trailing context line.** `split("\n")` leaves a final `""`, and an empty line
   was accepted as context. A real blank context line is `" "`, and that case has its own test so the fix
   cannot regress into dropping blank lines.

`FakeEnvironment` gained `truncated` on a scripted result — it was hard-coded `false`, which made every
caller's truncation branch untestable, including "this diff was truncated".

### A merge conflict was committed to `docs/prd09-implementation-plan.md`

Found while checking the remaining PRD 09 gaps: two `<<<<<<<`/`>>>>>>>` blocks had been committed to `main`,
with two different and partly-true accounts of the same §12 state inside them. Resolved, and the doc's claims
corrected in both directions (it said nothing calls `host.instruct`; `App.tsx` does). Now guarded by
`tests/prd09-docs-status.test.ts`, which reads the source to check the prose.

Four mutations survived my first attempt at that test and each exposed a real flaw: a substring check passed
on the identifier appearing in prose elsewhere; the set comparison was one-directional; the caller scan
included `tests/`, where `tests/cancellation.test.ts` mentions all six helpers so every one looked used; and
my paragraph regex used `$` under the `m` flag, which is end-of-line, not end-of-string.

### What was still not implemented here has since landed (see the sections above)

This paragraph used to name **subagent-initiated clarification (§12)** as the one genuine gap, on the grounds
that `SubagentProgress` had three cases and a question would need a fourth plus a loop turn that can wait.
That analysis was right about the shape and wrong about the cost: `d7a4d43` made exactly that change, and the
waiting turn is `InstructionInbox.ask` with a `null` timeout result rather than a new scheduler. So the item
is closed and this note stands only to record that the estimate was pessimistic.

Every PRD 09 requirement is now on `main`: §4–§9 (runner, concurrency, worktrees, dependencies), §10 (git
paths), §11 (integration review), §12 (foreground → running subagent *and* subagent → foreground questions),
§13 (cancellation/failure, every terminal path, retry decided by policy), §14 (panel, detail view, compression,
instruct, diffs). Five `cancellation.ts` exports remain uncalled and are documented as measured-redundant.

## 2026-12-05 (latest) — §12 clarification landed; §13.4's retry rule is now computed, not recited

**Subagent-initiated clarification (§12) is implemented** (`d7a4d43`). A subagent that needs a decision now
has a real way to ask and to be answered:

`ask_foreground` tool → `InstructionInbox.ask(question)` → the question reaches the parent as an activity
message *before* the wait, and the host's `pendingQuestions()` → the foreground's next `list_subagents` prints
`— ASKS: <question>` → the foreground answers with the new `send_subagent_instruction` tool → the answer is
delivered through the **existing** instruction channel and settles the waiter.

Three design choices worth keeping:

- **No second channel.** The answer is simply the next instruction to that task. §12 makes the foreground the
  authoritative channel, and a separate "answers" path would be a second thing to get wrong.
- **A `null` from `ask` is not "no answer yet".** It means nobody is going to answer — the run was cancelled,
  the host shut down, or the timeout passed — and the caller must carry on or fail rather than wait again.
  Resolving only on an answer is how a subagent hangs for ever while the UI says "waiting".
- **The ask tool is built per run, only when that run has an inbox.** It is not in `SUBAGENT_TOOL_NAMES`
  because a shared instance would be one task's question arriving on another's; and with no inbox there is
  nobody to answer, so offering it would be a tool that can only fail.

An instruction queued *before* the question is **not** taken as its answer — there is a test for exactly that,
because the queue and the waiter are easy to conflate.

**A real bug of my own making, caught while wiring this: the crash path recited §13.4 instead of applying it.**
The preserved-worktree reason for a crashed run ended with "this run must not be retried automatically" — true,
and computed by nothing. `decideRetry` (the module that owns that rule) had no caller anywhere, so the policy
could have changed and the sentence would have gone on saying it. Fixed in `cb1aeae`: the crash path calls
`decideRetry({ taskId, attemptsMade: 1 })` with idempotency deliberately unclaimed (absent claim = non-idempotent
work, the conservative direction §13.4 asks for), carries the decision on the `crashed` ending, and quotes it.
The test now fails if the call is stubbed out — verified by mutation.

That moved the honest count from six uncalled helpers to **five**, and `tests/prd09-docs-status.test.ts` did its
job: it derives the list from the source and rejected my first attempt, where the count word said "five" while
the bullet still backticked six names. The doc note had to become its own bullet.

| Landing | Commit | Evidence |
| --- | --- | --- |
| §12 subagent → foreground questions, end to end | `d7a4d43` | 9 clarification + 8 tool + 5 runner + 1 end-to-end tests |
| §13.4 retry decided by policy in the crash path | `cb1aeae` | crash test asserts the module's refusal code; mutation of the call dies |
| docs: six → five uncalled helpers, `decideRetry` wired | `5483bce`, `cb1aeae` | `prd09-docs-status` derives the list; it caught my stale count |
| the ask round trip through the real loop runner | `b814e47` | turn 2's tool-result message carries the answer; 3 mutations die |

**Full suites, each in a pinned detached worktree at the commit named** — a suite result belongs to the tree
it ran on, so these are listed rather than collapsed into one "suite is green" claim:

| Commit | Files | Tests | Exit |
| --- | --- | --- | --- |
| `d7a4d43` (§12 clarification) | 274 passed / 7 skipped | 4702 passed / 8 skipped | 0 |
| `cb1aeae` (§13.4 retry decided by policy) | 274 passed / 7 skipped | 4702 passed / 8 skipped | 0 |
| `04b3ac6` (+ the ask round trip through the real runner) | 274 passed / 7 skipped | 4703 passed / 8 skipped | 0 |
| `d2e5504` (+ §13.1 process termination, §9 blocked-dependant fix) | 274 passed / 7 skipped | 4709 passed / 8 skipped | 0 |

The test count rises by exactly the tests each commit added and by nothing else, which is the useful part of
listing them: a suite that stays at one number while the code changes is a suite that is not running what you
think it is.

**The join is now tested, not assumed** (`b814e47`). The gate was covered with the real runner, and the waiting
machinery against the real host, but nothing proved a model's `ask_foreground` call actually parked the run and
wore the answer as its result — and `session.ts` ships exactly that join. A scripted provider now drives the
real `createLoopSubagentRunner` for two turns and the assertion reads the *tool-result message the model was
given*. My first version of that test checked the outcome summary instead and **survived a mutation that
discarded the answer entirely**, because the second turn's own scripted text contained the answer too. Three
mutations now die: answer discarded, announcement dropped, question never withdrawn.

The remaining limit is unchanged and is **environmental, not code**: the OpenRouter key is exhausted
(`$0.01 of $0.01 used; does not reset`), so every model call 403s. That blocks the real-guest end-to-end run
PRD 09 still lacks — a subagent asking a question in a live session, answered from the panel. Everything above
is verified against the runner, host and tools with a fake provider; none of it has been seen working with a
real model, and replacing the key is the only way to see that.

## 2026-12-05 (final) — PRD 09 audited clause by clause against the PRD, not against my own summary

I had been reporting PRD 09 as complete from my own notes. This pass re-read `prds/09-concurrent-agents-prd.md`
§11, §12, §13 and §14 and checked each clause against the code. Four things came out of it, and only one was a
code change.

**1. §12 lists six kinds of subagent → foreground message; I had implemented five and documented four.**
Progress, completion, failure, blockers and clarification were all reachable. The sixth — "requests for
additional instructions" — shares `ask_foreground` with clarification *on purpose* (same channel, same wait; a
second tool with the same signature would be a second thing to get wrong), but the tool's description only
advertised clarification, so a model missing an instruction had no reason to think the mechanism covered it.
Now both are named in the description and the `question` parameter (`3226995`). No behaviour changed, which is
the point: the requirement was met by accident and is now met on purpose.

**2. §13.4's retry rule was recited, not applied.** Covered in the previous section: `decideRetry` is wired
(`cb1aeae`), and the crash reason quotes the decision.

**3. Five `cancellation.ts` helpers remain uncalled, and "redundant, not broken" was the wrong level of proof.**
That argued the class. Checked one at a time (`6408fb9`), each fails for its own reason:
`recordWorkerFailure` reconciles a *fleet* from one crashed worker and §6 makes this host an in-process runner
of exactly one task, so `assignedTaskIds` has no source; `sendInstruction`'s sender rules have no input to act
on (`instruct` takes no sender, and `context.subagents` is `null` in `subagent-runner.ts`, so a subagent cannot
reach the tool); and the three `AgentEvent` helpers have nothing to consume. The precedent for the opposite
outcome is already in the tree — `planCancellation`/`planFailureIsolation` are wired through
`snapshot().map(toTaskNode)` — so this is a known-shaped refactor, not an impossible one.

**A trap I nearly recorded as a verified fact:** `src/agent/loop.ts` exports a *different* `AgentEvent`
(discriminated on `type`, used all over the UI) from `cancellation.ts`'s (discriminated on `kind`). So
`grep -rn AgentEvent src/` returns plenty of hits and proves nothing about the §12 union. The valid check is
for the member kinds, and there are zero (`0a5510d`).

**4. §14.5 requires eight user controls; the panel offers seven and "Approve integration" is deliberately
absent** — asserted by a test, described nowhere (`75f4ac1`). §11 gives integration to the foreground agent and
§14.5 gives the user an approve control; the PRD does not say which wins. A panel button would satisfy §14.5's
wording and not its intent, since it would have no access to the review verdict, test run or conflict report
that §11.1 makes the merge depend on. Recorded as a deviation with what stands in for it, rather than left for
a reader to "fix".

**The one thing that is still not verified, and cannot be from here:** the OpenRouter key is exhausted
(`$0.01 of $0.01 used; does not reset`), so every model call 403s. A subagent has never asked a real model's
question and had it answered from the panel in a live session. The join is covered as far as a fake provider
and the real loop runner can take it (`b814e47`, three mutations die), and no amount of local testing closes
the last step — replacing the key is the only way to see it.

**Then a fifth thing, found by tracing a requirement instead of reading a report.** §13.1 says cancelling a
subagent must "terminate associated processes where appropriate", and the chain that does it is real — the
subagent's `ToolContext` carries the run's signal, `execute_command` passes it to `ProcessRegistry.start`, and
`start` forwards it to the guest. What was *missing* was any test of the forwarding: the only covered case was
"already aborted before starting". Both directions are now covered and the mutation that empties the forwarder
fails (`157a51e`). Worth noting how nearly this was missed: I had already written "cancellation terminates the
subagent's processes" into the docs from reading the code, which is the same mistake as trusting a comment. The
test is what makes it a fact.

### The audit found a real bug, and it was not one of the six helpers

I had a subagent audit the six uncalled `cancellation.ts` helpers independently. It confirmed the zero-caller
claim with a positive control and agreed with my per-helper verdicts — and then reported something I had not
looked for: **a task whose prerequisite failed never settled.**

Reproduced it myself before believing it: submit `a` and `b` (`b` depends on `a`), crash `a`, and `settled()`
never resolves — the tree sits at `[a failed, b queued]` for ever. `OrchestrationGate.finish` only touches a
*running* task (correctly: a task that never ran neither succeeded nor failed), but `settled` counts `pending` as
unsettled, so the gate could never say the tree was done.

That was not cosmetic. `spawn_subagent` awaits `settled()` with a 120 s bound, so on this path it **paid the
whole two-minute wait and then reported "Still running: b"** — a statement about a task that had never started
and never would. The foreground agent would read that as "wait a bit longer" and try again.

Fixed in `0c4e873` by wiring two things that already existed and were uncalled: `registry.isolate` (the §13.3
seam, written and never called) names the `blockedByFailure` set, and a new `gate.abandon(id)` marks each of
those failed. `abandon` refuses anything that is not `pending`, so it cannot shortcut a run that is in progress;
a running task still has to go through the host, which stops its process and records its worktree.

**The existing test had enshrined the bug as the specification:** it asserted `b?.status === "queued"` and never
awaited `settled()`, which is precisely why nothing caught it. Corrected, plus a transitive case (`a→b→c`) that
asserts the tree really settles, and three gate tests for `abandon`'s refusals. Two mutations: dropping the
abandon loop fails both host tests, removing the status guard fails two gate tests.

Worth stating plainly: I had reported "§13.4 is satisfied by policy" and the retry half was; the reconciliation
half was not, and I only found that by having someone check my work rather than by re-reading it.

## 2026-12-05 — PRD 09's own §21 asked for >90% coverage; measured, and it does not fully hold

§21's additional requirements end with "Greater than 90% coverage for new business logic". That was the one
clause in the PRD nobody had ever measured — every other clause was argued from the code. Measured with
`@vitest/coverage-v8` over the PRD 09 modules and their tests only (13 files, 355 tests):

| | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| **All PRD 09 modules** | **91.27%** | 85.73% | 94.52% | 91.27% |

So: the statement/line target is **met** (91.27%), the branch figure is **not** (85.73%). Both are stated
because "greater than 90% coverage" without naming the metric is exactly the kind of claim that gets quoted as
"90% covered" afterwards.

Per module, weakest first:

| Module | Stmts | What the number means here |
| --- | --- | --- |
| `worktree.ts` | 74.86% | The lowest, and the one that matters most: this is the module that creates and deletes Git worktrees. Untested are mostly `git` failure text variants, not decision logic, but "mostly" is an inspection, not a measurement. |
| `agent/integration.ts` | 78.69% | Conflict-detection edges (the `not-performed` branches). |
| `subagent-runner.ts` | 86.25% | The summarising and git-fact collection tails. |
| `subagent-host.ts` | 92.57% | The host's own lifecycle. |
| `cancellation.ts` | 99.16% | Nearly complete — including the five exports nothing calls, which are *tested and unused*. |
| `orchestration.ts`, `subagent-result.ts`, `subagent-view.ts` | 100% | |

The honest conclusion: **§21's coverage clause is met on statements and not on branches**, and I have not
written the tests to close the gap. Closing `worktree.ts` and `integration.ts` branch coverage is a concrete,
worthwhile next step that I am naming rather than claiming done. Do not report PRD 09 as fully meeting §21
without that sentence attached.

## 2026-12-05 — the Netlify deploy failure: three committed symlinks with absolute targets

Reported by the user mid-turn: `https://app.netlify.com/projects/larpable/deploys/6b139dbb718f7694e892bc03`
failed. It is the same defect as the `.tooling` breakage I hit locally an hour earlier, and it was **not**
PRD 09 logic — it was three symlinks committed by `0b68bce` ("feat(ui): mount the subagents panel as an
inspector tab (PRD 09 §14)"):

```
node_modules   -> /root/typescript_projects/larpable/node_modules
.tooling       -> /root/typescript_projects/larpable/.tooling
public/distros -> /root/typescript_projects/larpable/public/distros
```

All three slipped past `.gitignore` for one reason: the rules were written with a trailing slash
(`node_modules/`, `.tooling/`, `public/distros/`), and **a trailing slash matches directories only, never a
symlink**.

What each one did on a fresh clone (measured, not reasoned):

| Path | Failure |
| --- | --- |
| `node_modules` | Dangling → `ls node_modules/` returns `ELOOP` (errno 40). **Netlify cannot install.** |
| `public/distros` | Exists as a non-directory → `fetch-distros` dies with `EEXIST: mkdir .../public/distros`, because `mkdirSync(recursive: true)` raises EEXIST only for a symlink-or-file, so `prebuild` fails and `vite build` never runs. |
| `.tooling` | Dangling → every script that re-execs under `.tooling/node/bin/node` fails (`bun run fetch:node` died on `tar: Cannot exec xz`). |

Fixed in `ac8bd20` (the first two) and `946bdd6` (the third, which I found only by running the build on a
clean clone rather than reasoning about it). The `.gitignore` rules lost their trailing slashes.

**Verification, end to end, on a clean `git clone` of `origin/main` at `946bdd6`:** `bun install
--frozen-lockfile` → 350 packages, then `bun run build` → `✓ built in 36.84s`. That is the Netlify path, and
it is the evidence that the deploy is fixed rather than "should be".

The guard (`tests/tooling-not-committed.test.ts`) is deliberately **shape-based, not name-based**: it walks
`git ls-tree -r HEAD` for every mode-`120000` entry and asserts none has an absolute target. Fixing three
names by hand would have left the next `git add -f` of a similar link just as invisible. A second assertion
keeps the three ignore rules in the no-trailing-slash form. Both were mutation-checked — re-adding the
tracked symlink, and restoring a trailing slash — and each dies with its own explanation.

Cost of this detour, stated plainly: while diagnosing, `git checkout -f main` in the shared checkout replaced
the real `node_modules` and `.tooling` with the committed self-referential symlinks, so both had to be
re-provisioned (`bun install`, and extracting the already-downloaded, SHA-verified Node tarball by hand
because `bun run fetch:node`'s own `tar` call hit the broken link). Nothing was lost, but the checkout was
unusable for several minutes and the fix would have been cheaper to find with `git ls-tree -r | grep 120000`
first.

## 2026-12-05 — "revive the agents in `.claude/worktrees/`": surveyed, and there is nothing to revive

The goal's wording points at `.claude/worktrees/`, so I finally examined it rather than assuming it held
PRD 09 work. Surveyed all 11 worktrees by `HEAD`, commits ahead of `origin/main`, and working-tree status:

| Worktree | HEAD | Ahead of main | Uncommitted |
| --- | --- | --- | --- |
| `agent-a0e4c9dc70ad70f80` | `600f1f8` | **1** — `feat(gateway): … port-<n> preview route (PRD 07 phase 1A)` | `node_modules` symlink only |
| `agent-a1f977d1d1dfa3da8` | `efc2695` | **1** — `feat(ports): workspace port discovery … (PRD 07 phase 1)` | `node_modules` symlink only |
| `agent-a36ae4498d1662291` | `a89e133` | 0 | scratch: `.git-commit-msg.txt`, `.scratch-shots.ts`, `.shots-sidebar/` |
| `prd-07` | `df9465b` | 0 | 8 modified, 3 untracked |
| `prd-08` | `df9465b` | 0 | 2 untracked |
| `prd-09` | `df9465b` | 0 | 2 untracked |
| the other five | `df9465b` | 0 | clean |

**No PRD 09 work is stranded there.** The only unique commits are PRD 07 (ports and the gateway), which are
not this goal. Every PRD 09-era worktree sits on `df9465b`, which is 177 commits behind `origin/main` and
whose content is already superseded.

`prd-09` does carry an untracked `src/agents/` — **plural** — that main has no equivalent of:

```
src/agents/types.ts     213 lines   SubagentStatus = PENDING|QUEUED|INITIALIZING|RUNNING|WAITING|COMPLETED|FAILED|CANCELLED
src/agents/settings.ts  115 lines   an "Agents" settings model with isolatedWorktrees:true forced
```

It is a **parallel, abandoned design**, not unfinished work to salvage: main implements the same model as
`src/agent/orchestration.ts` + `SubagentPreferences` in `src/ui/preferences.ts`, under singular `agent/`,
with the same status set, the same "worktrees always on" rule, and the same clamp-don't-reject validation —
all of it wired into a call path and covered by the suite. Reviving it would mean a second orchestration
model for the same PRD. Recorded here so the next reader does not re-litigate it: **checked, superseded,
deliberately not revived.**

One thing did come out of the survey, and it is not PRD 09: `.claude/` is untracked in the shared checkout
while `prd-07` holds 8 modified files. That is a separate goal's business and I have left it untouched.

## 2026-12-05 — the §4 call path, traced from the real UI entry point instead of asserted

The recurring doubt is "a module with tests is not a capability; is it wired?" That question was answered by
grep once before and the answer changed; here it is traced end to end with file:line, so the next reader can
re-check it in one command each instead of trusting the paragraph.

```
Settings → Agents switch (preferences.subagents.enabled)
  └─ src/ui/App.tsx:363        const subagentDelegation = useMemo(() => subagentDelegationFor(preferences.subagents), …)
  └─ src/ui/delegation.ts:42   subagentDelegationFor()  → null when enabled !== true, else { maxConcurrent }
  └─ src/ui/App.tsx:388        passes `delegation: subagentDelegation` into the chat hook
  └─ src/ui/use-agent-chat.ts:256   `delegation: current.delegation ?? null` into createAgentSession
  └─ src/agent/session.ts:281  createSubagentHost({ runner: createLoopSubagentRunner({ provider, environment, … }), worktrees, … })
       ├─ runner        = the real agent loop against the real provider/guest (§4)
       ├─ worktrees     = allocateWorktree/planCleanup over the environment's git port (§8)
       └─ maxConcurrent = OrchestrationGate limit (§7)
  └─ the host registers §4's tools: spawn_subagent, list_subagents (+ ask_foreground, review_integration)
  └─ src/agent/session.ts      tools are appended to the *foreground* agent's tool list, so the model can call them
```

Two properties worth naming, because each was a real bug that a unit test could not see:

- **`null` vs absent is load-bearing.** `use-agent-chat.ts:249` keeps an *absent* port distinct from an
  explicit `null`; coercing absent→null switched delegation off for every caller that did not pass one.
- **The gate is shared per workspace, not per session.** `session.ts:265` documents that a caller which
  built its own host owns it, so wrapping it in another would give the workspace two gates and double §7's
  limit.

Proof that this path executes (not merely exists): 24 tests across the three join-point files —
`tests/agent-session.test.ts` (6: delegation built/off/`null`/explicit-tool-list), 
`tests/use-agent-chat-subagents.test.tsx` (12), `tests/prd09-end-to-end.test.ts` — all green.

**The honest limit, unchanged:** the end-to-end test fakes the two outer edges (the model, and the guest's
git). It proves the *orchestration* is joined; it does not prove a guest can host it. That needs a browser run
with a working model key, and `docs/prd09-implementation-plan.md` records the exhausted OpenRouter key as the
blocker. "Wired" here means the app really builds the host and really offers the tools; it does not mean the
full loop has been observed in a browser.

## 2026-12-05 — CORRECTION: §21's coverage target **is** met; my earlier table was wrong

Retracting the previous section. I published 91.27% statements / **85.73% branches** and concluded §21 was
"met on statements and not on branches", naming `worktree.ts` at 74.86%. Measured over the **whole suite**
with `--coverage.include` scoped to the PRD 09 modules, the real figures are:

| | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| **All PRD 09 modules** | **97.64%** | **91.10%** | **98.02%** | **97.64%** |

Every metric clears §21's ">90%". Per module, weakest first:

| Module | Stmts | Branch |
| --- | --- | --- |
| `ui/subagent-diff.ts` | 93.56% | 84.61% |
| `agent/tools/ask-foreground.ts` | 91.80% | 88.23% |
| `agent/tools/integration.ts` | 95.27% | 89.83% |
| `agent/subagent-runner.ts` | 95.21% | 89.54% |
| `agent/subagent-host.ts` | 96.51% | 88.58% |
| `agent/worktree.ts` | **98.12%** | 90.28% |
| `orchestration.ts`, `subagent-result.ts`, `subagent-view.ts` | 100% | 90–96% |

**Why the first table was wrong, precisely.** I ran a hand-picked list of 13 test files instead of the suite.
`src/agent/worktree.ts` is reached by **ten** test files — `subagent-host`, `subagent-runner`,
`agent-session`, `prd09-end-to-end`, `review-integration-offered`, `subagent-host-subscribe`, and four more
— and my list ran three. So the module I singled out as "the lowest, and the one that matters most" was
under-measured by 23 points. The same inflation applied to `agent/integration.ts` (78.69% → 98.57%) and
`subagent-runner.ts` (86.25% → 95.21%).

The failure was not randomness: hours earlier I had confirmed that a *bad* `--coverage.include` glob produced
~74%, and then published a *differently* wrong 74.86% without noticing the coincidence. A partial measurement
is more dangerous than an empty one because the number looks plausible. Rule adopted: **a coverage figure is
meaningless without the test selection that produced it, and the honest selection is the whole suite filtered
by file.** `docs/prd09-handoff.md` is corrected to the same numbers.

## 2026-12-05 — the live browser run: the key is valid but its budget is spent (measured, not recalled)

`docs/prd09-implementation-plan.md` has recorded "the OpenRouter key is exhausted" as the blocker for the
end-to-end browser run since earlier today. Repeatedly asserted from memory, never re-measured — so measured
now, against the actual key the dev server reads (`.env.local`, `LARPABLE_OPENROUTER_DEFAULT_API_KEY`):

```
GET https://openrouter.ai/api/v1/key  →  200
{"label":"sk-or-v1-9a0...18d", "limit":0.01, "limit_remaining":0,
 "budgets":[{"scope":"key_limit","limit_usd":0.01,"spend_usd":0.01170258,"remaining_usd":-0.0017}]}
```

So the key **authenticates** and is **over its $0.01 key limit** (`limit_remaining: 0`, spend $0.0117).
That is the whole blocker: an OAuth/401-style "bad key" story would have been wrong, and so would "the code
cannot do it". To run the browser proof, raise or replace that key limit — nothing in the repository needs to
change.

Note on how this was nearly mis-measured: `env | grep OPENROUTER` shows **nothing** and a curl "with the
env var" returns **401**, because the key is not exported into the agent's shell — it lives in `.env.local`.
Reading the 401 as "there is no key" would have been an absence conclusion from the wrong configuration,
which is the same mistake as instance 6 in my honesty notes.

## 2026-12-05 — full suite on the final tip `2736f4e`: green

```
git worktree add --detach /tmp/fullsweep-final3 2736f4e   (a clean detached tree, node_modules/.tooling linked in)
NODE_OPTIONS=--localstorage-file=/tmp/ls-f3.db  vitest run
  Test Files  275 passed | 7 skipped (282)
  Tests       4713 passed | 8 skipped (4721)
  EXIT=0                       Duration 245.12s
```

Per-commit, so no single "green" is asked to cover commits it never saw:

| Tip | Files | Tests | Exit |
| --- | --- | --- | --- |
| `d7a4d43` | 274 / 7 skipped | 4702 | 0 |
| `cb1aeae` | 274 / 7 skipped | 4702 | 0 |
| `04b3ac6` | 274 / 7 skipped | 4703 | 0 |
| `d2e5504` | 274 / 7 skipped | 4709 | 0 |
| `60491cf` | 274 / 7 skipped | 4709 | 0 |
| `946bdd6` | 275 / 7 skipped | 4711 | 0 |
| **`2736f4e`** | **275 / 7 skipped** | **4713** | **0** |

The two extra test files since `60491cf` are `tests/tooling-not-committed.test.ts` (the symlink guard) and the
two join tests added to `tests/agent-session.test.ts`; 4713 − 4709 = 4 new tests.

## 2026-12-05 — two UI requests, both landed and suite-verified

**1. "remove: Queue · 1 waiting"** (`ff4c2d5`). Only the heading went: the queued messages, their statuses
and reorder/remove/edit/clear are untouched, and the section keeps `aria-label="Queued messages"` so a screen
reader still gets the region name. The test that pinned `toContain("2 waiting")` now asserts the absence
(no `waiting`, no `Queue ·`), so the heading cannot return without a deliberate edit; restoring it fails with
`expected 'Queue · 2 waitingRunning…' not to contain 'waiting'`.

**2. "Make all the user messages copyable and restorable … and all the agent messages copyable"** (`6f5f50e`).

- **Copy on both roles.** Copies `entry.text` — the *source* string — not the row's rendered text. This is
  load-bearing for an assistant reply: it renders markdown, so `textContent` is prose and copying that would
  drop the backticks and fences. A mutation strips backticks from the copied string and the test dies, so the
  distinction is observed rather than assumed.
- **A failed copy is visible.** `navigator.clipboard` is absent in an insecure context and `writeText`
  rejects when the document is unfocused; the glyph becomes a crossing alert and the label reads "Copy failed".
  Swallowing the catch kills that test.
- **Send again, user rows only,** through the same `chat.send` the composer uses. Verified rather than
  assumed: `send` → `controller.send` → `api.submit`, which runs when idle and **queues** behind a running
  turn (§5.10) — so restore cannot open a second concurrent turn by a side door. No restore on an assistant
  row: replaying a reply means replaying the user's prompt, which their row already offers.
- **No copy while streaming** — a half-written reply is not what anyone means to copy.
- Actions are `opacity-0` until hover/focus-within and always visible on a coarse pointer; `opacity`, not
  `hidden`, so they stay keyboard-focusable.

`tests/chat-row-actions.test.tsx` — 8 tests, five mutations verified to kill the right one.

Full suite on `6f5f50e`: **276 files / 7 skipped, 4721 tests / 8 skipped, exit 0** (283 files total; the new
file is `tests/chat-row-actions.test.tsx`).

## 2026-12-05 — Sign in with an OpenAI account (feat/openai-oauth)

### What is done

- `docs/openai-oauth.md` — the mechanism, measured rather than recalled: the authorize
  endpoint's accepted redirect URIs (only `http://localhost:1455/auth/callback` and its
  `127.0.0.1` form), the token endpoint's `access-control-allow-origin: *`, the id_token claims
  (`chatgpt_account_id`, `chatgpt_plan_type`), the model catalogue a ChatGPT Plus account is
  allowed, the `/responses` request shape, the streaming event names, and that a
  `function_call` + `function_call_output` round trip is accepted.
- `src/llm/openai-oauth.ts` — pure: authorization URL + PKCE, JWT claims, token-response →
  session, refresh taxonomy (dead token vs dropped packet), pending-login record.
- `src/llm/openai-session.ts` — the session record and the storage rules.
- `src/llm/openai-signin.ts` — the sign-in and refresh flows (network + storage in one place).
- `src/llm/openai-codex.ts` — the Responses-API provider with tools and SSE.
- `src/lib/openai-codex-proxy.ts`, `netlify/functions/openai-codex.ts`, `netlify.toml` — the
  same-origin proxy (three allow-listed routes, no server-side secret).
- `src/lib/openai-oauth-relay.ts`, `src/lib/openai-oauth-helper.ts`, `vite.config.ts` — the
  loopback callback listener on `127.0.0.1:1455`, started by the dev server.
- `src/llm/settings.ts` — a `chatgpt` provider kind, offered beside Default.

### How it was verified

- `bunx tsc -p tsconfig.json --noEmit` and `-p tsconfig.node.json --noEmit`: clean.
- Every endpoint claim in `docs/openai-oauth.md` was probed live with `curl`/Python on
  2026-12-05; the status codes are quoted in the doc.

### What is not proven

- **No human has clicked Sign in and seen OpenAI's consent page.** Every hop below that click was
  measured (§4a of the doc has the transcript: the helper accepts the callback, the page polls the
  code out of it, the spender refuses a second callback) and the token exchange reaches OpenAI from
  the browser, but the consent page itself needs an account holder at the keyboard.
- Refresh against a genuinely expired token was not observed; its error taxonomy was, from a
  deliberately invalid one.
- A second, newer OpenAI sign-in surface found by research (`dynamic_agent_client`) was never
  observed accepted and is **not implemented**; the Codex CLI client is the only one used.

### Incident

A research subagent ran `codex login`, which **clears** `/root/.codex/auth.json` before
starting. The machine was logged out of Codex and the refresh token was revoked server-side.
Nothing was compromised; the owner re-signed-in. Recorded as a rule in project memory.
