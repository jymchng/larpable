# Larpable UI/UX Audit and Enhancement PRD

**Document type:** Product requirements and implementation specification  
**Status:** Proposed; audit findings synthesized, implementation not started  
**Scope:** Evidence-led refinement of the existing Larpable product UI/UX  
**Priority:** High for modal/accessibility correctness; remaining priorities sequenced below  
**Product:** Browser-native AI website development environment  
**Research record:** `artifacts/uiux-audit/`

## 1. Executive summary

Larpable already has a distinctive discovery experience, a multi-surface application shell, canonical destinations for Projects, Settings, and System Status, and an operational workspace spanning agent, preview, files, terminal, and builds. Its architecture intentionally keeps work mounted across navigation, uses a focused mobile workspace rather than squeezing the desktop layout, and separates expressive Home storytelling from quieter operational surfaces.

This PRD does **not** call for a reskin or a rewrite. It converts a ten-specialist, source/document/test-based audit into a prioritized program: make modal semantics true in keyboard interaction; measure accessibility and contrast in rendered states; clarify Linux/provider readiness at first run; strengthen mobile hit-area evidence; and validate discovery and design-consistency hypotheses before changing established information architecture. Preserve real execution, project state, preview isolation, canonical owners, and documented product boundaries.

The live product was unavailable to this audit session. Findings below distinguish confirmed source-level gaps from documented proof gaps and hypotheses; no live usability, viewport, or conformance outcome is claimed.

## 2. Product context and existing baseline

Larpable's defining principle is that the browser is the development machine: users create and iterate on websites in a real browser-hosted Linux environment. The UI must report real environment, agent, build, and preview state—not simulated progress.

Current IA, as documented in `docs/ui-information-architecture.md`:

| Surface | Canonical purpose |
| --- | --- |
| Home | Product discovery, composer, suggested prompts, narrative, templates, curated recent projects |
| Projects | Canonical project directory and full CRUD |
| Workspace | Active agent/preview/files/build workflow; mobile stages and tools |
| Settings | Preferences, AI/provider, preview, advanced configuration |
| System Status | Canonical machine facts, requirements, boot/self-test/shutdown controls, diagnostics |

Templates is a Home section/jump, not a separate renderer. Mobile workspace's four bottom-bar destinations are Agent, Preview, Files, and Tools; Terminal is a fifth stage reached from Tools/drawer. Do not describe the four bottom-bar destinations as the complete stage set.

### 2.1 Preserve these foundations

- The existing React/TypeScript/Vite/Tailwind architecture and state/controller ownership.
- Real guest filesystem, agent execution, terminal/PTy, build manager, preview controller and sandbox.
- Mounted hidden surfaces where required to preserve streaming, builds, terminal sessions, and conversation.
- One canonical destination per concern; summaries may link to canonical detail, but must not duplicate state owners.
- Semantic theme tokens, reduced-motion support, live-region patterns, named icon controls, and explicit mobile navigation.
- Product scope and non-goals in existing PRDs. This document does not promise a full IDE, backend hosting, collaboration, or unshipped capabilities such as preview element selection or attachments.

## 3. Goals and non-goals

### Goals

1. Ensure modal UI behaves as modal UI for keyboard users and assistive technology.
2. Establish reproducible evidence for contrast, focus, keyboard, touch, reduced-motion, and announcement behavior rather than infer conformance from tokens or static markup.
3. Make first-run environment readiness and recovery understandable without conflating project creation with agent-provider readiness.
4. Improve mobile acceptance evidence and provenance without falsely treating visual button dimensions as target failures.
5. Validate Home task discoverability and navigation terminology before altering the information architecture.
6. Align shared visual roles and compact control sizing while preserving the expressive-discovery / calm-workspace distinction.
7. Keep user-facing claims consistent with tested capabilities and documented persistence/runtime limitations.

### Non-goals

- Replacing the execution backend, agent, environment, filesystem, build, terminal, or preview architecture.
- Adding a new backend, multi-user collaboration, billing, or a full IDE/DevTools replacement.
- Rebuilding Home or abandoning the cinematic discovery direction without usability evidence.
- Adding preview element selection, attachments, or mobile file operations absent a separate approved scope.
- Claiming WCAG conformance, real-model E2E, full reload persistence, or live usability results without corresponding evidence.

