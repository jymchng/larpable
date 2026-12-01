# Mobile acceptance and responsive evidence review

## Scope and evidence quality

Reviewed `docs/mobile-report.md`, `docs/mobile.md`, and the evidence inventory under `docs/evidence/`. This is a review of supplied repository evidence; I did not run the app or regenerate screenshots. The report explicitly labels itself historical: generated before provenance stamping, v0.4.0-era working tree, and not to be treated as current until rerun on current tree (`docs/mobile-report.md:3-9`). Consequently the PASS results are useful documented observations, not proof of present HEAD behavior.

The report describes a Chromium 143.0.7499.4 loopback run, loading fresh viewports and a live guest scenario with tool rows, Preview switching, and resize to landscape (`docs/mobile-report.md:20-29`). Its measurements use actual scroll dimensions and bounding rectangles (`docs/mobile-report.md:13-18`). It captures portrait/landscape screenshots at 390x844 and 844x390 (`docs/mobile-report.md:193`).

## Viewport-specific known observations

| Viewport / scenario | Documented result | Known gaps / interpretation |
|---|---|---|
| 390x844 portrait, fresh | No horizontal/right-edge/vertical overflow; 4-item bottom navigation visible; one agent pane, 390x698; stage opens Agent (`docs/mobile-report.md:30-52`). | 14 visible buttons. Despite the test label saying all controls reach 44px, smallest is 36px; nav labels and multiple icon actions are 36px high (`:34-51`). This contradicts the documented 44px target unless explicitly exempted. |
| 390x844 portrait, live Agent | Guest reaches Ready in 2010ms; prompt yields 3 tool rows; no overflow; one agent pane 390x698 (`:78-103`). | 15 visible controls, smallest 36px; no touch-floor pass criteria are actually met for those controls (`:85-99`). |
| 390x844 portrait, live Preview | Preview selected/pressed; Preview pane alone visible, 390x698; no overflow (`:104-111`). | 22 visible controls, smallest 36px, including Back/Forward/Reload/device presets/Install & build/Fullscreen (`:109-130`). Mobile suitability of these toolbar controls is therefore a known sizing concern. |
| 844x390 landscape, fresh | No horizontal/right-edge/vertical overflow; bottom nav visible; one Agent pane 844x244 (`:54-76`). | 14 controls, smallest 36px (`:58-75`). Short viewport limits pane height. |
| 844x390 landscape, live Preview after resize | Preview remains selected and shown; no overflow; Preview pane 844x244 (`:135-165`). | 22 controls, smallest 36px (`:139-160`). A viewport-level no-vertical-overflow result does not itself establish that all inner content is readily reachable. |
| 844x390 landscape, live Agent after switching back | Agent restored; tool rows readable (528 transcript chars); no overflow, one Agent pane 844x244 (`:166-189`). | 15 controls, smallest 36px (`:171-185`). |
| 320x568, 375x812, 430x932 | No acceptance-report measurements found for these exact viewports. Screenshot filenames exist under `artifacts/workspace-overhaul/` for all three sizes and multiple workspace states (agent, drawer, files, tools, preview, terminal, etc.). | These are separate workspace-overhaul artifacts, not provenance-stamped acceptance output; this review cannot assert their viewport dimensions/layout correctness beyond filenames. No equivalent 320/375/430 transcript establishes overflow, target sizing, keyboard, or workflow results. |
| Tablet 768x1024 / 1024x768 | No measured viewport results in the reviewed mobile report. The mobile docs define below-1024 one-surface behavior and place the breakpoint at 1024px (`docs/mobile.md:7-19`). | 768 is in mobile-stage range by documented breakpoint; 1024 is at/above it. Neither requested tablet size has specific evidence, including portrait/landscape behavior. |
| Desktop 1280x800 / 1440x900 / 1920x1080 | No desktop acceptance results in the reviewed mobile report. | Not evidenced by this report. |

## Responsive architecture described (not independently verified here)

The mobile design uses one primary pane at widths below 1024px and a bottom stage bar; the five stage names are Agent, Preview, Files, Terminal, Tools (`docs/mobile.md:7-19`). Hidden panes remain mounted; CSS stage allow-lists hide them, and docs claim pre-hydration behavior and graceful fallback (`:21-47`). The navigation model describes top bar, bottom navigation, workspace drawer, modal sheets, and Tools launcher (`:49-64`). Landscape preview is intended to scroll internally in short-height viewports (`:66-85`).

The docs specify 44px touch targets below `lg` for icon/block controls (`docs/mobile.md:107-123`), whereas the historical acceptance transcript reports 36px visible controls at both tested orientations. The report's check says “every control reaches the 44 px touch floor” but passes with a 36px minimum (`docs/mobile-report.md:34-51` and repeated in live/landscape sections). Treat this as a material acceptance/report inconsistency; investigate whether CSS hit-area expansion makes the measured visual rectangle differ from clickable area, or whether the test is falsely passing. Docs separately identify 24px inline exceptions (`docs/mobile.md:118-123`), but listed 36px controls are not documented as those exceptions.

## Evidence references and known unverified gaps

- Historical screenshots: `docs/evidence/mobile-portrait.png` (390x844 live Preview) and `docs/evidence/mobile-landscape.png` (844x390 live Preview), per `docs/mobile-report.md:193`.
- Other mobile-related screenshots include `docs/evidence/icon-buttons-mobile.png`, `preview-browser-mobile.png`, and 360/390/430 density shots; their presence alone does not establish a current run or acceptance outcome.
- The report itself documents no Safari/WebKit execution, no real iOS soft keyboard (only unit tests/resized window), and no human thumb reachability testing (`docs/mobile.md:185-203`).
- Current-tree status is unverified due to historical provenance (`docs/mobile-report.md:3-9`). No report evidence covers requested canonical widths 320, 375, 430; tablet 768/1024; or desktop 1280/1440/1920.
- Keyboard, orientation transitions beyond the documented 390x844 to 844x390 resize, all navigation/drawer/dialog/forms/settings workflows, error states, and accessibility behavior are not established by this report. Separate stamped evidence is cited by report provenance note (`docs/mobile-report.md:7-9`), but was not assessed as a substitute for viewport-specific current-tree acceptance.

## Synthesis

Available evidence supports a historical Chromium smoke pass at 390x844 portrait and 844x390 landscape for overflow, pane switching, and a guest/tool-row scenario. It does not establish current-tree acceptance or requested 320/375/430, tablet, desktop, Safari, or real-keyboard behavior. Most importantly, the report claims a 44px touch-floor pass while recording 36px-high visible controls; resolve that inconsistency and rerun with stamped provenance before treating mobile acceptance as satisfied.