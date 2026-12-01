# Measurable acceptance criteria

Every approved enhancement is evidence-gated. “Not observed” and “not accessible” are explicit outcomes, not passes. WCAG AA requirements and stricter product usability goals are reported separately.

## A. Effective touch targets (MF-001) — P1

- Test identified compact controls in current UI at 390×844 portrait and 844×390 landscape, plus 320px width and workspace-stage breakpoint scenarios.
- Probe effective dispatch at center and boundary points; each test point dispatches the intended action exactly once; no neighboring target intercepts. Record painted dimensions and effective region separately.
- Product goal: each common control has >=44×44 CSS px effective target. If impossible, document the specific WCAG 2.2 SC 2.5.8 exception/spacing satisfaction (AA floor is 24×24 or qualifying exception, not 44px) and rationale.
- All controls are keyboard-operable, named, visibly focused, and do not interfere with scrolling. No target overlaps or clips.

## B. Responsive evidence and conditional fixes (MF-002, G-04) — P1

- Exercise Home, Projects, Workspace Agent/Preview/Files/Terminal/Tools plus Tools menu/inspector/build, Settings, System Status, representative dialogs/sheets/popovers/command palette, and orphan preview/error state.
- Viewport set: 320×568, 375×812, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, 1920×1080; add short landscape 844×390 and just-below/at/above the actual 1024 workspace boundary.
- For every scenario record revision, browser, viewport, orientation, route/query state, outcome and evidence location. Browser/tool-unavailable surfaces carry an explicit reason and remain unverified.
- At widths >=320 CSS px, no unintended page-level horizontal overflow, clipped action/label, or lost content; intentional terminal/code/preview scrolling is allowed and documented. All primary actions and destinations are reachable.
- Forms and chat remain operable with virtual keyboard where test tooling/device supports it; focused controls/actions are not entirely obscured by sticky/fixed chrome. Safe-area insets honored on notched-device emulation/device.
- Test 200% zoom, keyboard-only navigation, focus visibility/order, names/roles/states, modal entry/exit/restoration, contrast in light/dark themes, and reduced motion. Changes meet listed WCAG 2.2 AA criteria in `06-mobile-architecture/interaction-and-accessibility-spec.md`.
- Fix only reproduced defects; every fix links to a before observation and a regression assertion.

## C. Exhaustive Workspace stage metadata (MF-003) — P1 confirmed defect

- `bun run typecheck` exits zero with no missing `PaneStage` entries.
- A test enumerates every supported `PaneStage` (including `files` and `terminal`) and confirms corresponding content and label exist, are accessible, and stage activation updates the active state.
- Switching stages preserves mounted pane state and all stage destinations remain reachable at phone and desktop sizes.

## D. Provenance-stamped visual captures (G-05) — P2

- Capture the surfaces and representative overlays at phone, tablet, breakpoint, and desktop representative dimensions from criterion B.
- Each capture names commit/revision, browser, viewport width/height, orientation, surface/overlay state and capture time; provide reproducible scenario/setup.
- Visual comparison evaluates equal mobile usability and visual refinement priorities, shared design tokens, and desktop quality. Screenshots are not accepted as proof of interaction or accessibility.

## E. Ongoing preservation / release gate

- All user-visible functions in the source-derived workflow inventory remain available; no destination disappears solely due to viewport.
- Desktop sidebar, split panes, inspector, bottom panel, split presets and resizable behavior remain usable at wide sizes; no desktop regression at 1280/1440/1920.
- `bun run test` and `bun run build` pass; baseline known guest integration skips are listed. `bun run typecheck` passes after MF-003. If existing unrelated issues arise, report exact baseline comparison and block only per agreed release policy, without claiming a pass.
- Test logs, evidence links, known unavailable states and unresolved issues are included in final report.