## 4. Users and primary journeys

### 4.1 First launch: create from a prompt

1. User arrives at Home while Linux may be initializing or unavailable.
2. User sees the accurate reason a creation action is unavailable and a direct action to the canonical setup/status destination.
3. User can understand that Linux readiness enables guest-backed project creation; provider readiness separately enables agent execution.
4. User's prompt is preserved through setup and can be resumed.
5. If Linux is ready but a provider is missing, project creation remains available where current product behavior permits, and the UI clearly explains that agent execution is blocked.

### 4.2 First launch: start from a template

1. User sees an obvious template route from Home without needing to infer that a long narrative contains a gallery.
2. Template selection uses a real supported scaffold, explains what happens next, and does not silently submit unsupported work.
3. User enters the canonical Workspace flow.

### 4.3 Returning user: reopen a project

1. User can use recent-project shortcuts or Projects as the full directory.
2. Persistence and availability are represented honestly; app preferences and guest project data must not be implied to have identical durability.
3. Navigating among surfaces/stages does not destroy ongoing work.

### 4.4 Workspace iteration and recovery

1. Submit or stop a prompt; observe actual agent activity.
2. Inspect files/changes, build result/history, and preview.
3. On failure, see a useful summary and a persistent route to technical details/recovery.
4. Preserve project and terminal state while changing workspace surfaces.

### 4.5 Mobile workspace

1. Navigate among Agent, Preview, Files, and Tools; reach Terminal through its documented route.
2. Controls remain perceivable and operable with touch and keyboard as applicable.
3. Switching surfaces does not lose live work; responsive validation includes portrait, landscape, safe areas, and keyboard-visible states where feasible.

### 4.6 Modal and accessible workflows

1. Open a sheet or command palette.
2. Navigate and complete or dismiss it using keyboard and pointer.
3. Focus remains within modal while open, background controls are not reachable/interactable, and closing returns focus to the invoker or documented fallback.
4. Status changes and motion remain understandable under supported screen-reader and reduced-motion settings.

## 5. Evidence and confidence policy

Use these labels throughout implementation notes and acceptance reports:

- **Confirmed source/test gap:** source or test inventory demonstrates missing implementation or assertion. This does not by itself prove a browser failure or user harm.
- **Documented product/evidence gap:** repository evidence ledger marks an outcome open, gated, stale, or unrecorded.
- **Risk hypothesis:** a source-backed design condition could cause friction, but no user outcome has been measured.
- **Verified behavior:** exercised in the named environment with reproducible evidence. State browser, version, viewport, scenario, and build/source revision when available.

Never promote an implementation inference into an observed user outcome. Existing mobile acceptance output is historical recorded evidence, not a fresh run in this audit. Preserve dated/historical status rather than conflating results across revisions.

## 6. Prioritized requirements

### P1. Modal semantics, focus containment, and overlay ownership

**Evidence:** `Sheet` exposes `role="dialog"` and `aria-modal="true"`, focuses on open and restores on close, but its source does not cycle Tab/Shift+Tab or make background content inert. The command palette likewise declares a modal dialog without demonstrated focus containment/restoration. Existing sheet tests cover focus entry/return and dismissal but not focus containment. Source references are recorded in `artifacts/uiux-audit/findings/accessibility.md` and `interaction.md`.

**Requirements**

- Use a shared, maintained dialog/focus-management primitive where suitable; avoid building subtly different traps for each overlay.
- While a modal is open, Tab and Shift+Tab remain within it; background controls are not in sequential keyboard navigation and cannot receive unintended interaction.
- Define initial-focus policy, accessible name/description, Escape behavior, backdrop behavior, and fallback focus target.
- Closing restores focus to the invoker when it still exists.
- Define policy for multiple overlays and suppress global shortcuts that conflict with an active modal.
- Non-modal popovers remain non-modal and must not trap focus accidentally.

**Acceptance**

- Automated component tests cover forward/backward Tab wrap, no-focusable-child behavior, focus return, Escape policy, background inertness, nested/competing modal policy, and opener removal fallback.
- Real-browser keyboard tests reproduce containment and restoration with the actual portal/layout implementation.
- Tests verify the command palette and Sheet independently; popover behavior remains intentionally non-modal.
- Document any exception and do not claim screen-reader conformance from unit tests alone.

