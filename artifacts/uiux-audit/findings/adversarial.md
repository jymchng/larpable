# Independent adversarial review — Larpable UX audit baseline

Scope: review of `docs/ui-redesign.md`, `docs/ui-information-architecture.md`, `docs/mobile.md`, `docs/mobile-report.md`, `docs/definition-of-done.md`, the prior UI/overhaul PRDs, and relevant mobile navigation source. No app source changes were made.

## Findings

### WARNING — Mobile acceptance claims the 44 px floor while reporting controls below it

**Citations:**
- `docs/mobile-report.md`, fresh portrait and landscape sections and both live sections: each declares `every control reaches the 44 px touch floor`, but its subsequent measured-control list says the smallest controls are 36 px. Examples include Home/Projects/Workspace/Settings at 95×36 px, “Open the workspace menu” at 36×36 px, “Send the prompt” at 36×36 px, and preview toolbar controls (Back, Forward, Reload, device presets, Install & build, Fullscreen) at 36×36 px.
- `prds/02-ui-transformation-prd.md` §15.3 and §23, Responsive Design: primary mobile controls have a stated minimum 44×44 CSS-pixel interactive area.
- `docs/mobile.md`, “The thumb, not the pointer”: documents 44 px below `lg`, with named exceptions for inline controls at 24 px.
- `src/ui/workspace-nav.tsx`: bottom navigation items have `min-h-[3rem]` (48 px), which is consistent with the floor, but does not explain the 36 px controls listed elsewhere.

**Why it matters:** The report’s PASS verdict does not establish compliance with its stated criterion: its own measured evidence directly contradicts the assertion. This may be a broken test predicate, an overbroad claim that does not distinguish exceptions, or a stale generated report; whichever is true, the current evidence cannot support “every control” meeting 44 px. The PRD’s primary-mobile-control requirement also cannot be considered met based on this report.

**Caveat:** The mobile docs do explicitly permit a 24 px exception for inline shell controls, and `ui-redesign.md` explains that disabled controls can confuse the `elementFromPoint` hit-probe. Those explanations do not account for the 36 px Home/navigation, composer, header, or preview toolbar controls, nor do they explain why the current report says all controls satisfy 44 px.

**Recommended resolution:** Inspect the acceptance script’s classification/threshold and the intended scope of “every control”; distinguish documented exceptions from primary controls; then regenerate the report or correct the stated result. Do not retain a PASS claim that the report’s own rectangles disprove.

### WARNING — Mobile acceptance status is stale and mutually inconsistent across living docs

**Citations:**
- `docs/ui-redesign.md`, “Acceptance evidence”: says `bun run acceptance:mobile` had 40 checks pass and 6 fail, attributing failures to toast overlap and disabled-control hit-probing. It describes the three-stage/Tools mobile arrangement and calls the touch-target audit failures known.
- `docs/definition-of-done.md`, “UI transformation status”: repeats the 40-pass/6-fail account and the same explanation.
- `docs/mobile-report.md`: says the current run is 46 pass / 0 fail and describes the v0.4 bottom navigation, Files stage, and live Agent→Preview switching.
- `docs/ui-redesign.md`, “The v0.3 overhaul”: calls its acceptance evidence a later checkpoint report plus unchanged 1,480-test suite, while retaining earlier v0.2 metrics as historical records; it does not similarly make the mobile 40/6 status unambiguously historical.
- `docs/ui-information-architecture.md`, “v0.4 additions”: documents the later mobile navigation overhaul and four-slot bar.

**Why it matters:** Readers cannot tell whether the acceptance baseline is 40/6 or 46/0, whether the old failures were resolved, or whether the reported touch discrepancy still exists. DoD is specifically an evidence/status document, so repeating the older result without an explicit version/date boundary risks making current product status inaccurate.

**Recommended resolution:** Mark the 40/6 result as a named historical run/version and link it to its original artifact; record the current v0.4 result separately, while correcting the touch-floor contradiction above. Clarify which report is the source of truth for each build.

### NOTE — DoD and redesign summaries retain superseded IA details

**Citations:**
- `docs/definition-of-done.md`, “UI transformation status”: describes the inspector as “Files/Changes/Environment/Diagnostics” and the bottom panel as “Build/Diagnostics” as met.
- `docs/ui-information-architecture.md`, duplication audit entries 1–3 and “Surfaces”: says the inspector and bottom panel lost Diagnostics tabs, machine facts and controls moved to System Status, and Settings/diagnostics are canonical destinations.
- `docs/ui-redesign.md`, opening paragraph and surface table: explicitly says the IA remediation extended the shell and deleted duplicated diagnostics/settings/environment surfaces that the older document still describes.

**Why it matters:** The caveat in `ui-redesign.md` is helpful, but the DoD’s short-form status still reads as a present-tense feature list. A reader following it without cross-checking the IA doc can infer that removed tabs remain shipped. The old PRD is naturally historical; the concern is the unversioned/current-sounding status summary.

**Recommended resolution:** Keep the PRD as a record of original requirements, but revise the DoD short form to describe the current two-tab inspector and Build-only bottom panel, with a pointer to the historical UI-transformation baseline where useful.

