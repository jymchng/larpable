# Responsive testing — attempt 2 foreground evidence

Date: 2026-12-01 (environment timestamp; see command outputs in phase context). Scope: verify existing browser evidence and attempt requested broader responsive checks without changing application code.

## Existing measured browser run

Reviewed `mobile-acceptance-report.md` and `README.md`: actual Chromium 159.0.8154.6 run against app at `http://127.0.0.1:5173`, source revision 1d2f041, 46 checks passed / 0 failed / 0 errors. Tested 390x844 portrait and 844x390 landscape, with fresh-load layout and live demo-provider tool activity, stage switching, resize, pane visibility, overflow and right-edge clipping. Existing screenshots: `mobile-portrait.png`, `mobile-landscape.png`.

Interpretation caveat: despite the harness reporting its 44px touch-floor checks as PASS, its own measured visible controls include 36px-high controls and 38px status (listed in the raw report). Therefore these results do not establish that every control meets 44px. The harness covers only two viewport dimensions and does not cover the user-requested matrix, keyboard/virtual keyboard, focus/accessibility tree, dialog/drawer flows, iOS/WebKit, or physical devices. Preview UI was tested but no built site was published in that run.

## Additional foreground attempts

- Playwright status reported ready with two open pages, but attempting to snapshot a stale page returned `stale_page`; opening the app URL failed with `Browser operation failed`. No new page-level checks or screenshots were obtained in this foreground attempt.
- `run_tests(framework=pytest,path=tests)` returned exit code 5, `no tests ran`; this is not evidence that the project test suite passed or failed. The repository's native JS test/build gates are separately being checked.

## Scope and limitations

No application source was changed in this attempt. Additional independent gate, viewport, and accessibility checks are recorded in companion reports once available. Do not infer successful coverage for dimensions or interactions not measured above.