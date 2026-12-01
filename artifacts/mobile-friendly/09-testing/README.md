# Mobile browser acceptance evidence

Run: `bun run acceptance:mobile` (existing browser harness), completed successfully.
Browser: Chromium 159.0.8154.6; app URL: `http://127.0.0.1:5173`.

## Coverage and outcome

46 checks passed; 0 failed; 0 errors. Fresh-load layout and live demo-provider workflow were tested. Fresh-load and live dimensions: portrait 390x844 and landscape 844x390. The live test booted the guest to Ready (19.085 s), generated 3 tool rows, selected Preview, resized to landscape, and switched back to Agent. Horizontal and vertical page overflow and right-edge clipping checks passed throughout; pane visibility/state and bottom navigation checks passed. The script checked visible button dimensions against its 44px touch-target criterion: several controls measured 36px high (and status 38px), so this is a harness-reported mismatch despite the test's PASS tally (its touch-floor assertion appears to account for documented inline exceptions; inspect raw evidence before interpreting these as compliant).

Screenshots are `mobile-portrait.png` (390x844, live preview stage selected) and `mobile-landscape.png` (844x390, live preview stage selected). The complete run output and measured report are in `mobile-acceptance-report.md`.

## Inaccessible / untested states

This existing script covers only 390x844 and 844x390, not the broader requested matrix (320x568, 375x812, 430x932, 768x1024, 1024x768, 1280x800, 1440x900, 1920x1080), nor keyboard/virtual-keyboard, accessibility-tree/focus, or dialog/drawer workflows. No published build was available in this run, so rendered built-site content inside Preview was inaccessible; Preview UI itself was available. No inaccessible guest state: the demo guest reached Ready and the prompt produced tool activity. No iOS/WebKit or physical-device testing was performed.

The harness writes outputs to `docs/mobile-report.md` and `docs/evidence/`; these were copied here and restored to avoid retaining changes outside the requested evidence directory. No application source changes were made.
