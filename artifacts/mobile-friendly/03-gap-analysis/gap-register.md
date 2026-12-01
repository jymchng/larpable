# Gap register

| ID | Gap | Class | Type | Workflow impact | Priority |
|---|---|---|---|---|---|
| G-01 / MF-001 | Historical report lists compact controls at 36px while asserting 44px floor; actual expanded hit region/edge dispatch unresolved | Medium | Evidence discrepancy; potential touch-target defect | Workspace navigation, preview toolbar, send/dismiss | P1 verify; fix only if dispatchable hitbox <44px |
| G-02 / MF-002 | No current target-viewport run across required sizes and surfaces | Medium | Validation gap, not rendering defect | All mobile/tablet workflows | P1 evidence |
| G-03 / MF-003 | Workspace stage switcher typecheck omits files/terminal entries | Medium | Confirmed pre-existing type defect | Workspace reliability and changes | P1 cleanup |
| G-04 | Landing, Projects, Settings, Status and dialogs untested at target dimensions | Medium | Coverage gap subsumed by G-02 | First-run, CRUD/search, configuration, diagnostics | P1 tests |
| G-05 | Screenshot evidence has unknown viewport or predates provenance stamping | Low | Evidence quality gap | Visual comparisons/regression diagnosis | P2 regenerate |

## Intentional adaptive differences (not gaps)
- Workspace intentionally becomes one primary pane at a time below 1024px; hidden mounted panels preserve ongoing chat/terminal state.
- Desktop split/inspector/build panel become staged destinations on phone. This changes navigation, not feature availability.
- Handset support warnings explain JSPI, memory, and background suspension; these browser constraints are not layout defects.
- Compact 36px painted controls are acceptable only if verified 44px effective hit areas receive presses.

No critical or high severity user-facing rendering defect was directly observed. Coverage was limited; absence of evidence is not evidence of no defect.
