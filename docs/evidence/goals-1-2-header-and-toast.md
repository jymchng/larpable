# Goal 1 & 2 evidence — raw command output

Captured 2026-12-04T00:07:59Z at commit 1455811.

## Goal 2: the exact strings the user asked to remove are gone from the source

```
$ git show c70f81a -- src/ui/notifications.ts | grep "^-" | grep -i "Starting the Linux"
-        message: stage === null ? "Starting the Linux machine…" : `Starting the Linux machine: ${stage}`,

$ grep -rn "Starting the Linux machine" src/ | grep -v "^\\s*\\*"   # only the explanatory comment remains
(no executable occurrence)

$ grep -n "BOOTING_MESSAGE = " src/ui/notifications.ts
55:export const BOOTING_MESSAGE = "Preparing systems…";
```

## Goal 1: the header paints nothing, measured in Chromium

```
$ node scripts/probe-header-bg.mjs
=== painted behind the top centre ===
header surface=null bg=rgba(0, 0, 0, 0) img=null
div surface=null bg=rgba(0, 0, 0, 0) img=null
div surface=landing bg=rgba(0, 0, 0, 0) img=null
div surface=null bg=rgba(0, 0, 0, 0) img=null
body surface=null bg=oklch(0.148 0.014 262) img=null
html surface=null bg=rgba(0, 0, 0, 0) img=null

=== verdict ===
shell-chrome headers found: 1
opaque shell-chrome headers: 0
opaque VISIBLE headers (any kind): 0 []
PASS: every shell-chrome header paints nothing (transparent)
page errors: none
```

## Both, as the test suite sees them

```
$ vitest run tests/notifications.test.ts tests/chrome-polish.test.tsx --reporter=verbose
 ✓ tests/notifications.test.ts > the machine > is blue while it boots, green when it is up, red when it is not
 ✓ tests/notifications.test.ts > the machine > still has something true to say when the failure carries no reason
 ✓ tests/notifications.test.ts > the machine > says nothing about a machine nobody has asked to start, or one the user stopped
 ✓ tests/notifications.test.ts > the build > is blue in progress, green on success and red on failure, in the manager's own words
 ✓ tests/notifications.test.ts > the build > says nothing before the first build
 ✓ tests/notifications.test.ts > the preview > is blue while a publish is prepared and red when it fails
 ✓ tests/notifications.test.ts > the preview > does not cheer when a preview simply loads: the frame appearing is the announcement
 ✓ tests/notifications.test.ts > the app server > is blue when starting, green when it answers, red when it refuses
 ✓ tests/notifications.test.ts > the app server > says nothing for an idle server, which is the normal state
 ✓ tests/notifications.test.ts > the Netlify check > is green when valid and amber (not red) when it is not, because the agent can fix it
 ✓ tests/notifications.test.ts > the Netlify check > says nothing before a check has run
 ✓ tests/notifications.test.ts > the whole list > announces every source at once, in a fixed order, one toast each
 ✓ tests/notifications.test.ts > the whole list > is empty on a quiet app, so the toast stack is not furniture
 ✓ tests/chrome-polish.test.tsx > the landing header rule > matches the real header the shell renders for landing
 ✓ tests/chrome-polish.test.tsx > the landing header rule > does not match any other surface
 ✓ tests/chrome-polish.test.tsx > the landing header rule > keeps the removal scoped to landing, and the workspace's own answer intact
 ✓ tests/chrome-polish.test.tsx > the header's background > is transparent on every surface, so the page shows through it
 ✓ tests/chrome-polish.test.tsx > the live status line > animates only opacity and background-position, never the box
 ✓ tests/chrome-polish.test.tsx > the live status line > sweeps the words and pulses the dots
 ✓ tests/chrome-polish.test.tsx > the live status line > gives a reduced-motion user static, fully-inked text
 Test Files  2 passed (2)
      Tests  20 passed (20)
```
