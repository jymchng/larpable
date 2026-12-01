# Frontend architecture audit — UX implications

Scope: architectural findings only, limited to UX effects of the app shell, state ownership/navigation, responsive patterns, design tokens, duplication, performance, and persistence. This is a source-based review, not a usability study. References below point to source files and approximate line ranges; where ranges are approximate, search for the named symbol/comment because preceding edits can shift lines.

## Findings

### 1. Surface navigation preserves active work, but is session-only and does not update browser history

`App` initializes the current surface from `?surface=` once (`src/ui/App.tsx`, approximately lines 30–38 and 169–182). Navigation subsequently changes React state with `setSurface`; it does not push a history entry or rewrite the URL. The shell renders all five destinations and uses CSS to show the selected one (`src/ui/app-shell.tsx`, lines 52–71; `src/ui/globals.css`, around lines 335–360). This keeps chat, builds, and terminal state alive while a person visits another surface, but Back/Forward and copied URLs do not represent later in-session surface changes. Workspace stage follows the same read-once pattern: `?pane=` initializes stage, after which `Dashboard` owns stage state (`src/ui/App.tsx`, approximately lines 30–38; `src/ui/stage.ts`, `stageFromSearch` around lines 93–100; `src/ui/dashboard.tsx`, `stage` state near the top of the component).

**Caveat:** Direct links still work for the initial surface/stage; the limitation is that later navigation is not reflected in location/history.

### 2. Phone navigation is intentionally split across app surfaces and workspace stages

At narrow widths the desktop sidebar is hidden and the app-level switcher presents Home, Projects, Workspace, and Settings (`src/ui/app-shell.tsx`, around lines 44–50 and 81–115). Within Workspace, a separate bottom navigation, drawer, and Tools launcher expose Agent, Preview, Files, Terminal, Changes, Build output, and System Status (`src/ui/dashboard.tsx`, around lines 390–405 and 500–600; `src/ui/workspace-nav.tsx`; `src/ui/tools-menu.tsx`). System Status is not one of the four app-level switcher buttons; it is reachable through workspace status/tools and Settings paths. Thus the mobile UI avoids a compressed desktop layout, but some destinations require knowing which navigation layer contains them.

The responsive workspace selects one pane at a time below 1024 px using CSS keyed by `data-stage` (`src/ui/stage.ts`, breakpoint and stage vocabulary around lines 25–70; `src/ui/globals.css`, mobile stage rules around lines 154–181). This gives chat, preview, files, and terminal room to work, at the cost of simultaneous visual context. Files has its own primary stage; Changes and Build output live in Tools.

**Caveat:** This is an architectural discoverability tradeoff, not evidence that users fail to find these controls. The repository documents mobile acceptance checks, but this audit did not execute them or test on physical devices.

### 3. Mounted hidden surfaces protect continuity, with a potential background-work cost

`AppShell` receives already-rendered nodes and keeps each surface mounted; CSS hides non-selected surfaces (`src/ui/app-shell.tsx`, lines 5–10 and 52–71; `src/ui/globals.css`, surface visibility rules around lines 335–360). `Dashboard` likewise keeps panes mounted while stages and inspector visibility change, specifically to retain terminal, file-tree, and pane state (`src/ui/dashboard.tsx`, props/comments near lines 25–49 and pane rendering around lines 420–480). This supports uninterrupted streaming and retained scroll/state across navigation.

Mounting is not equivalent to eliminating all work: hidden components remain in the React tree. The discovery page has a dedicated scroll engine whose code includes hidden-document/unchanged-work guards (`src/ui/discovery/scroll-engine.ts`, `drive`/frame loop; `docs/design-language.md`, motion section around lines 72–82). The architectural choice is therefore a continuity/performance tradeoff, mitigated for at least the discovery animation by explicit loop behavior.

**Caveat:** No profiling of hidden surfaces or inactive subscriptions was performed here; do not infer a measured performance regression from the mounting pattern alone.

### 4. App preferences and project persistence have different storage guarantees

Workspace appearance/layout preferences—theme, sidebar collapse, preset, inspector tab/open state, and bottom panel—are validated and stored together under `larpable.preferences.v1` (`src/ui/preferences.ts`, interface/defaults around lines 32–64, parsing/serialization around lines 74–143). `App` loads them from localStorage and catches read/write failures, retaining in-memory session state if storage is unavailable (`src/ui/App.tsx`, preferences initialization/effect around lines 130–150). Theme is set before React paints via the inline boot script in `index.html` (script near the document head; its source string is `THEME_BOOT_SCRIPT` in `src/ui/preferences.ts`, near the end of the file), preventing a dark-to-light flash for returning light-theme users.