### P1. Rendered accessibility and contrast evidence

**Evidence:** Light/dark tokens exist, but no measured or automated evidence establishes composited contrast across text, focus, border, disabled, hover, error, selected, and overlay combinations. Runtime focus, announcement, touch, and reduced-motion coverage is incomplete. See `findings/accessibility.md` and `visual.md`.

**Requirements**

- Audit representative content and interactive states in both themes using rendered/composited colors.
- Meet WCAG 2.2 AA contrast thresholds where applicable: normal text 4.5:1; large text and relevant non-text controls/indicators 3:1. Record exceptions and rationale.
- Verify landmarks, heading hierarchy, form labels, accessible names, selected/current state, visible focus, and focus not obscured.
- Validate that live updates are announced once, usefully, and without disruptive repetition.
- Exercise `prefers-reduced-motion` for CSS and JavaScript-driven behavior.

**Acceptance**

- Publish an auditable contrast matrix with actual foreground/background pairs, state, theme, ratio, threshold, and pass/fail.
- Automated accessibility scans supplement, but do not replace, keyboard and assistive-technology checks.
- Record supported browser/AT configurations, results, unresolved issues, and limitations; no blanket AA claim while material cases remain untested.

### P1. First-run readiness clarity and recovery

**Evidence:** Home's create controls are disabled when Linux is not ready. Provider absence blocks agent execution but not project creation after Linux is ready; the prompt can be retained. Whether users understand the current recovery route has not been tested. Source-grounded correction is in `findings/product-ux.md`.

**Requirements**

- At the disabled Home action, show visible plain-language explanation, not tooltip-only messaging, and a direct link/action to canonical Linux setup/status.
- Explain Linux readiness and provider readiness as separate prerequisites with separate outcomes.
- Preserve user-entered prompt through boot/provider setup and make the next step explicit.
- Keep machine operations in System Status and provider configuration in Settings; do not introduce duplicate owners.
- Give booting, unavailable, failure, retry, provider-missing, and recovery states intentional copy and actions.

**Acceptance**

- Tests cover Linux-not-ready, booting, failure/retry, provider missing with Linux ready, project creation where supported, prompt retention, and agent start after recovery.
- Moderated first-run tasks ask users to identify the blocker and next action; record task completion and time-to-first-project. Set improvement thresholds only after a baseline.

### P1. Mobile touch-target validation and report provenance

**Evidence and correction:** The 36px entries in the checked-in mobile report are visual rectangles. The acceptance script models a 44px area by adding 4px per side; this is not evidence that the actual pseudo-element's entire area dispatches to the intended control. The prior assertion that the report's 36px rectangles alone proved failure was withdrawn. See `findings/mobile.md` and cross-review in `adversarial.md`.

**Requirements**

- Distinguish visual rectangle from effective interactive target in reports and implementation API.
- Verify actual hit dispatch over relevant regions, including adjacent/overlapping targets; do not claim exhaustive coverage based only on arithmetic inflation or center probes.
- Apply WCAG 2.2 SC 2.5.8 and document valid exceptions/spacing rationale; retain current intentional inline-control exception only where applicable and justified.
- Stamp each acceptance report with package/app version, source commit, generation time, browser/version, viewport, orientation, and scenario.
- Validate portrait and landscape, safe areas, narrow widths, and keyboard-visible interaction where tooling/device availability permits. Record limitations for physical iOS/Android testing.

**Acceptance**

- No unexplained touch-target violations; report shows visual bounds, target bounds/method, dispatch probes, exemptions, and tested revision.
- Historical results remain date/version scoped and are not represented as the current checkout without provenance.

### P2. Home task discovery and navigation semantics (validate before redesign)

**Evidence:** Home's narrative precedes template/recent-project sections, but suggested prompts are near the composer and a Templates shortcut exists. Templates is a sidebar action to a Home anchor rather than a separate surface; current-section semantics/orientation may be unclear. No usability result proves friction. See `findings/product-ux.md` and `completeness.md`.

**Requirements**

