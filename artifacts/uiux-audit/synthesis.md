# UI/UX audit synthesis and implementation direction

**Purpose:** Consolidate the ten specialist reports into an evidence-ranked, implementation-oriented baseline for the PRD. This is a source/document/test synthesis; it is not a live usability or WCAG conformance report.

## Evidence rules

- **Confirmed source/test gap:** code or test inventory directly establishes the missing behavior; runtime/user impact may still be unverified.
- **Documented product/evidence gap:** repository documentation explicitly leaves capability or validation open.
- **Risk hypothesis:** implementation structure suggests a possible usability concern; user harm is not established without testing.
- **Positive baseline:** retain deliberate patterns that have explicit evidence and clear rationale.

Live inspection status: unavailable. Browser session was ready, but the existing page was stale and both local URL attempts failed. No live screen, route, responsive viewport, or screenshot was obtained. See `findings/live-product.md`.

## Prioritized backlog

### P1 — Modal behavior must match modal semantics (confirmed source-level gap)

**Evidence:** `Sheet` declares `aria-modal="true"`, focuses on opening and restores focus on close, but does not cycle Tab/Shift+Tab or make background content inert. The command palette likewise declares a modal dialog without focus containment/restoration. Existing sheet tests cover focus entry/return, Escape and backdrop, not containment. Reports: `findings/accessibility.md`, `findings/interaction.md`.

**Requirements:** use a shared, maintained modal/focus-management primitive where feasible. While open, keyboard focus must stay within the active dialog; background controls must not be interactable by sequential keyboard navigation; Escape/backdrop behavior must be intentional; closing returns focus to the invoker (or a documented fallback if it no longer exists). Dialog accessible name, description, and initial-focus policy must be explicit. Prevent multiple modal layers from competing for focus.

**Acceptance:** automated tests cover Tab and Shift+Tab wrap/containment, no-focusable-child behavior, focus return, Escape policy, nested/competing overlay policy, and background inertness. Browser keyboard tests verify the same with a real DOM/layout engine. Do not claim screen-reader conformance from unit tests alone.

### P1 — Measure contrast and accessibility in rendered states (material evidence gap)

**Evidence:** light/dark semantic tokens exist, but no measured or automated evidence establishes WCAG contrast across composited states. Keyboard, focus visibility, live-region announcements, touch geometry, and reduced-motion behavior lack broad runtime/AT validation. Reports: `findings/accessibility.md`, `findings/visual.md`.

**Requirements:** inventory representative text, icon, focus, border, disabled, hover, error, selected, and overlay combinations for both themes. Test rendered/composited colors rather than tokens in isolation. Ensure normal text 4.5:1 and large text/non-text controls 3:1 where WCAG 2.2 AA criteria apply; document exceptions with rationale. Verify visible focus and that it is not obscured, accessible names/landmarks/forms, live announcements, and reduced motion.

**Acceptance:** publish an auditable contrast matrix and browser/AT test record for supported configurations; zero unexplained failures; test reduced-motion preference and light/dark theme. Treat automated scans as a baseline, not a substitute for keyboard and assistive-technology checks.

### P1 — Make first-run readiness and recovery legible (risk hypothesis; source facts confirmed)

**Evidence:** when Linux is not ready, Home creation controls are disabled. Once Linux is ready, missing provider setup blocks agent execution but not project creation; the prompt can be retained. Do not conflate provider setup with Linux-gated creation. Whether users understand the current wait/recovery path is untested. Report: `findings/product-ux.md` addendum.

**Requirements:** disabled Home create controls must be accompanied by visible, plain-language status and an actionable route to the canonical Linux setup/status destination. Explain separately: (a) Linux readiness is required to create/open guest-backed projects, (b) provider readiness is required to run the agent. Preserve the prompt across setup/recovery and make the next action clear. Do not add a duplicate settings/status owner.

**Acceptance:** task tests cover environment booting, unavailable/failure/retry, provider missing, project creation while provider unavailable, prompt retention, and recovery. Participants can explain the blocker and reach the next action without relying only on a tooltip. Record success/time-to-first-project; establish baseline before setting numerical improvement targets.

### P1 — Strengthen mobile hit-area evidence and provenance (test limitation, not demonstrated undersize)

