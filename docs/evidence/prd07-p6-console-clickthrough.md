# PRD 07 P6: the console click-through, and what four defects were hiding it

Date: 2026-12-05. Commits: `5ffbec2`, `35fc896`, `b6ab4ba`, `de0b83a`, merge `bc1561c`.

`PROGRESS.md` recorded P6 as "unit-verified only" because a live run produced no preview frame.
That note was wrong twice over: the build never stalled, and the click-through was not merely
unverified — it was broken in four independent ways, each hiding the next. This file keeps the
measurements, because a claim in a transcript is not evidence.

## 1. "The build stalls" was false, and the instrument was at fault

First run of `scripts/probe-build-stall.mjs` sampled `.xterm-screen` — the *user's* shell — while
`BuildManager` runs through `kernel.spawn(..., { pty: false })`, i.e. pipes. Terminal silence was
never a signal. It also exited the moment status reached `ok`, but the preview is published *after*
the build reports ok (`src/preview/controller.ts` `startTimeoutMs` = 300 s), so it reported
`ok-no-frame` for every success.

Corrected probe (`scripts/probe-build-progress.mjs`), real guest, this machine:

```
[19s]   machine ready
[21s]   BUILD_CLICK=clicked
[36s]   state=running status="installing dependencies"
[550s]  state=running status="building"
[626s]  state=ok    status="success"
[626s]  build ok — waiting up to 300 s for the preview to publish
[641s]  state=ok iframes=1
SETTLED=frame   SAMPLES=41   PAGE_ERRORS=0
FINAL build-mx8h936l-1  10.4 min  "bun run build"
```

Build compiles in ~76 s; `bun install` takes ~8.5 min. **The build was never stalled.** A second
run showed the same shape (`build-mx8l2fjg-1`, `build-mx8mebec-1`).

## 2. Published builds captured nothing: the shim URL was rebased twice

`previewBody` injected the capture-shim tag **before** `rebaseDocument`, so rebasing rewrote the
tag's own `src`:

```
/__preview__/capture-shim.js
 -> /__preview__/b-17/__preview__/capture-shim.js     (doubled prefix)
```

`public/preview-sw.js` `shimForRequest` compares the pathname **exactly** against
`/__preview__/capture-shim.js`, so nothing served the doubled path and the shim 404'd. The
dev-server path (`src/gateway/port-route.ts`) injects and never rebases, which is why the feature
looked fine when checked by hand against a dev server.

`tests/preview-body-shim.test.ts` **locked the bug in**: it asserted the tag
`toContain(CAPTURE_SHIM_PATH)` AND `toContain("/__preview__/b-17/")`, and the doubled-prefix URL
satisfies both. Its comment ("the tag is injected *after* rebasing") described the opposite of the
code. Now asserts `src` exactly equals the served pathname, plus a named assertion that the doubled
prefix is absent; restoring the old order fails it.

Live proof the fix works, from `scripts/probe-console-chain.mjs`:

```
SW_REGISTERED=http://127.0.0.1:5173/__preview__/|active=true
SHIM_REQUESTS=["200 http://127.0.0.1:5173/__preview__/capture-shim.js"]
```

## 3. The bridge went deaf under StrictMode

With the shim loading, the panel was *still* empty. Measured, `scripts/probe-console-frames.mjs`:

```
FRAME_STATE=[{"src":".../__preview__/build-mx8lftt0-1/","installed":true}]
CAPTURE_MESSAGES=2
MESSAGES=[{"kind":"ready","origin":"http://127.0.0.1:5173","sourceIsNull":false,"matchedFrame":0,"frameCount":1},
          {"kind":"console","origin":"http://127.0.0.1:5173","sourceIsNull":false,"matchedFrame":0,"frameCount":1}]
ROWS=0
SUMMARY="The page has logged nothing since it was opened."
```

