# Viewport verification — responsive testing

Generated 2026-12-01 from current responsive testing attempt and independent worker evidence.

## Fresh browser checks

`bun run acceptance:mobile` completed with 46 reported checks passed, 0 failed, 0 errors in Chromium 159.0.8154.6. Fresh measured checks cover only 390x844 portrait and 844x390 landscape (fresh load and live demo-provider stage switching). Both report no horizontal/vertical overflow and no right-edge clipping. Guest boot, tool rows, pane switching and resize were exercised. Screenshots are `mobile-portrait.png` and `mobile-landscape.png` under this directory.

A separate wider visual QA run aborted on screenshot timeout; no new assertions for the remaining requested viewports can be claimed. Existing stored screenshot artifacts were inspected for the requested matrix, but 1280x800 was absent and 1366x768 was substituted in that inspection. This is not equivalent to fresh coverage. No comprehensive route-by-route test was performed.

## Requested viewport matrix status

| Viewport/orientation | Fresh verified this attempt? | Evidence / limitation |
|---|---|---|
| 320x568 | No | Stored artifacts only; not freshly asserted |
| 375x812 | No | No fresh assertion |
| 390x844 portrait | Yes | Acceptance harness overflow/clipping checks pass |
| 430x932 | No | No fresh assertion |
| 768x1024 | No | No fresh assertion |
| 1024x768 | No | No fresh assertion |
| 1280x800 | No | Not present in inspected screenshot matrix |
| 1440x900 | No | Stored artifacts only; not freshly asserted |
| 1920x1080 | No | Stored artifacts only; not freshly asserted |
| 844x390 landscape | Yes | Acceptance harness overflow/clipping checks pass |

## Touch and overall result

The acceptance harness labels its 44px touch-floor checks PASS, but its own dimensions include 36px-high visible controls. Treat the all-controls 44px criterion as unverified. See `gates-report.md` and `mobile-acceptance-report.md` for detailed measured values.

**Conclusion:** targeted mobile portrait/landscape browser acceptance passed its own assertions. The full requested viewport matrix and route coverage remain NOT VERIFIED; wider screenshot QA timed out. Do not represent this phase as comprehensive responsive sign-off.
