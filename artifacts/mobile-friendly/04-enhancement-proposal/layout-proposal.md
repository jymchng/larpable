# Layout proposal

## Recommendation (MF-002; G-04, G-05)
No immediate structural redesign: inspect every surface across the viewport matrix, then make small targeted adjustments against captured failures. Preserve current responsive threshold, CSS-driven stage visibility, desktop multi-pane workspace, safe-area variables and short-landscape preview scroll strategy.

- **Problem:** Home, Projects, Settings, Status and overlays have no current target-size evidence; no rendering defect is confirmed.
- **Solution/behavior:** Add viewport-driven visual/functional checks. If overflow/keyboard occlusion appears, fix local containers with min-width/min-height, bounded scrolling and safe-area-aware spacing rather than global overflow hacks.
- **Benefit:** Content remains legible and actions reachable while adapting to narrow and intermediate widths.
- **Affected:** `globals.css`, `AppShell`, `Landing`, `ProjectsPage`, `SettingsPage`, `SystemStatusPage`, sheets/popovers/dialogs.
- **Desktop impact:** Validate columns/sidebar and 1024px breakpoint; avoid changing existing wide composition absent evidence.
- **Mobile impact:** Keep one primary workspace pane, allow intended content scrolling, preserve persistent navigation and safe-area clearance.
- **Accessibility:** Verify reflow, no clipped text/actions, focus not obscured, zoom and keyboard viewport; honor reduced motion.
- **Complexity:** Medium and conditional. **Dependencies:** MF-002 viewport evidence.
- **Acceptance:** For each tested surface/viewport no unintended document horizontal overflow; primary action and navigation are reachable; forms can be completed with virtual keyboard; no focus target hidden beneath fixed chrome. Exceptions (such as intentionally scrollable transcript) explicitly documented.