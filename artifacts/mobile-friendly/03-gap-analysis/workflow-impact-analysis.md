# Workflow impact analysis

| Workflow | Gap | Impact / confidence |
|---|---|---|
| First visit/readiness/create project | G-02/G-04 | Landing and mobile keyboard/prompt behavior not checked across target widths; risk unknown. |
| Browse templates/create from template | G-02/G-04 | Category chips/cards need narrow-width inspection; no direct failure evidence. |
| Find/open/rename/delete project | G-02/G-04 | Search, card actions, confirmation dialog unverified on phone/tablet. Source/tests cover behavior, not live responsive use. |
| Agent conversation/send/stop | G-01/G-02 | Historical 36px send control; actual enlarged hit area unresolved. No agent workflow run in interrogation. |
| Switch workspace stages | G-01/G-03 | Effective navigation area unresolved; typecheck misses two stage definitions. One-pane model is intentional. |
| Build/inspect preview | G-01/G-02 | Historical toolbar controls listed at 36px; short-height preview/touch require current check. No build exercised. |
| Configure provider/theme/preview | G-02/G-04 | Forms/select/popovers at narrow widths and keyboard-open states unverified; no credentials entered. |
| Diagnose/boot/shutdown/self-test | G-02/G-04 | Readability/scrolling not live-inspected. JSPI/resource warnings are intentional constraints. |
| Keyboard/accessibility navigation | G-01/G-02 | No end-to-end keyboard/screen-reader run. Duplicate nav snapshot and empty extracted names remain inconclusive. |

Touch and responsive validation affect shared navigation and task paths across surfaces; test shared shell plus representative controls, not only workspace.