- Provide clearly labeled early access to templates and existing projects from Home, preserving the existing gallery and canonical Projects directory.
- Make anchor navigation and current location/section perceivable to keyboard and screen-reader users.
- Clearly distinguish a destination from an in-page shortcut; test terminology such as Tools/More/Workspace tools rather than changing it by intuition.
- Preserve Home's expressive story unless task testing indicates that its length/order causes measurable friction.
- Keep Projects canonical for full CRUD; Home and sidebar may provide curated shortcuts without becoming competing managers.

**Acceptance**

- Run first-run tasks for prompt creation, template start, and reopen-project. Record discovery, success, and time-to-task.
- Verify keyboard navigation and orientation after template jump.
- Any structural change requires evidence and must not duplicate the template renderer or state owner.

### P2. Pointer dismissal and global shortcuts

**Evidence:** Command palette backdrop currently relies on mouse-down; touch/pen dismissal is not assured. Global shortcuts may fire while another modal owns interaction. See `findings/interaction.md`.

**Requirements**

- Use pointer-based backdrop handling with correct inside/outside discrimination.
- Define shortcuts in editable fields, IME composition, and active modal states; route or suppress conflicting actions.
- Keep command names/actions real and consistent with canonical destinations.

**Acceptance**

- Tests cover mouse and pointer/touch-equivalent events, inside clicks, text fields, IME composition, and shortcut behavior during overlays.
- Browser tests confirm one intentional dismissal/action per gesture and no obscured surface toggles.

### P2. Shared design roles and compact control sizing

**Evidence:** Token foundation and role classes exist, but typography and accent principles are not uniformly enforced; compact controls use distinct sizing conventions. No measured contrast violation or actual rendered inconsistency was established. See `findings/visual.md`.

**Requirements**

- Establish named shared text roles and apply them to representative shared components; reserve very small text for nonessential metadata.
- Define one sizing contract distinguishing visible geometry from interactive hit area; reuse it across icon-button and button variants.
- Document intentional status-color exceptions and discovery-vs-workspace card variants.
- Preserve semantic colors, quiet workspace chrome, and the distinct expressive discovery treatment.

**Acceptance**

- A component-role inventory records intended use and exceptions.
- Visual regression evidence covers Home, Projects, Workspace, Settings/System Status in light/dark and desktop/mobile configurations.
- Contrast requirements in P1 apply to final rendered components.

### P2. Architecture, persistence, and evidence honesty

**Evidence:** Hidden mounted surfaces preserve state but may retain background work; URL/history does not reflect later in-app surface changes; preferences and project data have distinct durability. Project full-reload persistence, gated guest integration results, and real-model E2E are open/unrecorded in `docs/definition-of-done.md`. See `findings/architecture.md`, `workspace.md`, `completeness.md`.

**Requirements**

- Do not unmount live terminal/stream/build owners without lifecycle evidence; pause expensive hidden work where safe.
- Decide whether in-session navigation should update URL/history. Document current behavior or define desired direct-link/back-forward semantics before implementation.
- Do not imply project filesystem persistence based solely on preference persistence, unit CRUD, or guest disk reboot evidence.
- Treat full browser-reload project proof, gated guest suite, and real-model E2E as separate validation work; do not expand this UI scope to claim them passed.

**Acceptance**

- Profile representative long-running sessions with inactive panes; document CPU/network/subscription activity and state continuity.
- If URL/history changes, test direct-link initialization and back/forward behavior.
- Any persistence claim is backed by a recorded full-browser reload showing project files/configuration survive, or remains labeled open.

## 7. Target experience principles

1. **Visible next action:** disabled primary actions explain why and what the user can do.
2. **Canonical ownership:** one destination owns full management/configuration/diagnostics/build state; summaries link to owners.
3. **Modal means modal:** semantics, keyboard focus, background interaction, and restoration agree.
4. **Responsive means task-capable:** not merely no overflow; navigation, hit areas, keyboard, and safe areas work.
5. **Expressive discovery, calm work:** retain the product's deliberate surface distinction.
6. **Honest execution:** every displayed status derives from actual events/controllers.
7. **Evidence accompanies claims:** distinguish source inspection, automated assertions, browser behavior, assistive-technology testing, and user outcomes.

## 8. Roadmap and sequencing

### Stage A — Interaction correctness