**Evidence:** mobile audit script models 44px targets by inflating a 36px visual rectangle with 4px per-side margin and center-probes enabled controls. This corrects the adversarial report's initial claim that 36px visual rectangles prove failure. However it does not exhaustively verify pseudo-element hit dispatch across the modeled area; checked-in report lacks source revision/generation timestamp. Report: `findings/mobile.md`; adversarial correction: `findings/adversarial.md`.

**Requirements:** preserve distinction between visual size and interactive target. For every applicable control, report measured visual bounds and target method, validate center and meaningful edge dispatch without misattributing overlapping adjacent targets, and account for documented inline exceptions. Stamp acceptance output with app/package version, source commit, browser/version, viewport, scenario, and generation time. Exercise narrow portrait and landscape, keyboard-visible states, and a real mobile browser/device where available.

**Acceptance:** no unexplained touch-target violations under WCAG 2.2 SC 2.5.8; report explicitly lists exclusions/exceptions and does not infer a 44px clickable area solely from arithmetic. Preserve historical runs as dated artifacts.

### P2 — Improve task discovery without undoing canonical information architecture (hypothesis)

**Evidence:** Home places template/recent-project sections after the discovery narrative. Suggested prompts are visible near the top and Templates has a real jump shortcut; no evidence establishes that users miss them. Templates appears as a peer sidebar item but behaves as an in-page anchor, without current-section semantics. Reports: `findings/product-ux.md`, `findings/completeness.md`.

**Requirements:** make template and existing-project tasks visible from the Home hero/early viewport with clear shortcuts and keep anchor navigation location/state perceivable. Clearly distinguish destinations from section jumps. Maintain Projects as canonical full CRUD, Home as curated entry points, Settings as configuration owner, System Status as machine diagnostics owner. Do not create duplicate renderers or duplicate settings/diagnostic destinations.

**Acceptance:** moderated first-run task tests compare prompt/template/reopen routes; record discoverability, completion, and time-to-task. Verify keyboard and screen-reader announcement/section orientation after jump. Only reorder or shorten narrative if testing indicates actual task friction.

### P2 — Make overlay dismissal and global shortcuts modality-aware

**Evidence:** command-palette backdrop dismissal is mouse-down-specific; touch/pen is not assured. Global shortcuts can act while another overlay is open. Reports: `findings/interaction.md`.

**Requirements:** use pointer events for backdrop dismissal; define shortcut behavior in editable fields and while sheets/dialogs are active; suppress or route commands according to the active modal owner. Preserve IME composition behavior in text entry.

**Acceptance:** automated pointer/mouse/touch/pen-equivalent event tests, keyboard tests in inputs and dialogs, and browser validation that one action produces one dismissal/action without reopening or toggling obscured UI.

### P2 — Clarify shared visual roles and compact control sizing

**Evidence:** design language defines typography/accent roles, while shared call sites vary; compact target paths include both 36px-plus-expanded-area and 32px desktop/44px phone conventions. No contrast violation or actual rendered inconsistency was established. Report: `findings/visual.md`.

**Requirements:** establish named text roles and shared visual-vs-hit-area sizing API; clarify intentional status-color exceptions and discovery/workspace card variants. Keep quiet workspace distinct from cinematic discovery and retain semantic color tokens.

**Acceptance:** component inventory maps shared roles to actual usage; visual regression checks representative Home, Projects, Workspace, Settings/System Status surfaces in light/dark and mobile/desktop. No sub-12px essential content; deviations require a documented role and readability check.

### P2 — Document architecture tradeoffs and durability honestly

**Evidence:** mounted hidden surfaces preserve streams/build/terminal state but may retain background work; navigation updates React state without changing URL/history after initial query; preferences and project persistence have different durability. Project full-reload persistence, real-model E2E, and some guest integrations remain open/unrecorded. Reports: `findings/architecture.md`, `findings/workspace.md`, `findings/completeness.md`.

**Requirements:** retain mounted surfaces unless lifecycle/performance evidence justifies change; pause costly hidden work where safe without tearing down PTY/streams. Decide and document whether in-session navigation should synchronize URL/history. Label project persistence guarantees and limitations accurately; do not imply real-model or full-reload validation that is not recorded.

**Acceptance:** profile representative long-running session with hidden panes; no dropped work and no unexplained background CPU/network activity. If URL/history behavior changes, test direct-link and back/forward semantics. Add a verified reload-persistence test as a separate product evidence task.

