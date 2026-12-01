# Independent accessibility, touch and keyboard review

Generated 2026-12-01 in the current worktree (source revision reported by the live a11y run: `f56e619`; app v0.5.0). This review supplements the existing mobile acceptance evidence; it does not claim physical-device or screen-reader validation.

## Checks run

- `bun run evidence:a11y` — **PASS, 12/12 assertions**, Chromium 159 headless, 1280x800. Re-ran against current tree; keyboard command palette opens via Ctrl+K, `inert` background hit-testing is contained, 7 Tab/Shift+Tab traversals remain in the palette, Escape closes and restores background, and reduced-motion behavior/live-region inventory were observed. Report generated at `docs/evidence/a11y-behavior-report.md` by the script (not copied into this evidence directory).
- `bun run evidence:touch-dispatch` — **BLOCKED/FAIL before report completion**. Chromium run exited 1: Playwright `evaluate: Execution context was destroyed, most likely because of a navigation` at `scripts/touch-dispatch-evidence.ts:293` during `probePage`. No touch dispatch verdict can be inferred from this run. Likely a probe activated navigation despite the script's click suppression; investigate separately.
- `bun run typecheck && bun run test` — **BLOCKED** at typecheck: `/usr/bin/bash: tsc: command not found` (exit 127), so the test command after `&&` did not execute. Dependencies/toolchain are unavailable in this worktree environment.

## False-positive focus indicator finding

The checked-in historical report describes a PASS although its measured computed styles are `box-shadow: rgba(0, 0, 0, 0) ...` and `outline: none`. The fresh run reproduces this exact output for `sidebar-nav-landing`. The assertion is unsound: `runFocusVisibility` treats any non-`none` box-shadow as visible, including fully transparent shadows, and considers any outline style other than `none` visible without checking outline width/color. In addition, it presses Tab twice after blurring the active element, so it tests the second focus stop, not the first as its comment claims. This is a **false-positive**, not evidence that a visible focus ring exists on the tested control. The separate focus-not-obscured assertion only checks bounding-box containment and does pass.

## Existing evidence reviewed / limits

The existing mobile report covers 390x844 and 844x390 layout and pane switching, not the requested full viewport matrix. It records multiple visible controls with 36px-high boxes (and status at 38px), despite a 44px touch-floor PASS; this needs context from the script's intentional hit-area exceptions and does not prove dispatched target area. Existing interaction notes correctly state that screen-reader announcements, keyboard-only full-route workflows, virtual keyboard, dialogs/drawers, and accessible names were not comprehensively validated. The current a11y script specifically validates command palette keyboard behavior, not general route/workflow traversal. No AT or physical mobile-device test was run.

## Outcome

Keyboard modal behavior and reduced-motion/live-region observations pass in Chromium. Focus visibility remains **unverified** because of the false-positive assertion. Touch dispatch, typecheck, and unit tests remain unverified due to the failure/toolchain block above. No application source changes made.