- Modal focus containment, background inertness, accessible naming, focus restoration.
- Modal-aware shortcut ownership and pointer-based backdrop behavior.
- Add unit/component tests and real-browser keyboard tests.

**Exit:** no known modal focus escape in covered components; all modal policies and fallback behavior documented.

### Stage B — Accessibility and mobile evidence

- Contrast matrix in both themes and representative states.
- Keyboard, focus-visible/not-obscured, live-region, reduced-motion checks.
- Mobile target dispatch validation and provenance-rich report generation.

**Exit:** reproducible evidence package, known limitations and no unexplained P1 failures.

### Stage C — First-run and discoverability

- Separate Linux/provider prerequisites; visible setup/recovery actions.
- Task-test prompt/template/reopen routes and navigation vocabulary.
- Change Home information scent only where user evidence supports it.

**Exit:** journey tests completed and measured; canonical ownership retained.

### Stage D — Consistency and operational proof

- Shared text/sizing roles and visual regression coverage.
- Profile hidden surfaces; decide URL/history policy.
- Track project reload, guest integration, and real-model evidence honestly in the existing DoD ledger.

**Exit:** accepted architecture decision and no unsupported durability/status claims.

Sequencing is proposed, not authorization to add dependencies, modify unrelated execution infrastructure, or expand product scope.

## 9. Verification strategy

Use layered evidence; report command and environment for every result.

1. **Unit/component:** dialog focus policy, overlay event handling, shortcut arbitration, readiness-state copy/actions, preference/route behavior.
2. **Browser interaction:** Tab/Shift+Tab, opener return, backdrop/pointer, mobile targets, responsive layout, disabled/recovery workflows, theme and reduced motion.
3. **Accessibility:** automated scan plus manual keyboard and representative screen-reader checks; rendered contrast sampling across composited states.
4. **Responsive visual:** screenshot comparisons for representative Home, Projects, Workspace stages, Settings, System Status; at explicit desktop/tablet/mobile sizes, portrait/landscape, and both themes. Browser unavailability must be reported, not worked around by claiming results.
5. **Task validation:** moderated first-run prompt/template/reopen and terminology tasks; report participant/task method and baseline before setting outcome targets.
6. **Regression:** existing typecheck, unit, UI/preview/mobile acceptance and production build as applicable; guest/real-model checks only where environment and approval permit.
7. **Operational evidence:** hidden-pane profiling and persistence/reload proof are separate from visual acceptance.

All reports must identify code revision, app version, browser/version, viewport, theme, motion preference, scenario, timestamps, outcomes, and known gaps where available.

## 10. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Focus management changes break portals, nested overlays, or existing keyboard behavior | Use one primitive; test Sheet, command palette, non-modal popover, and overlay arbitration separately |
| Making background inert interferes with mounted surfaces/live state | Scope inertness to interaction semantics without unmounting state owners; verify streams/builds/terminal continue |
| Home changes erase differentiated product identity | Task-test before altering narrative; use additive shortcuts first |
| Touch acceptance overstates pseudo-element dispatch | Probe actual event dispatch, report geometry/method, and retain overlap/exemption caveats |
| Static token contrast appears compliant while opacity/composition fails | Measure rendered/composited foreground-background pairs across themes/states |
| Accessibility effort is reduced to automated scans | Require manual keyboard and assistive-technology validation, with named limitations |
| Inactive mounted panes consume resources | Profile first; pause safe background work without risking PTY/stream continuity |
| Old documentation conflicts with current surfaces or acceptance | Use canonical IA map and dated evidence ledger; label older runs historical |
| Product scope drifts into unshipped features or backend rewrites | Enforce non-goals and require separate approval for scope changes |
| No live app/browser is available for this audit | Keep runtime/user claims unverified and schedule follow-up with an already available authorized app/browser |

## 11. Definition of done

The enhancement program is complete when:

