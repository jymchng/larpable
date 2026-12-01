# Component proposal

## MF-001 — Touch target verification
Retain compact IconButton/control appearance. Validate shared 44px effective hitbox utility at actual element hit points and press dispatch. Apply to uncovered compact controls only if current test shows failure; avoid overlapping pseudo-elements or breaking adjacent controls.

## MF-003 — Exhaustive workspace stages
Make stage label/content mapping one typed exhaustive definition or explicitly populate all required map entries. Ensure Files and Terminal labels accurately describe their destination; do not duplicate stage-specific content.

## MF-002 / G-05 — Mobile surfaces and evidence
Use existing shared Button/Input/Sheet/Popover and semantic tokens across surfaces. Audit forms, project actions and overlays at narrow widths. Prefer responsive composition and safe-area variables; avoid component forks for mobile without a real behavioral need.

- **Problem:** Current touch measurement contradiction, missing stage records, and unverified shared overlay/form behavior.
- **Benefit:** Reliable interactions, compile-time coverage and coherent touch/focus behavior.
- **Affected components:** `IconButton`, shared `Button`, prompt composer, project card/actions, settings fields, modal/sheet/popover, workspace stage controls.
- **Desktop impact:** Preserve sizes and keyboard behavior.
- **Mobile impact:** Effective target area >=44px, stable form controls and dialogs within available viewport.
- **Accessibility:** Labels, focus visible, modal containment/restoration, keyboard activation, disabled states and reduced-motion behavior.
- **Complexity:** Low-medium for type and shared target fixes; medium for surface-specific fixes.
- **Dependencies:** Verify behavior before changing styles (MF-001/MF-002).
- **Acceptance:** No type errors; all interactive target edges dispatch correctly; keyboard tests cover shared components; dialogs remain operable at 320×568 with content scroll where required.