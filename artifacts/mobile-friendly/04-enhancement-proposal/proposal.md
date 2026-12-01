# Mobile-friendly enhancement proposal

## Goal and scope
Improve mobile usability and visual clarity across Larpable while preserving its established responsive model and design language. User confirmed both usability/responsiveness and visual redesign matter equally. This is evidence-led: close verification gaps before broad layout changes.

## Recommendations

### P1 — Verify/fix effective touch targets (MF-001)
- **Problem:** Historical mobile report lists 36px visible controls while declaring a 44px floor; effective dispatch area is unknown.
- **Solution/behavior:** Run current touch-dispatch acceptance. Keep compact visuals where 44×44 effective hit region dispatches reliably. Where it does not, apply shared `tap-target` behavior or adjust spacing/wrappers, respecting adjacent controls and scroll.
- **Benefit:** Reliable thumb interaction without unnecessarily oversized UI.
- **Affected:** `src/ui/components/icon-button.tsx`, `src/ui/touch.ts`, workspace stage navigation, preview toolbar, send/dismiss controls; Workspace route/surface.
- **Desktop impact:** None; preserve current desktop control geometry.
- **Mobile impact:** Increase effective hit regions, not necessarily painted buttons.
- **Accessibility:** Verify pointer/touch dispatch at each 44px boundary, focus indicators, spacing against overlapping targets; retain accessible names and keyboard operability.
- **Complexity:** Medium. **Dependencies:** Current mobile acceptance script and evidence provenance.
- **Acceptance:** Current stamped run at 390×844 and 844×390 confirms every interactive target has >=44×44 effective dispatch area; boundary probes trigger exactly the intended control; no overlapping target steals a press; no overflow regression.

### P1 — Complete viewport and surface verification before styling changes (MF-002)
- **Problem:** Current empirical coverage is limited to Home at unknown size; requested sizes/surfaces remain unverified.
- **Solution/behavior:** Exercise Home, Projects, Workspace stages, Settings, System Status, dialogs/drawers/palette at 320×568, 375×812, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, 1920×1080; include orientation and keyboard-open states where browser permits. Fix only reproducible issues.
- **Benefit:** Avoid regressions and direct visual work at actual breakpoints.
- **Affected:** App shell, Landing, Projects, Dashboard, SettingsPage, SystemStatusPage, overlays; all surfaces.
- **Desktop impact:** Protect wide layouts and intermediate 1024 breakpoint.
- **Mobile impact:** Verify narrow portrait/landscape, address safe areas and keyboard overlay if confirmed.
- **Accessibility:** Include keyboard traversal, focus visibility, semantic names, zoom/reflow, non-color status.
- **Complexity:** Medium-high. **Dependencies:** Browser viewport emulation and longer-running dev/acceptance harness.
- **Acceptance:** A stamped report includes every target viewport and route, captures overflow/clipping metrics, and records inaccessible kernel-dependent cases; no horizontal page overflow except intentionally scrollable content; key actions remain visible/reachable.

### P1 — Restore clean stage typecheck (MF-003)
- **Problem:** TypeScript stage view/name records lack `files` and `terminal`.
- **Solution/behavior:** Add the correct views/labels for every `PaneStage` or refactor mapping to an exhaustive typed stage definition; confirm phone stages and desktop behavior remain as intended.
- **Benefit:** Compiler catches missing destinations before release.
- **Affected:** `src/ui/stage-switcher.tsx`, `src/ui/stage.ts`, workspace navigation and `tests/mobile-stage.test.ts`.
- **Desktop impact:** No visual change; avoid changing desktop pane layout.
- **Mobile impact:** Ensures Files and Terminal stages remain exhaustively represented.
- **Accessibility:** Every stage has a visible label, accessible name, pressed/current state, and keyboard support.
- **Complexity:** Low-medium. **Dependencies:** None.
- **Acceptance:** `bun run typecheck` passes; stage unit tests cover all `PaneStage` values, including Files and Terminal, with accessible labels and active state.

### P2 — Improve visual evidence and consistency (MF-002, MF-005/G-05)
- **Problem:** Interrogation screenshot size is unknown and historical captures lack current provenance.
- **Solution/behavior:** Generate version/revision/time/browser/viewport/orientation-stamped screenshots for canonical surfaces and representative overlays. Compare with existing token system; do not introduce a parallel mobile design language.
- **Benefit:** Repeatable visual QA and targeted visual refinement.
- **Affected:** Screenshot/acceptance scripts, `artifacts/mobile-friendly`, shell surfaces.
- **Desktop impact:** Regression comparison at 1440×900 and 1920×1080.
- **Mobile impact:** Portrait/landscape capture plus tablet transition at 768 and 1024 widths.
- **Accessibility:** Pair screenshots with keyboard and touch evidence; visuals alone do not prove accessibility.
- **Complexity:** Medium. **Dependencies:** Current browser automation harness.
- **Acceptance:** Each saved capture has explicit viewport and revision metadata; same scenario can be regenerated; no unsubstantiated PASS claims.

## Non-goals
Do not replace one-pane mobile workspace stages with a multi-column layout; do not visually enlarge every control where effective tap area is already correct; do not redesign typography/colors/components without a reproduced user problem. Preserve desktop split, mounted pane state, current semantic tokens, safe areas, reduced-motion support and documented platform guidance.