### NOTE — Four-item bottom bar versus five-stage vocabulary needs consistent shorthand

**Citations:**
- `src/ui/stage.ts`: `PaneStage` and `PANE_STAGES` include Agent, Preview, Files, Terminal, Tools; `WORKSPACE_NAV_STAGES` intentionally has four items, excluding Terminal.
- `docs/ui-information-architecture.md`, “v0.4 additions”: states the bar is Agent·Preview·Files·Tools and Terminal is reached from Tools and the drawer.
- `docs/mobile.md`, “The navigation architecture”: likewise documents four bottom-nav items and separate terminal access.
- `docs/ui-redesign.md`, “Deliberate deviations”: describes a mobile “Tools stage” exposing files/changes/build in the earlier design context.

**Why it matters:** The detailed IA/mobile docs disclose the distinction, so this is not an undisclosed missing feature. However, phrases like “four stages” or “the four destinations” can be read as the complete stage set, although the implementation has five stages and a separate Terminal destination. This makes high-level summaries easy to misread.

**Recommended resolution:** Consistently call these “four bottom-bar destinations” and say Terminal is a fifth stage reached from Tools/drawer. Keep older three-stage/Tools descriptions explicitly scoped to the prior version.

### NOTE — “All surfaces stay mounted” has a real resource tradeoff not evidenced by state-preservation tests

**Citations:**
- `docs/ui-redesign.md`, “Surfaces, and why they all stay mounted”: says every pane is always mounted and attributes preservation of streaming/build/terminal/conversation state to that architecture.
- `docs/ui-information-architecture.md`, “Surfaces” and “Mobile: the Tools stage”: likewise says surfaces/panes remain mounted and CSS controls visibility.
- `docs/mobile.md`, “One primary surface at a time”: explains that hidden panes use `display: none` and remain mounted.
- `prds/02-ui-transformation-prd.md` §§18 and 20: asks for performance measurements, avoidance of unnecessary rerenders/expensive scans, and long-conversation usability.

**Why it matters:** Keeping the same DOM/controller instances mounted is a defensible constraint for preserving live PTY and stream state, and the docs state that rationale. It is not, by itself, evidence that mounting every surface is the best or cost-free approach: hidden components can retain subscriptions, polling, memory, or background work. The cited acceptance evidence establishes some responsiveness for a build but does not isolate the cost of all surfaces staying mounted.

**Caveat:** This is a risk/tradeoff to keep visible, not a claim that the implementation is currently slow or that unmounting is a safe alternative. PTY/stream lifetime requirements may make the present approach necessary.

**Recommended resolution:** Phrase this as a deliberate state-preservation tradeoff rather than an unconditional benefit, and add targeted evidence or lifecycle safeguards if hidden panes can continue expensive work.

## Disclosed limitations that should not be mischaracterized as findings

The reviewed docs already disclose several meaningful boundaries; this review does not treat them as hidden defects:

- `docs/ui-redesign.md` explicitly says preview element selection, attachments, and reserved toast space on phones are not shipped; it also notes the terminal remains in the Agent pane.
- `docs/ui-information-architecture.md` explicitly says cards do not show fabricated build-state metadata or captured thumbnails, and explains why Templates is a Home view rather than a second surface.
- `docs/definition-of-done.md` marks browser reload proof for project persistence open, guest integration evidence gated/stale, real-model end-to-end runs unrecorded, and security limitations such as origin-shared localStorage/API-key exposure and absent approval gates.
- `docs/mobile.md` clearly limits its evidence to Chromium, notes the lack of a real iOS soft-keyboard test and human thumb-reach evaluation, and explains handset/browser constraints.
- `prds/03-scrolltide-overhaul-prd.md` and `docs/design-language.md` distinguish cinematic discovery from the operational workspace and disclose the inner-scroll adaptation/no-Lenis choice.

These caveats are useful and appropriately reduce overclaiming. They do not resolve the direct contradiction between the touch-floor PASS and measured dimensions in `mobile-report.md`.

## Overall assessment

The documentation is unusually explicit about architectural constraints and unproven areas, and the IA remediation sensibly favors canonical destinations over duplicate diagnostics/settings views. The most material issue is evidentiary: the mobile report claims universal 44 px compliance while listing multiple non-exempt 36 px controls, and older UX/DoD summaries still present a superseded 40-pass/6-fail result without a clear historical boundary. Fix those record inconsistencies before treating the UX baseline as authoritative. No app source changes were made as part of this review.

## Verdict

**NEEDS CHANGES**

- Mobile report’s 44 px PASS claim conflicts with its own listed 36 px measurements and PRD requirement.
- Current mobile status differs across `ui-redesign.md` / DoD versus `mobile-report.md`; historical versus current evidence is not consistently labeled.
- DoD short-form UI status names inspector/bottom-panel tabs that the IA doc says were removed.
- High-level descriptions should distinguish four bottom-bar items from the five-stage model.
- Always-mounted surfaces are a documented state-preservation choice, but performance/resource cost is not established by the cited evidence.
