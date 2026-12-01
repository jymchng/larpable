# Mobile-friendly verification report

Date: 2026-12-01. Scope: current working-tree UI, browser-observable desktop/mobile behaviors; verification only (no application source edits). Evidence images captured by the fresh run are `mobile-portrait.png` (390×844) and `mobile-landscape.png` (844×390).

## Checks performed and results

- Fresh `bun run acceptance:mobile`: **46 passed, 0 failed** using Chromium 159.0.8154.6 at `http://127.0.0.1:5173`. Both orientations checked on fresh load and with live demo-provider content. Guest booted to Ready, produced three tool rows; Preview/Agent stage switching and resize persistence worked. Script reported no horizontal/vertical overflow or right-edge clipping at these two sizes, and bottom navigation/pane visibility checks passed.
- Screenshots: current run's live Preview stage for portrait and landscape, copied into this report directory.
- Touch targets: **not compliant with the harness's stated 44px floor** despite its PASS labels. Its own measured rectangles show many 36px-high controls, including workspace menu, debug, actions, prompt-send, and Preview toolbar controls; status button is 36px high. This is direct contradictory evidence and must not be reported as a successful 44px audit.
- Overlays: acceptance run exercised debug popover closure (pane height restored), and Preview toolbar visibility; no broad dialog/drawer/modal interaction audit occurred. Overlay focus trapping, escape dismissal, outside click, scroll locking, and keyboard/touch parity are not established by this run.
- Accessibility: no fresh accessibility-tree, screen-reader, focus-order, contrast, keyboard-only, reduced-motion, or virtual-keyboard check was run. Existing `09-testing/independent-accessibility-touch-keyboard-review.md` is historical/context, not evidence from this verification pass.
- Desktop: **not freshly verified**. This acceptance run only covered 390×844 and 844×390. There is no desktop screenshot/measurement in this pass.
- Tests: `bun run test` is blocked (exit 127: `vitest: command not found`). Prior recorded evidence reports typecheck similarly blocked (`tsc` unavailable) and build blocked by absent `node_modules/unkernel/package.json`; these gates remain unresolved. No test result is inferred from old reports.

## Coverage limitations

No fresh checks at 320×568, 375×812, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, or 1920×1080; no route-by-route navigation/forms audit; no published user-site content in Preview (the harness reported no build published); no iOS/WebKit, physical device, or screen-reader testing. Browser automation's PASS count does not establish these omitted criteria. The run generated ancillary `docs/mobile-report.md` and `docs/evidence/*`; application source was not changed.

## Verdict

Targeted mobile layout and primary stage interaction at 390×844 / 844×390 are supported by fresh browser evidence. Overall desktop/mobile responsive quality, broad overlays, touch-target compliance, accessibility, and full test/build gates are **not verified**; touch-target measurements specifically contradict 44px compliance. Address missing dependencies and repeat broader matrix and accessibility/overlay checks before sign-off.
