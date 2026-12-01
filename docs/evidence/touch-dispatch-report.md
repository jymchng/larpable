# Touch-target dispatch report

Generated 2026-12-01T01:53:28.650Z · app v0.5.0 · source ca419f5
Browser: Chromium 143.0.7499.4 (headless) · input: synthetic pointerdown through the browser's hit-testing pipeline · theme: dark
Orientations: portrait 390x844, landscape 844x390

What is measured: for every visible button, a pointerdown at the visual centre, at the
inflated 44 px target's centre, and at the target's four edge midpoints; the recorded
`event.target` chain is the verdict. A control FAILS only when its visual centre or
target centre dispatches elsewhere — an edge probe won by a neighbouring control's own
margin is adjacency, and is listed rather than hidden.

Controls probed: 20 · pointerdown probes: 120 · findings: 0 · edge captures by a neighbour: 6 · edges into container chrome: 22

## portrait — 390x844

15 control(s), 90 probes, 0 finding(s), 7 disabled (informational), 3 edge capture(s) by a neighbour, 17 edge(s) falling into container chrome

No unexplained dispatch finding.

| Control | Visual rect | Inflated target | Verdict | Notes |
| --- | --- | --- | --- | --- |
| surface-tab-landing | 95x36 @ (2,6) | 103x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-projects] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-projects | 95x36 @ (99,6) | 103x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-workspace] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-workspace | 95x36 @ (196,6) | 103x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-settings] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-settings | 95x36 @ (293,6) | 103x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point |
| landing-composer-submit | 91x36 @ (29,505) | 99x44 | disabled (informational) | centre → div < div < [landing-composer] < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-saas-landing | 133x32 @ (16,564) | 141x40 | disabled (informational) | centre → [suggestion-saas-landing] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-analytics-dashboard | 144x32 @ (155,564) | 152x40 | disabled (informational) | centre → [suggestion-analytics-dashboard] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-storefront | 160x32 @ (16,602) | 168x40 | disabled (informational) | centre → [suggestion-storefront] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-portfolio | 127x32 @ (182,602) | 135x40 | disabled (informational) | centre → [suggestion-portfolio] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-restaurant | 136x32 @ (16,640) | 144x40 | disabled (informational) | centre → [suggestion-restaurant] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| suggestion-admin-panel | 127x32 @ (158,640) | 135x40 | disabled (informational) | centre → [suggestion-admin-panel] < [suggested-prompts] < div < div < div (Chrome excludes disabled controls from hit-testing by design) |
| readiness-action-status | 134x28 @ (30,758) | 142x36 | pass, edges fall into container chrome | top edge falls into container chrome ([landing-environment-note] < div < section < [landing-surface] < div) — no control occupies the point; bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; left edge falls into container chrome ([landing-environment-note] < div < section < [landing-surface] < div) — no control occupies the point; right edge falls into container chrome (div < [landing-environment-note] < div < section < [landing-surface]) — no control occupies the point |
| hero-shortcut-templates | 144x28 @ (16,800) | 152x36 | pass, edges fall into container chrome | top edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; left edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge falls into container chrome (p < div < section < [landing-surface] < div) — no control occupies the point |
| hero-shortcut-projects | 101x28 @ (166,706) | 109x36 | pass, edges fall into container chrome | top edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; left edge falls into container chrome ([hero-shortcuts] < div < section < [landing-surface] < div) — no control occupies the point; right edge falls into container chrome ([hero-shortcuts] < div < section < [landing-surface] < div) — no control occupies the point |
| toast-dismiss-machine | 36x36 @ (234,95) | 44x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (span < [discovery-hero-readout] < div < section < [landing-surface]) — no control occupies the point |

## landscape — 844x390

5 control(s), 30 probes, 0 finding(s), 0 disabled (informational), 3 edge capture(s) by a neighbour, 5 edge(s) falling into container chrome

No unexplained dispatch finding.

| Control | Visual rect | Inflated target | Verdict | Notes |
| --- | --- | --- | --- | --- |
| surface-tab-landing | 209x36 @ (2,6) | 217x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-projects] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-projects | 209x36 @ (213,6) | 217x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-workspace] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-workspace | 209x36 @ (423,6) | 217x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point; right edge won by a neighbour ([surface-tab-settings] < [surface-switcher] < div < [app-frame] < div) — overlapping margins, still an intended control |
| surface-tab-settings | 209x36 @ (634,6) | 217x44 | pass, edges fall into container chrome | bottom edge falls into container chrome (div < section < [landing-surface] < div < div) — no control occupies the point |
| toast-dismiss-machine | 36x36 @ (587,95) | 44x44 | pass, edges fall into container chrome | bottom edge falls into container chrome ([discovery-hero-readout] < div < section < [landing-surface] < div) — no control occupies the point |

## Method and provenance

- **Visual rectangle** is `getBoundingClientRect()` of the element; the **inflated target**
  grows it by 4 px per side, which is exactly what `tap-target`'s `::after` adds
  (`TOUCH_TARGET_HIT_MARGIN_PX`, `src/ui/touch.ts`).
- **Dispatch** is a synthetic `pointerdown` delivered through the browser's input pipeline,
  with a capture-phase listener recording `event.target`; the press that lands on the
  button's own `::after` margin reaches the button, which is the behaviour the audit asked
  to see demonstrated rather than inferred.
- **Adjacency**: adjacent controls' invisible margins overlap by design (two adjacent
  36 px controls sit 8 px apart, and each margin is 4 px). A thumb that lands in the
  overlap presses *an* intended control either way; edge probes a neighbour wins are
  counted and listed, not silently dropped.
- Every number above describes this working tree at this revision. A report without a
  source revision is historical, not current — the audit's own correction.

## Limitations

- Chromium on Linux, headless: real-device dispatch (iOS Safari, Android Chrome, with
  safe areas and visual-viewport keyboard states) is separate, unrecorded evidence.
- The run probes the landing surface's live controls; the workspace's controls are covered
  by `scripts/mobile-acceptance.ts`'s box audit, and their dispatch relies on the same
  `tap-target` mechanism this run demonstrates.
- Screen readers and switch access are out of this script's scope.
