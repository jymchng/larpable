# Larpable product UX / information architecture audit

Scope: product-level onboarding, navigation, feature discovery, mental model, and duplicated/consolidated concepts. Read `README.md`, `docs/ui-information-architecture.md`, `docs/ui-redesign.md`, and implementation surfaces. This is a static source review; no live-browser usability test was performed.

## Findings

### 1. First-run route puts the primary action before prerequisites, with an indirect recovery path
**Severity: High | Confidence: High**

The README promises the landing composer is the entry point (README.md:54–57); `surface.ts` confirms landing is the fresh-page default (src/ui/surface.ts:48–50). Yet the action has prerequisites: `chatProblem` says users must boot Linux and/or configure a provider (src/ui/availability.ts:35–47), while the composer disables submit and changes the placeholder to “Not available yet” when disabled (src/ui/prompt-composer.tsx:34–37, 138–156). The landing's empty-project copy instead invites “Describe a website above” without explaining the prerequisite (src/ui/landing.tsx:185–194). Machine controls live on System Status, reached indirectly via workspace status chip or Settings, not the sidebar (docs/ui-information-architecture.md:35–39; src/ui/app-sidebar.tsx:94–96).

**Impact:** a new user can land on the advertised create flow but find it unavailable, with the path to make it work split across a disabled control and a technical status destination. First-run success depends on discovering boot/provider configuration before the product's core promise works.

**Recommendation:** give first-run state an explicit, actionable setup step in the Home composer context (e.g. “Boot Linux environment” and provider setup link, each deep-linked to the relevant canonical destination). Make the reason visible inline rather than only as a tooltip on the send button; maintain the single canonical owner for machine operations/settings.

### 2. Home's long discovery narrative delays the functional template/recent-project choices
**Severity: Medium | Confidence: High**

Home renders hero, AssemblyStage, FeatureSection, PipelineStage before templates and recent projects (src/ui/landing.tsx:118–155, 162–220). The redesign explicitly frames this as a scroll-driven story with pinned stages (docs/ui-redesign.md:123–137; src/ui/landing.tsx:5–10). “Browse templates” is therefore a jump link to the gallery, not a separate destination (src/ui/app-sidebar.tsx:61–62, 69–70; src/ui/landing.tsx:135–155). There is no evidence in this audit of a persistent in-page contents/skip affordance from the top; the sidebar/command palette are the documented shortcuts.

**Impact:** the aspirational visual narrative competes with task discovery, particularly for users who want to start from a template or reopen work. “Browse templates” helps experienced users, but a first-time visitor may not infer the long page's structure or that templates are lower down.

**Recommendation:** add visible “Start from a template” / “Open projects” shortcuts in the hero, or a clear section-jump row; consider reducing pinned narrative before functional content. Validate with first-run task testing and track time-to-template / first successful project.

### 3. Top-level navigation vocabulary mixes destinations and an in-page mode
**Severity: Medium | Confidence: High**

The sidebar order is Home, Projects, Workspace, Templates, Settings (src/ui/app-sidebar.tsx:56–63), but Templates is not a surface and means scrolling Home to `#templates` (src/ui/app-sidebar.tsx:69–70; src/ui/surface.ts:4–8). IA docs explicitly say it is a Home view, retained as its own sidebar entry (docs/ui-information-architecture.md:25–29, 89–91). Current-surface semantics are only set for actual surface equality (src/ui/app-sidebar.tsx:164–175), and the code comment says the Templates entry does not make Home `aria-current` (lines 165–168). Thus the navigation presents peer destinations while one is actually an anchor action, and it has no selected/current state in the semantic sense.

**Impact:** users may expect Templates to be a separate browsable area and may lose orientation after it scrolls Home. This is a mild conceptual and accessibility mismatch, not a broken link; the target was fixed and is real (docs/ui-information-architecture.md:132–134).

**Recommendation:** distinguish the action visually/structurally (e.g. Home sub-link “Templates” or a clearly labeled section shortcut), and expose an appropriate current location/section state after navigation. Alternatively make the Templates gallery a real destination only if that can be achieved without creating a second renderer.

### 4. “Build” and “Tools” concepts overlap across desktop/mobile, raising discoverability ambiguity
**Severity: Low | Confidence: Medium**

The desktop workspace has a bottom panel whose canonical content is Build and a separate inspector (README.md:59–65; docs/ui-information-architecture.md:40). Mobile adds a Tools stage, a launcher, and separate Build output row; Terminal also moves to a terminal stage (docs/ui-information-architecture.md:95–113; src/ui/tools-menu.tsx:4–26, 71–114). The documentation calls Tools “secondary capabilities” while exposing System Status there too (src/ui/tools-menu.tsx:4–26), and mobile navigation labels the stage “Tools” rather than “Build” or “More.”

**Impact:** the term Tools is a catch-all rather than a user task/category; users may not know whether build output is a tool, a workspace panel, or a separate stage. The launcher descriptions and facts mitigate this, so severity is low.

**Recommendation:** user-test the “Tools” label against “More” / “Workspace tools”; keep the launcher task-oriented and ensure the desktop and mobile labels describe the same destinations consistently. Retain one underlying build destination.

## Positive IA evidence / successful consolidation