Projects use a separate store and depend on the machine workspace being available. `useProjects` waits for a booted environment, initializes the project manager/store, and exposes `persistent` so the UI can distinguish IndexedDB persistence from session-only storage (`src/ui/use-projects.ts`, comments and contract around lines 16–24 and 36–57; initialization around lines 84–98). This means a user’s app preferences and project data do not necessarily share the same durability guarantee.

**Caveat:** The hook documents the persistence distinction, but whether it is sufficiently prominent to users depends on the consuming project-list UI; this audit did not verify every rendered state or browser-storage failure scenario.

### 5. Semantic design tokens support cross-surface consistency; Home deliberately diverges in motion

`src/ui/globals.css` defines light/dark semantic color tokens, typography roles, radii, and shared easing values (`:root`/`.dark` around lines 19–90; `@theme inline` around lines 91–156). Its global styles include safe-area variables and reduced-motion handling (around lines 157–214 and 302–315). The design-language document explicitly distinguishes the cinematic discovery/Home surface from quiet workspace and utility surfaces (`docs/design-language.md`, lines 13–22), and explains the shared token system and motion approach (approximately lines 38–82).

The UX implication is a consistent semantic foundation without forcing the work area to inherit Home’s scroll choreography. The global reduced-motion CSS rule reduces CSS animation/transition duration, while discovery-specific JavaScript motion behavior is described separately in the design-language document; CSS alone should not be read as proof that every JS-driven motion path is disabled.

**Caveat:** Token existence and documented intent do not establish contrast compliance or visual consistency at every component call site. No visual or accessibility contrast audit was performed.

### 6. Shared ownership limits contradictory UI, while `App` is a substantial coordination point

The `App` component owns or wires environment, projects, chat/build/preview controllers, preferences, surface navigation, shared prompt draft, file selection/viewer, and status derivations (`src/ui/App.tsx`, imports and setup approximately lines 1–150; navigation and shared draft around lines 169–210; surface construction later in the file). `Dashboard` is deliberately presentational: it receives machine facts and pane content as props rather than owning environment/provider state (`src/ui/dashboard.tsx`, props/comments around lines 25–49 and component state near the top). Project lists are derived once in `App` and passed to Home, Projects, and sidebar (`src/ui/App.tsx`, sorted-project derivation and surface construction later in the file).

This supports a shared truth across surfaces and reduces duplicate project/status ownership. The tradeoff is that cross-cutting navigation or state changes converge on a large application coordinator, so changes there can affect many surfaces. This is a maintainability observation only insofar as it can influence UX consistency and future change risk; it is not itself a current user-facing defect.

**Caveat:** The audit did not measure component render counts or establish that the coordinator currently causes slow interactions.

### 7. Costly runtime assets are deferred; guest work remains a long user-visible operation

The performance document records the entry JavaScript at 487.90 kB (151.08 kB gzip), with the unkernel SDK loaded on boot and xterm loaded when the terminal opens (`docs/performance.md`, lines 14–32). It reports measured guest boot, installs, and builds taking seconds to minutes, including 143.8 seconds for a scaffolded React/TS production build and 44.6 seconds for the managed starter build (`docs/performance.md`, benchmark table around lines 34–52). A measured build responsiveness sample reports zero frame gaps over 250 ms and a 75 ms maximum task (`docs/performance.md`, lines 54–67).

Deferring the kernel and terminal avoids charging every visit for features the user may not invoke, while the responsiveness sample supports interaction remaining available during the measured build. The long guest operations still make progress feedback and cancellation important to perceived UX; the document also notes streamed output and cancellable execution (`docs/performance.md`, around lines 69–78).

**Caveat:** These are repository-reported measurements with named evidence sources and a particular environment/date; they are not a guarantee for other devices, browsers, networks, or projects. This audit did not rerun benchmarks.

## Synthesis

The architecture prioritizes continuity and shared truth: navigation hides rather than destroys active surfaces, mobile uses focused stages rather than squeezed desktop columns, preferences have explicit persistence, and semantic tokens unify the visual system. Material UX tradeoffs are session-only in-app navigation, split mobile navigation paths, and distinct durability boundaries for app preferences versus projects. Deferred runtime loading and measured worker responsiveness mitigate performance costs, but lengthy guest operations remain an inherent wait; no finding here asserts an unmeasured usability or performance failure.