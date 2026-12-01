# Severity assessment

## Scale
Critical: primary tasks impossible or broad data/security loss. High: major workflow blocked for substantial device class or severe accessibility failure. Medium: meaningful usability risk or material confidence gap. Low: limited polish/narrow edge case. Opportunity: improvement beyond demonstrated defect.

## Assessment
- **G-01 / MF-001 — Medium, provisional.** Historical transcript reports 36px visible controls alongside a 44px-floor PASS. This proves inconsistent measurement/reporting, not inadequate hitbox. If current edge-dispatch checks fail, confirm a Medium touch issue; do not inflate visual controls if hit region is adequate.
- **G-02 / MF-002 and G-04 — Medium.** Required viewport/surface/orientation/keyboard states lack current evidence. This does not prove a broken layout, but risks overflow, covered actions or keyboard occlusion.
- **G-03 / MF-003 — Medium, confirmed engineering defect.** Typecheck omits `files` and `terminal`. Production build passes, so this is not runtime breakage evidence; fix to make stage changes safer.
- **G-05 — Low.** Unknown-size/historical screenshots hinder comparison but do not alone demonstrate task failure.

No Critical or High classification is supported by current evidence. Severity may change after live testing.
