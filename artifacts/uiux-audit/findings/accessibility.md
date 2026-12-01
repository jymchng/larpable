# WCAG 2.2 AA source-based accessibility audit

**Scope/method:** Source, tests, and docs inspected; no live browser, assistive technology, or rendered contrast checks performed. This is not a conformance claim. “Verified” below means evidenced in source/tests, not independently validated in a browser.

## Findings

### Semantics and accessible names — positive evidence, runtime unverified
- `src/ui/components/icon-button.tsx:10-24,53-71` documents and enforces a required `label` rendered as the icon control's accessible name; uses native button semantics and provides tooltip guidance. `tests/icon-buttons.test.tsx:1-20,318-338` sweeps rendered buttons for non-empty names, tooltips, sizing, and focus-ring classes. This test computes names from `aria-label` or descendant text rather than a full accessible-name algorithm; it is static markup evidence, not screen-reader verification.
- `src/ui/app-sidebar.tsx:170-179` uses native buttons, `aria-current`, and an explicit label for collapsed navigation; `src/ui/app-shell.tsx:115-127` labels the surface group and exposes selected state via `aria-pressed`.
- Landmark hierarchy, heading order, form-label association, and all dynamic states across the full app were not exhaustively audited. Treat broad semantic coverage as unverified.

### Keyboard and focus — partial positive evidence
- Visible focus styling is applied to controls (e.g. `src/ui/app-sidebar.tsx:179`; `src/ui/app-shell.tsx:131`). The icon-button sweep checks presence of `focus-visible:ring` classes (`tests/icon-buttons.test.tsx:318-338`), not visibility/contrast at runtime.
- Split-pane keyboard model has arrow keys, Home/End, coarse Shift step and RTL handling (`src/ui/split.ts:40-50`; tests `tests/split.test.ts:58-80`). Popover focus entry/return and Escape behavior are asserted in `tests/popover.test.ts:86-96`; command palette keyboard navigation/Escape is covered in `tests/command-palette.test.tsx:94-127`.
- Actual tab sequence, focus visibility under both themes, focus not obscured, dialogs/portals under real browser interaction, and keyboard-only completion of every workflow remain unverified. No live browser was used.

### Touch targets — positive source/test intent, limits
- `src/ui/components/icon-button.tsx:19-22` targets 32px desktop and 44px below the laptop breakpoint; `src/ui/touch.ts` centralizes target constants. `tests/icon-buttons.test.tsx:92-96` statically checks common size utility classes and documents the inline exception; `tests/mobile-stage.test.ts:1-10` describes Chromium mobile acceptance dimensions, and lines 174 onward cover target rules.
- This is not evidence that every rendered target meets WCAG 2.2 SC 2.5.8 in every context or that spacing/overlap exceptions are valid. Browser-measured rectangles for all controls were not inspected here.

### Live regions and status — implemented in selected areas, announcements unverified
- Polite announcements appear in `src/ui/chat-panel.tsx:114,391,398,424`, `src/ui/dashboard.tsx:737`, `src/ui/components/toast.tsx:68`, and `src/ui/terminal-panel.tsx:524,840`; errors use `role="alert"` in `src/ui/environment-panel.tsx:112,219` and project surfaces. The toast component documents its live-region rationale (`src/ui/components/toast.tsx:23`).
- Some state changes intentionally avoid live announcements (e.g. `src/ui/preview-frame.tsx:445`). Whether updates are announced once, in useful order, and without excessive repetition requires assistive-technology testing. Full dynamic-message coverage is unverified.

### Contrast and color — not verified; material gap
- Theme tokens are defined in `src/ui/globals.css:21-63` (light), `66-106` (dark), including foreground/muted, primary, destructive, border, and focus ring colors. The design comments describe intent but no source/test evidence establishes WCAG contrast ratios (4.5:1 normal text, 3:1 large text/UI components as applicable). Opacity-composed classes and state colors complicate token-only analysis.
- No automated contrast test or measured rendered color pair was found in the inspected evidence. Verify text, icons, focus indicators, borders, hover/disabled states, both themes, and overlays against actual composited backgrounds before claiming AA.

### Reduced motion — source support, completeness unverified
- Global `prefers-reduced-motion: reduce` rule minimizes animation/transition duration and disables smooth scrolling (`src/ui/globals.css:466-480`). Discovery has additional reduced-motion rules (`src/ui/discovery/discovery.css:73,91`); `src/ui/App.tsx:261` and `src/ui/landing.tsx:102` query the preference for behavior.
- CSS coverage does not prove all JS-driven motion/third-party content respects the preference. No runtime reduced-motion browser test was performed.

## Overall assessment
Source shows deliberate accessibility patterns for icon naming, selected navigation, keyboard-operable controls, mobile hit targets, status announcements, and reduced motion. The strongest verified evidence is static source plus unit assertions; it does not establish WCAG 2.2 AA conformance. Contrast is an explicit unverified risk, and real keyboard/focus, touch geometry, live-region behavior, and reduced-motion behavior require rendered-browser and assistive-technology validation.


## Cross-review: modal focus containment concern (2026-11)

**Conclusion: confirmed source-level focus-containment gap for the modal `Sheet`, high confidence in implementation finding; runtime impact is not directly browser-verified here.** `src/ui/components/sheet.tsx:127-131` declares `role="dialog"` and `aria-modal="true"`, and `:81-87` focuses the surface when opened and restores focus on cleanup. But its keydown handler at `:92-96` only responds to Escape; it does not intercept Tab/Shift+Tab or cycle focus. The rendered sheet has a close button and children (`:153-169`), yet there is no focus-trap primitive, sentinel, or containment logic. The backdrop at `:125` visually overlays the app but does not itself make background controls inert or remove them from sequential focus. Thus the component's own source does not implement modal focus containment; a user can plausibly tab from its last focusable control to underlying page controls, contrary to the modal interaction model and WCAG 2.1.2/2.4.3 expectations where applicable.

**Test evidence/limits:** `tests/workspace-sheet.test.tsx:3-11` describes real React/jsdom interaction coverage; its focus assertion at `:105-120` verifies initial focus and return, and other tests cover Escape/backdrop, but no assertion simulates Tab/Shift+Tab containment. `aria-modal="true"` is asserted at `:85-91`. This confirms the test gap, not a browser reproduction. `src/ui/components/popover.tsx:127-130` is explicitly `aria-modal="false"` and says nothing is trapped; absence of a trap there is intentional and is not the modal concern. Browser/AT behavior, including whether surrounding content remains reachable in a specific browser/screen-reader pairing, remains unknown without runtime testing; however no browser behavior can be inferred as reliably supplying the missing keyboard trap from this source. Existing focus-entry/return evidence is not evidence of containment.
