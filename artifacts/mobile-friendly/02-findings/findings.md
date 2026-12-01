# Preserved findings

These findings distinguish reproduced defects from validation gaps. Historical reports are explicitly marked historical; unverified behavior is not promoted to a confirmed defect.

## MF-001 — Compact mobile controls measure below the 44px touch floor
- **Route/screen:** Workspace mobile stages (Agent/Preview); **component:** compact navigation and toolbar controls.
- **Viewport:** Historical evidence at 390×844 portrait and 844×390 landscape. Requested other sizes not measured.
- **Category:** Touch accessibility / responsive usability.
- **Current behavior:** `docs/mobile-report.md` lists navigation, workspace-menu, debug, send, dismiss, and preview toolbar controls at 36px high, while the same report says every control reaches a 44px floor. The contradiction means the visible boxes are 36px; possible enlarged hit regions were not measured in that report.
- **Expected behavior:** Interactive hit regions should meet the intended minimum 44×44 CSS-pixel target without inflating visual control size; tests should inspect actual dispatchable target area rather than visual rectangle alone.
- **Evidence:** Historical `docs/mobile-report.md`, transcript lines under portrait/landscape (including 36px controls), and report's 44px PASS assertion. Repository CSS describes `.tap-target` expanding hitbox; the report itself does not establish that the 36px controls received that class or that edge presses dispatch.
- **Screenshot:** `docs/evidence/mobile-portrait.png`, `docs/evidence/mobile-landscape.png` (historical; see provenance notice in report).
- **User impact:** Increased accidental misses for thumb users, especially narrow navigation and icon controls.
- **Severity:** Medium (P2), because usability/accessibility target may fail despite historical PASS label.
- **Reproducibility:** Report discrepancy is directly repeatable by reading listed dimensions. Actual missed taps not reproduced in this run.
- **Confidence:** High for the discrepancy; medium for actual user-facing failure pending current touch-dispatch test.

## MF-002 — Current mobile/tablet/desktop viewport coverage is not evidenced
- **Route/screen:** Application-wide; **components:** Landing, Projects, Workspace, Settings, System Status, overlays.
- **Viewport:** Requested 320×568, 375×812, 430×932; 768×1024, 1024×768; 1280×800, 1440×900, 1920×1080; orientations and virtual keyboard.
- **Category:** Responsive validation gap (not a confirmed rendering defect).
- **Current behavior:** Live interrogation opened Home only, at an unknown browser viewport. The dev service was stopped at 30 seconds; routes and target viewport configurations were not exercised. Historical report covers workspace at 390×844 and 844×390 only, and is pre-provenance/v0.4 era.
- **Expected behavior:** Fresh current-revision browser evidence covers all major surfaces at required representative widths/heights, orientation and keyboard state; overflow, legibility, focus, touch targets, and navigation are checked.
- **Evidence:** `artifacts/mobile-friendly/01-interrogation/viewport-observations.md`; `docs/mobile-report.md` provenance/viewport scope; Playwright session snapshot and screenshot.
- **Screenshot:** Landing `.agenthicc/browser-artifacts/d8cc0b3ba18d41b692f4512c0ad5e076/addc07c5b9de4f58b3de4ff74b1ee541.png` (dimensions unknown); historical mobile screenshots listed above.
- **User impact:** Regressions may escape on small phones, tablet intermediate width, desktop width or keyboard-open layouts.
- **Severity:** Medium (P2) validation gap; no claim of an observed breakage.
- **Reproducibility:** Gap is reproducible from available session records and absent current viewport run.
- **Confidence:** High.

## MF-003 — Typecheck baseline fails on incomplete workspace-stage records
- **Route/screen:** Workspace; **component:** `src/ui/stage-switcher.tsx`.
- **Viewport:** Not viewport-specific.
- **Category:** Build/type quality.
- **Current behavior:** Baseline `bun run typecheck` errors at lines 45 and 52: stage content and labels omit `files` and `terminal` required by `Record<PaneStage,...>`.
- **Expected behavior:** Each supported `PaneStage` has corresponding view and label, and both app and Node script typechecks pass.
- **Evidence:** Baseline command output recorded in `artifacts/mobile-friendly/00-reconnaissance/baseline-test-results.md`.
- **Screenshot:** Not applicable.
- **User impact:** Type errors reduce confidence in stage changes and may mask responsive navigation defects; production build nevertheless succeeded at baseline.
- **Severity:** Medium (P2), pre-existing.
- **Reproducibility:** `bun run typecheck`.
- **Confidence:** High.
