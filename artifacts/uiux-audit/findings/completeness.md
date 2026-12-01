# Larpable product completeness and discoverability audit

**Scope:** README, product/UI PRDs, documentation, UI source inventory, and cited tests/evidence. This is a repository-evidence review, not a live usability test. No application source changes are part of this audit.

## Executive assessment

The documented happy path is coherent and discoverable: users can describe a site on Home, choose a template, open/manage projects, work with the agent and preview, access developer tools, configure settings, and reach a canonical diagnostics destination. The repository records acceptance evidence for much of the UI and core generation workflow. It also explicitly leaves important gaps open: project persistence has no full-browser-reload proof; guest/integration testing is gated and includes stale Next.js evidence; and real-model end-to-end execution has no recorded run. These should not be represented as fully proven product capabilities.

This review distinguishes (1) unfulfilled or unproven requirements, (2) documented intentional omissions/deviations, and (3) explicit product non-goals. A requirement appearing in an older PRD is not by itself evidence that the current product still lacks it: later IA and completion records sometimes resolve or supersede it.

## Expected workflows and discoverability

### 1. Discover and create a project

The README says the app opens on Home, where users can describe a website, select a suggested prompt, or start from a template. Creation names the project, opens its workspace, and hands the prompt to the agent ([`README.md`](../../../README.md#L52-L57)). The current IA documents Home as the discovery experience and Projects as the canonical project directory with search, grid/list, open/rename/delete, and empty/unavailable states ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L15-L20)). Home’s recent-project section is a hand-off to Projects, not a second project manager ([same](../../ui-information-architecture.md#L19-L20), [lines 28–31](../../ui-information-architecture.md#L28-L31)).

PRD 02 expects prompt, template, and blank-project creation methods and an early workspace with accurate environment progress ([`prds/02-ui-transformation-prd.md`](../../../prds/02-ui-transformation-prd.md), §12). Current documentation describes prompt/template paths; this audit did not establish a distinct blank-project workflow from UI source or tests.

### 2. Build, inspect, preview, and iterate

The README describes the workspace as chat and live preview plus Files/Changes/Environment/Diagnostics inspector, Build/Diagnostics bottom panel, layout presets, and command palette ([`README.md`](../../../README.md#L59-L74)). Later IA remediation establishes the current arrangement: workspace tools and project switching, Settings, and a separate System Status surface. All surfaces stay mounted during navigation to preserve ongoing streams, builds, terminal sessions, and conversation ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L15-L20), [lines 22–39](../../ui-information-architecture.md#L22-L39)).

The Definition of Done records a demo-provider browser flow through prompt, tool calls, build, and preview, and tests for modifying a project and recovering from build failures ([`docs/definition-of-done.md`](../../definition-of-done.md#L28-L31), [lines 36–40](../../definition-of-done.md#L36-L40)). Those records establish demo/mock-provider workflow evidence, not a run against a real model.

### 3. Configure and diagnose

Current IA names Settings as the canonical configuration surface and System Status as the canonical diagnostics/environment-facts surface ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L15-L20)). The Settings cog navigates to Settings rather than opening a parallel settings panel; duplicate environment and status-facts displays were consolidated ([same](../../ui-information-architecture.md#L34-L39)). The README gives a high-level settings summary, but predates this more precise split ([`README.md`](../../../README.md#L67-L74)).

### 4. Mobile workspace

The v0.4 report describes mobile bottom navigation, a hamburger drawer, sheets, a Tools launcher, focused Files and Terminal stages, and project switching ([`docs/workspace-overhaul-report.md`](../../workspace-overhaul-report.md#L7-L15)). The IA explains that Files was promoted to its own stage and the terminal remains in its original DOM position to preserve the live PTY ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md), “v0.4 additions” and “Mobile: the Tools stage”). A Files destination should not be conflated with a complete mobile file-browsing/action experience; that distinction is captured below.

## Unproven or open requirements

These are material gaps or evidence gaps, not claims that the code necessarily fails.

1. **Project persistence across a full page reload — open.** CRUD, path boundaries, metadata round-trips, and guest data-disk reuse are evidenced, but the Definition of Done explicitly says no browser reload has yet shown a project file and `netlify.toml` still present ([`docs/definition-of-done.md`](../../definition-of-done.md#L35)). This is the clearest outstanding proof for the expected “leave and return” workflow.
2. **Guest/integration suite — open and gated.** Guest tests require `LARPABLE_GUEST_TESTS=1`, Node 24+, and the Debian image; recorded Next.js evidence contains a stale `warm.warm is not a function` call and needs rerunning ([`docs/definition-of-done.md`](../../definition-of-done.md#L38)).
3. **Real-model create/modify/recovery E2E — unrecorded.** The Definition of Done calls these workflows met with limitations because demo/mock workflows are exercised, but says a real-model run is gated and has no recorded evidence ([`docs/definition-of-done.md`](../../definition-of-done.md#L28-L30), [line 39](../../definition-of-done.md#L39)).
4. **Failure-state breadth — requirements exceed what this audit verified.** PRD 01 lists expected behavior for VM, runtime, installation, build, preview, filesystem, LLM, refresh, memory, network, and invalid Netlify configuration failures ([`prds/01-whole-prd.md`](../../../prds/01-whole-prd.md), §16). PRD 02 requires loading/empty/success/failure/disabled/unavailable/recovering states, including build and provider errors ([`prds/02-ui-transformation-prd.md`](../../../prds/02-ui-transformation-prd.md), §19). Documentation and workflow tests provide some evidence (notably build recovery), but this review did not validate every failure path in a running browser.
5. **Current mobile audit has a documented limitation.** The Definition of Done records 40 mobile checks passing and 6 failing, attributed to toast overlap during the audit sampling window and a hit-probe that treats disabled controls as covered; it says the actual 2 px overflow and undersized terminal-close defects were fixed ([`docs/definition-of-done.md`](../../definition-of-done.md#L57-L62)). Do not summarize this as an unqualified mobile pass.
6. **Production cache-rule verification remains open.** The Definition of Done says production boot and preview are evidenced but `/distros/*` cache rules still need post-deploy verification ([`docs/definition-of-done.md`](../../definition-of-done.md), “What is still open”).

## Explicitly documented omissions and limitations (not hidden capabilities)

These are not silently implied to be shipped; they are named in the current completion/design records.

- **Preview element selection** is not shipped; PRD 02 itself gates it on separate technical feasibility assessment ([`docs/ui-redesign.md`](../../ui-redesign.md#L82-L85), [lines 116–121](../../ui-redesign.md#L116-L121)).
- **Mobile file browsing** is listed as not shipped in the UI redesign/completion summary, even though the workspace now has a Files mobile stage ([`docs/ui-redesign.md`](../../ui-redesign.md#L116-L121); [`docs/definition-of-done.md`](../../definition-of-done.md#L63-L65)).
- **Attachments** are omitted because the agent cannot process them; the composer does not advertise unsupported attachment types ([`docs/ui-redesign.md`](../../ui-redesign.md#L82-L85)).
- **Reserved toast space on phones** is not shipped; the UI redesign reports transient toast overlap with secondary chrome during the audit window ([`docs/ui-redesign.md`](../../ui-redesign.md#L98-L105), [lines 116–121](../../ui-redesign.md#L116-L121)).
- **Per-file mobile action sheets** for rename/delete/duplicate are not exposed; the workspace report says the filesystem UI does not currently expose those per-file operations ([`docs/workspace-overhaul-report.md`](../../workspace-overhaul-report.md#L116-L129)).
- **Drag-to-dismiss for sheets** is deliberately absent; the report says button, Escape, and backdrop dismissal already exist ([`docs/workspace-overhaul-report.md`](../../workspace-overhaul-report.md#L129-L132)).
- **No approval gate for sensitive operations** is a documented security limitation, not an implemented control ([`README.md`](../../../README.md#L147-L159); [`docs/definition-of-done.md`](../../definition-of-done.md), “What is still open”).
- **Provider-key exposure through shared-origin localStorage** is a known limitation: a previewed page shares the app origin and may read origin storage ([`README.md`](../../../README.md#L149-L159); [`docs/security.md`](../../security.md), “Known limitations”).
- The workspace report also describes the design reference as inaccessible in its environment; it explicitly avoids claiming observations of that reference ([`docs/workspace-overhaul-report.md`](../../workspace-overhaul-report.md#L17-L22)). This is a research limitation, not a runtime feature gap.

## Intentional product non-goals

PRD 01 expressly excludes backend application hosting, database hosting, remote development containers, Docker, multi-user collaboration, public deployment orchestration, and universal npm-package compatibility. It requires Netlify-ready configuration but says automatic deployment is not initial scope ([`prds/01-whole-prd.md`](../../../prds/01-whole-prd.md), §2.1; §8.7). These should not be reported as missing initial-release features.

PRD 02 is a UI transformation and expressly excludes replacing Unkernel, rewriting the agent/provider/filesystem/terminal/build/preview infrastructure, adding a mandatory backend, collaboration, billing, a complete VS Code replacement, or full browser DevTools ([`prds/02-ui-transformation-prd.md`](../../../prds/02-ui-transformation-prd.md), §24).

## Older requirements reconciled with later documentation

- **Diagnostics and environment tabs:** The README’s broad workspace description still mentions inspector and bottom-panel Diagnostics ([`README.md`](../../../README.md#L59-L74)). The later IA map says status facts and environment controls were consolidated into System Status and duplicate tabs removed ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L22-L39)). Use the IA map as the current navigation reference.
- **Project management duplication:** Older UI requirements discuss recent project cards and project actions. The IA remediation makes Projects the canonical CRUD destination while Home/sidebar provide curated/shortcut navigation, not competing managers ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L28-L31)).
- **Mobile files:** Earlier desktop/mobile requirements and later v0.4 material introduce a Files stage; the current completion docs nevertheless state mobile file browsing is not shipped. The reconciled interpretation is that the stage/navigation destination exists, but a full mobile browsing capability is not claimed ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md), “v0.4 additions”; [`docs/ui-redesign.md`](../../ui-redesign.md#L116-L121)).
- **Terminal location:** The UI PRD proposes a bottom-panel terminal, but the implementation docs state the live PTY remains in its original chat/Agent pane because moving DOM parents would tear down the session. This is an intentional architecture-preserving deviation ([`docs/ui-redesign.md`](../../ui-redesign.md#L68-L81); [`docs/ui-information-architecture.md`](../../ui-information-architecture.md), “Deliberate deviations”).
- **Project thumbnails/build badges:** The IA remediation deliberately omits captured thumbnails and build-state badges because no screenshot mechanism/build record is available in project metadata; it prefers honest data and placeholders over fabricated indicators ([`docs/ui-information-architecture.md`](../../ui-information-architecture.md), “Deliberate deviations”).
- **Tests and counts:** Documentation records different test totals at different snapshots/releases. The Definition of Done gives its own reviewed snapshot and explicit current status; do not combine counts from older UI/overhaul reports into one current count without rerunning the suite ([`docs/definition-of-done.md`](../../definition-of-done.md#L37-L39); [`docs/workspace-overhaul-report.md`](../../workspace-overhaul-report.md), “Tests and commands executed”).

## Evidence index and caveat

The Definition of Done is the repository’s explicit evidence ledger: it marks each PRD 01 §21 requirement as Met, Met with limitation, or Open and names tests/files/commands ([`docs/definition-of-done.md`](../../definition-of-done.md#L1-L13); requirements table [lines 14–41](../../definition-of-done.md#L14-L41)). UI completion evidence and declared deviations are cross-referenced in [`docs/ui-redesign.md`](../../ui-redesign.md#L87-L121) and the canonical IA map [`docs/ui-information-architecture.md`](../../ui-information-architecture.md#L15-L39). This audit relies on those recorded claims and citations; it did not rerun tests or independently exercise the browser UI.

## Synthesis

Larpable documents a discoverable core workflow from idea to generated preview, with Projects, Settings, and System Status each having a canonical role. Much of the agent/build/preview path has recorded demo-provider and test evidence. The product-completeness caveat is proof quality: full reload persistence, gated guest integration results, and real-model end-to-end behavior remain open or unrecorded. Mobile browsing/attachments/element selection, security approval, and automatic deployment are either explicit omissions/limitations or out of scope; they should be communicated as such, not mistaken for stale requirements that the current product promises.