Right frame (`matchedFrame=0`), right origin, shim installed, message delivered — and no row. Cause:
`createCaptureBridge` attaches its listener **in the factory**, `App` creates it in `useMemo(…, [])`
and disposes it in `useEffect`. StrictMode mounts effects, runs their cleanups, then mounts again
**without recomputing `useMemo`**. So the simulated unmount removed the only listener and nothing
re-attached it: alive but deaf, forever.

No test could see it — `preview-capture-bridge.test.ts` drives the bridge directly, never through
StrictMode, and its "stops listening after dispose" test passed because it never re-attached.

Fix: `attach()` is idempotent and resumable, `dispose()` is safe twice, and `App` calls `attach()`
in the effect. Mutations: `attach()` as a no-op kills 6 tests; dropping the idempotence guard fails
the duplicate-listener test.

Same probe after the fix:

```
ROWS=1    SUMMARY="1 message, 1 error"
```

## 4. Uncaught exceptions were never captured at all

The shim patched `console.*`, `fetch` and `XMLHttpRequest` — and nothing else. An uncaught
exception never passes through `console.error`, so the archetypal "my build is broken" left the
panel saying the page had logged nothing. That is confident and false.

Found by my own mistake: `probe-console-live.mjs` planted a `throw` and its comment claimed the
shim patched `window.onerror`. It did not. The probe was measuring an assumption.

`public/preview-capture-shim.js` now handles `error` (skipping resource-load failures, which carry
no message) and `unhandledrejection`, with a 50 ms dedupe so one failure reported through both
events is not counted twice.

Verified in real Chromium, `scripts/probe-capture-shim.mjs` — 12/12 checks:

```
PASS  all five console levels arrived
PASS  the caught-and-rethrown error arrived via console
PASS  an UNCAUGHT exception was captured
PASS  an UNHANDLED rejection was captured
PASS  an object argument was stringified
PASS  a 500 was reported as a failure
PASS  a 404 was reported as a failure
PASS  a refused connection was reported
PASS  XHR was captured, not only fetch
PASS  the query string reached the shim (redaction is app-side, by design)
PASS  the message carried the app origin
PASS  the page's own console still works (original called first)
```

Each handler is independently pinned: disabling the `error` listener fails only the uncaught check;
disabling the `unhandledrejection` listener fails only the rejection check. Note the pre-existing
check "the thrown error arrived" passed because the page caught its own throw and called
`console.error` — it never exercised uncaught handling. It is renamed to say what it proves.

## 5. Scaffolded projects emitted no source maps

`scaffoldProject()` generated `vite.config` with no `build.sourcemap`, and Vite's default is
`false`. So every project this app creates shipped no `.map`, `src/preview/source-map.ts` had
nothing to resolve, and the click-through could never open a file — on exactly the projects the app
generates. All four templates now set `sourcemap: true`; the vanilla template also gained the
`vite.config.js` it never had. Pinned per framework, so a template added later without it fails.

## 6. What is still not proven end to end

The full click-through — a row that maps to `src/…` and opens it at the line — is **not** proven
live in one uninterrupted run. The pieces are: capture proven (frames probe, `ROWS=1`), resolution
proven (unit + the new `console-panel-click.test.tsx`, which really presses a row; three mutations
kill it), and scaffolds now emit maps. What is missing is one run of a *freshly scaffolded* project
whose build produced maps.

Two later attempts at the combined live run reported `FRAME_PRESENT=false`. Those are recorded as
**inconclusive, not failures**: this box was at 0 GB free / 6 GB available with load average ~10,
with many unrelated agent processes resident, and the same probe had passed earlier with headroom.
An inability to look is not a defect, and this file says so rather than filing it as one.

## Suite state after all of this

```
Test Files  251 passed | 7 skipped (258)
     Tests  4286 passed | 8 skipped (4294)
```

Both previously-red suites are green: `tests/inspector-panel.test.tsx` (it asserted two inspector
tabs; the Console tab made it three — that red was ours, added by this task, even though it also
failed at base) and the older `dashboard-regions` failure.