- Project management now has a canonical Projects directory; Home retains curated recent cards and the sidebar a five-row shortcut, both handing off to Projects (docs/ui-information-architecture.md:35–38; src/ui/app-sidebar.tsx:19–22, 200–245; src/ui/landing.tsx:157–183). This is a coherent summary-versus-directory distinction, though Home still exposes rename/delete actions in its cards (landing.tsx:197–209), so users can manage items there as well as in Projects.
- Provider/preview settings and environment/diagnostics copies were consolidated; the cog navigates to Settings and machine controls/facts have one System Status home (docs/ui-information-architecture.md:35–40; src/ui/settings-page.tsx:16–23, 195–200). Section deep links provide useful arrival context (settings-page.tsx:20–23; src/ui/surface.ts:76–108).
- The README accurately explains the product contract, local-browser execution, major surfaces, layout, and shortcuts (README.md:3–10, 52–74). The Home template copy is unusually clear that templates scaffold a real project and hand a prompt to the composer rather than auto-running it (src/ui/landing.tsx:145–152).
- Keeping surfaces mounted preserves active work during navigation, but the fact is implementation-oriented rather than a user-facing mental-model aid (README.md:71; docs/ui-information-architecture.md:25–29).

## Unresolved questions / limits

1. Is boot/provider setup intentionally required before users can create a project, or should project creation/scaffolding be available before the agent can run? This changes the ideal first-run sequence.
2. How often do first-time users scroll to templates/recent projects versus use sidebar/command shortcuts? Static source cannot establish whether the long Home story is an actual discoverability problem.
3. What analytics or moderated usability evidence exists for understanding “Workspace,” “System Status,” and “Tools”? No usability evidence was in the requested files.
4. The project-summary duplication is consciously constrained, but Home cards include CRUD despite the sidebar's navigation-only policy. Confirm whether management actions on Home are a deliberate exception or a remaining inconsistency.

## Synthesis

Larpable has a thoughtful canonical-owner IA and documented rationale for consolidation, with a clear creation-first product story. The main product risk is that its first-run promise (describe and create) is gated by Linux/provider setup whose recovery path is not surfaced as a primary onboarding flow; secondarily, a long decorative Home narrative and a Templates nav item that behaves as an anchor blur task discovery and location. Preserve canonical settings/status/project ownership while making prerequisites and functional shortcuts explicit, then validate terminology and discovery through first-run usability tests.

## Cross-review addendum: verify onboarding and Home-discovery concerns

This addendum verifies the two concerns against current source. It narrows the original first-run claim: Linux readiness blocks project creation, but provider configuration does not block creating a project once Linux is ready; provider readiness blocks agent execution, with the prompt retained for later.

### Prerequisites: proven behavior vs. UX inference

**Proven by source:** `App` passes `projectsUnavailable={!machineReady}` to Home (src/ui/App.tsx:530–546); `DiscoveryHero` passes that flag to the composer and suggested-prompt controls (src/ui/discovery/stages.tsx:100–108, 620–648). Thus before Linux is ready, the primary prompt and suggestions are disabled. The Home recent-projects section also says “Available when Linux is ready” (src/ui/landing.tsx:172–174), and the Projects page explains that projects live in the guest filesystem (src/ui/projects-page.tsx:157–165). The creation callback itself creates a project and, if chat is blocked, stores the prompt and switches to Workspace with a toast: “Project created. The agent starts as soon as Linux is ready — press send in the chat to begin” (src/ui/App.tsx:334–358). However, the callback is only reachable when Home's composer is enabled; its `projects.create` prerequisite is also reflected by the machine-readiness gating above.

Once Linux is ready, project creation is not gated on provider readiness in this callback. It checks `chat.blocked`/`chat.problem`; if blocked, it still creates the project, retains the prompt, and announces the wait (src/ui/App.tsx:339–355). `chatProblem` confirms provider validation is evaluated only after machine status is ready (src/ui/availability.ts:40–48). Therefore “Linux boot/provider setup both block project creation” would be inaccurate. **Linux blocks the current creation entry; missing provider blocks agent execution, not project creation after Linux is ready.**

**UX inference, not proven usability outcome:** a fresh user who finds Home before Linux is ready cannot use its core prompt/templates creation actions. The source establishes disabled controls, but does not establish how often this happens, whether auto-boot is already underway, or whether the visible environment note/status toast makes the wait and recovery path obvious. The boot control is canonically on System Status (src/ui/App.tsx:567–593); this file does not establish the precise first-run screen interaction or timing. Retain the finding as an onboarding-risk hypothesis, not a confirmed user failure. Recommendation remains to make the wait/recovery action explicit at the disabled Home controls and verify through interaction testing.

### Home narrative and task discovery: proven layout vs. hypothesis

**Proven by source:** Home order is hero/composer, assembly stage, features, pipeline, then template gallery, recent projects, and closing band (src/ui/landing.tsx:118–155, 162–220). The hero has an explicit “Scroll — the studio assembles” cue (src/ui/discovery/stages.tsx:120–124), suggested prompt buttons are adjacent to the composer (stages.tsx:120–124, 633–648), and Templates navigation/command targets the real `#templates` section (src/ui/landing.tsx:135–155; docs/ui-information-architecture.md:132–134). So functional choices are not wholly hidden: prompt suggestions appear at the top and the template shortcut exists.

**UX inference, not proven usability outcome:** the source ordering means the gallery/recent projects occur after the narrative sections, and those sections require scrolling unless a shortcut is used. Whether this delays choice materially depends on user behavior and viewport/scroll interaction; this static review did not run browser interaction or usability testing. Refine the original recommendation from “the long narrative delays choices” to “the narrative precedes gallery/recent content, which may delay discovery for users who do not notice/use the Templates shortcut.” Validate with first-run tasks and time-to-template/open-project rather than treating harm as established.
