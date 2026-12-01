# Prioritisation

## P1 — Establish trustworthy mobile behavior
1. Run current mobile acceptance/touch-dispatch evidence. Resolve whether compact 36px controls have effective 44px hit areas and whether edge presses dispatch (G-01).
2. Execute current-revision viewport matrix across mobile, tablet, desktop and key surfaces, including orientation/virtual keyboard where feasible (G-02/G-04).
3. Fix missing `PaneStage` records and restore clean typecheck before further stage changes (G-03).

## P2 — Close evidence and visual QA gaps
4. Generate provenance-stamped screenshots for Home, Projects, Workspace stages, Settings, Status and representative overlays at canonical sizes (G-05).
5. Run focused keyboard/focus/form/dialog tests; change layouts only against reproducible issues.

## Guardrails
- Preserve intentional one-pane workspace staging; do not force desktop panes onto phones.
- Do not treat 36px painted bounds as a touch defect without measuring dispatch region.
- Do not claim unverified routes/viewports pass. Document unavailable environment cases.
- Address both usability/responsiveness and visual-design improvements as user requested; preserve existing design system unless evidence warrants changes.