- [ ] Sheet and command palette meet their documented modal focus/background-interaction contract, with automated and browser keyboard evidence.
- [ ] Focus return, accessible naming, dismissal, nested-overlay policy, and non-modal popover behavior are tested.
- [ ] Contrast matrix covers representative rendered states in light and dark themes; no unexplained applicable failures remain.
- [ ] Keyboard, focus visibility/not-obscured, live-region, and reduced-motion checks have a recorded report with browser/AT limitations.
- [ ] First-run copy/actions distinguish Linux creation readiness from provider execution readiness and preserve the prompt through recovery.
- [ ] Home task discovery and terminology decisions are grounded in task testing, or explicitly remain hypotheses/deferred.
- [ ] Mobile report distinguishes visual and interactive bounds, validates dispatch appropriately, and includes revision/browser/viewport/time provenance.
- [ ] Shared visual role/sizing changes preserve the discovery/workspace design distinction and pass representative regression review.
- [ ] Hidden-surface lifecycle and URL/history decisions are documented and evidence-backed; no state continuity regression is introduced.
- [ ] All new acceptance claims are reproducible and dated; open persistence, guest, and real-model evidence is not silently relabeled complete.
- [ ] Existing canonical destination ownership and actual execution/build/preview behavior remain intact.
- [ ] Documentation and evidence ledger are updated; no unsupported capability is represented as shipped or verified.

## 12. Audit scope, findings, and limitations

### Specialist coverage

Ten specialist agents covered product UX, visual design, mobile, workspace developer experience, interaction, accessibility, product completeness/discoverability, frontend architecture, competitive research, and adversarial cross-review. Reports are in `artifacts/uiux-audit/findings/`; the synthesis is `artifacts/uiux-audit/synthesis.md`.

### Priority summary

- **P1:** modal focus containment/background interaction; rendered contrast/accessibility verification; first-run readiness and recovery clarity; mobile hit-area validation/provenance.
- **P2:** Home discovery/navigation semantics; pointer dismissal and modality-aware shortcuts; shared visual roles/sizing; hidden-surface, URL/history, persistence/evidence risks.

Priority indicates proposed sequencing for this enhancement PRD, not a claim that the product is unusable or non-compliant as a whole.

### Live screens and viewports inspected

**None.** Playwright reported ready, but the existing page ID was stale. Attempts to open `http://localhost:5173` and `http://127.0.0.1:5173` failed with browser execution errors. No screens, routes, responsive viewports, keyboard/touch workflows, or screenshots were captured. The development server was not started under the read-only audit constraint. Full record: `artifacts/uiux-audit/findings/live-product.md`.

### Competitive research limits

The requested `jug.ag` reference could not be resolved. The Scrolltide AI Studio GitHub README was accessible; observations are limited to that README, not its source implementation or live builds. Competitive report: `findings/competitive.md`.

### Evidence limitations

This audit is primarily static source, tests, and documentation review. Browser/AT behaviors and actual usability outcomes remain unverified unless separately recorded by future implementation validation. Existing mobile and acceptance reports describe prior runs and may lack source-revision provenance. `docs/definition-of-done.md` explicitly tracks project full-reload persistence, gated guest suite/Next.js evidence, and real-model E2E as open or unrecorded; this PRD does not claim to resolve them.

## 13. Evidence index

- Specialist reports: `artifacts/uiux-audit/findings/accessibility.md`
- Independent adversarial cross-review: `artifacts/uiux-audit/findings/adversarial.md`
- Frontend architecture: `artifacts/uiux-audit/findings/architecture.md`
- Competitive research: `artifacts/uiux-audit/findings/competitive.md`
- Completeness and open product evidence: `artifacts/uiux-audit/findings/completeness.md`
- Interaction patterns: `artifacts/uiux-audit/findings/interaction.md`
- Mobile target interpretation/provenance: `artifacts/uiux-audit/findings/mobile.md`
- Product UX and cross-reviewed first-run/Home findings: `artifacts/uiux-audit/findings/product-ux.md`
- Visual design-system audit: `artifacts/uiux-audit/findings/visual.md`
- Workspace developer experience: `artifacts/uiux-audit/findings/workspace.md`
- Live inspection limitation and coverage ledger: `artifacts/uiux-audit/findings/live-product.md`
- Consolidated prioritization and acceptance synthesis: `artifacts/uiux-audit/synthesis.md`
- Canonical current IA: `docs/ui-information-architecture.md`
- Current product evidence ledger: `docs/definition-of-done.md`
- Existing UI transformation baseline: `prds/02-ui-transformation-prd.md`

Source line references in specialist reports are approximate and must be rechecked at implementation time.