## Target experience principles

1. **The next useful action is visible.** Home never presents an unexplained disabled primary action; environment and provider prerequisites are distinct and actionable.
2. **One canonical owner per concept.** Projects owns full project management; Settings owns preferences/providers; System Status owns environment facts/actions; Workspace owns active creation/iteration; Home shortcuts do not create competing management systems.
3. **Modal means modal.** Focus, background interaction, dismissal, accessible naming, and restoration behavior match the semantics exposed to assistive technology.
4. **Responsive means task-capable, not merely fitting.** Mobile keeps deliberate stage navigation and touch targets while retaining access to terminal/tools; acceptance records tested sizes, state, and method.
5. **Expressive discovery, calm work.** Preserve cinematic Home treatment and restrained workspace tooling; verify whether the balance serves tasks before changing the narrative.
6. **Evidence accompanies claims.** Separate source intent, automated assertions, rendered-browser validation, assistive-technology validation, and observed user outcomes.

## User journeys to design and verify

1. **First launch → start from prompt:** encounter Linux-not-ready state → understand the blocker → reach canonical setup → resume prompt → create project → see agent readiness separately.
2. **First launch → template:** discover template shortcut from Home → choose scaffold → understand that it creates a real project and does not silently run an unsupported operation → continue in Workspace.
3. **Returning user → reopen work:** find recent project or Projects directory → distinguish session-only vs durable data state where applicable → open without losing active work unexpectedly.
4. **Workspace iteration:** submit/stop prompt → inspect activity/tool result → view build status/history → inspect preview/files → recover from build/provider/environment failure.
5. **Mobile workspace:** navigate among Agent/Preview/Files/Tools and Terminal via documented route → use touch and keyboard as applicable → preserve running work while switching → reach canonical status/settings.
6. **Modal workflow:** open sheet/command palette → complete via keyboard and pointer → dismiss by supported mechanism → return focus to invoking control without background interaction.
7. **Accessibility preference workflow:** light/dark and reduced-motion settings → navigate every primary surface keyboard-only → perceive focus/status changes → validate representative screen-reader announcements.

## Roadmap / sequencing

- **Stage A — Correctness and safety:** modal focus management/background inertness; modal-aware shortcuts; pointer-based overlay behavior; tests for all dismissal and focus paths.
- **Stage B — Evidence and accessibility:** rendered contrast matrix, keyboard/browser checks, announcement/reduced-motion review, mobile hit-dispatch validation and provenance-rich reports.
- **Stage C — First-run and discoverability:** explicit Linux/provider prerequisites and recovery; make prompt/template/reopen routes clear; task-test terminology and section navigation before changing information architecture.
- **Stage D — Consistency and operational proof:** shared typography/sizing roles; hidden-work profiling and URL/history decision; accurately evidence project reload, guest integration, and real-model journeys where safely available.

Stages are proposed sequencing, not a commitment to add infrastructure or expand product scope. Preserve existing project non-goals (e.g. full IDE, backend hosting, collaboration) and intentional deviations unless separately approved.

## Definition of done for the enhancement program

- Every P1 requirement has source-backed implementation, focused automated tests, and documented browser validation; no unresolved modal focus escape or unmeasured contrast claims remain.
- Mobile target evidence distinguishes visible geometry from effective hit areas and is reproducible with provenance.
- First-run setup explains Linux and provider prerequisites accurately; task research validates the recovery and creation journeys.
- Keyboard, reduced-motion, both themes, and representative screen-reader/live-region behavior have a recorded validation report with limitations.
- Visual consistency work preserves the discovery/workspace distinction and changes only supported inconsistencies.
- No documented unproven capability is presented as verified; open items have owners/evidence plan or are explicitly deferred.
- Application behavior changes do not break ongoing agent/build/terminal work, project data, or canonical destination ownership.

## Evidence index

Ten specialist reports: `artifacts/uiux-audit/findings/{accessibility,adversarial,architecture,competitive,completeness,interaction,mobile,product-ux,visual,workspace}.md`. Live inspection limitation: `artifacts/uiux-audit/findings/live-product.md`. The reports contain source/test/document references and caveats. Source line references should be rechecked at implementation time because line numbers can drift.
