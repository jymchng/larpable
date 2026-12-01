# UI information architecture

This document is the map of the IA remediation (the "UI/UX Information Architecture,
Duplication Elimination and Experience Refinement" PRD): what was duplicated, what each
fact's one owner now is, what was removed, what was deliberately kept, and where the
deviations are stated. It describes what exists in the build, not what was intended.

## The one-sentence rule

**One place to manage, one place to configure, one place to diagnose, one place to build,
one coherent workspace to create** — every category of information has one canonical
destination, every event is announced at most once, and every compact representation
derives from the same controller the canonical page reads.

## Surfaces

| Surface | What it is | File |
| --- | --- | --- |
| Home | The product's discovery experience: hero with the real composer, a pinned assembly stage, a features section, a drawn-pipeline stage, the template gallery, a curated recent-projects section with a hand-off to Projects, and a closing band (v0.3 overhaul — `docs/design-language.md`) | `src/ui/landing.tsx`, `src/ui/discovery/` |
| Projects | The canonical project directory: search, grid/list views, the manager's own open/rename/delete actions, empty and unavailable states | `src/ui/projects-page.tsx` |
| Workspace | The development experience: agent + preview + inspector + build panel; on a phone, a bottom navigation (Agent · Preview · Files · Tools), a hamburger drawer, bottom sheets and a Tools launcher screen | `src/ui/dashboard.tsx`, `src/ui/workspace-nav.tsx`, `src/ui/workspace-drawer.tsx`, `src/ui/tools-menu.tsx`, `src/ui/components/sheet.tsx` |
| Settings | The canonical settings experience: General, AI, Preview, Advanced, plus a link to System Status | `src/ui/settings-page.tsx` |
| System Status | The canonical diagnostics destination: overall verdict, the status-facts list rendered once, browser requirements, the Linux environment with its boot / self-test / shutdown controls | `src/ui/system-status.tsx` |

Templates is a view of Home (the landing page scrolled to the gallery), not a separate
surface. All surfaces stay mounted in `app-shell.tsx`; the visible one is chosen by CSS
keyed on `data-surface`, so navigation never drops a streaming reply, a build in flight,
the terminal or the conversation. `?surface=` names any of them; `?surface=settings`
accepts `&section=general|ai|preview|advanced` (`src/ui/surface.ts`).

## The duplication audit, and what happened to each finding

| # | Finding (before) | Disposition |
| --- | --- | --- |
| 1 | `StatusFacts` rendered three times: debug popover, inspector Diagnostics tab, bottom panel Diagnostics tab | **Consolidated.** One render, on System Status. The inspector and the bottom panel lost their Diagnostics tabs; the debug popover became a summary (environment sentence + support verdict + requirements) with an *Open System Status* link. |
| 2 | `EnvironmentPanel` (boot / self-test / shutdown + machine facts) rendered three times: debug popover, inspector Environment tab, Settings page | **Consolidated.** One render, on System Status. Machine facts left Settings (health is a fact, not a preference); the popover no longer embeds the machine card. |
| 3 | `SettingsPanel` (provider + preview) rendered twice: the workspace cog's popover and the Settings page | **Consolidated.** One implementation, on Settings. The cog is navigation now: it opens Settings with the AI section highlighted (`?surface=settings&section=ai`). |
| 4 | Project management spread over the landing cards (CRUD), the sidebar (open-only) and a `ProjectSwitcher` component that no surface mounted | **Consolidated.** Projects is the canonical directory (CRUD). The landing keeps a curated recent section (same cards, same store, same order) with a *View all projects* hand-off; the sidebar's recent rows are a navigation shortcut with an *All projects* link. The unused `ProjectSwitcher` was removed; its shared wording helpers moved to `src/ui/project-time.ts`. |
| 5 | The boot indicator and the workspace's lack of an overall verdict: the header answered "is the machine up?" while build/preview failures surfaced only in their own panes | **Merged.** One `WorkspaceStatusIndicator`: machine chrome (spinner, retry) while the machine is in motion — same testids as before, so the autoboot evidence stays valid — and a compact overall verdict chip (`Ready / Starting / Attention / Failed`) derived once by `overallHealth` (`src/ui/status-summary.ts`), which System Status's summary reads too. Clicking it opens System Status. |
| 6 | Build information had no history view; the manager kept `history()` but the panel showed only the last attempt | **Extended.** The bottom panel is the build's one home: live status, the manager's record, and the session's history (Level 2 of the build-information split). The preview never reproduces the log. |
| 7 | Project cards carried two permanent secondary actions each (rename, delete) | **Refined.** One overflow menu per card; the destructive flow keeps its two-press confirmation. Same testids, new address. |

Deliberately **kept** repetition (different levels of detail, not duplicates):

- The workspace's compact status chip and System Status's full page — summary vs. report.
- A toast announcing a build and the build panel's persistent record — news vs. state.
- The environment sentence in the debug popover and the `sr-only` live region — one for the
  eye, one for the screen reader, counted and asserted as exactly two.
- The preview's own error surface and the `preview` toast — the pane holds the state, the
  toast makes it visible from the other pane.

## State ownership

No new state machine owns something an existing controller already owns. The additions are
presentational or derived:

| State | Owner | Notes |
| --- | --- | --- |
| Project collection, active project, CRUD | `useProjects` / the project store | Every surface (Projects, Home, sidebar) reads the same sorted list |
| Which surface is on screen | `App` (`useState`), initial value from `?surface=` | Session state; all surfaces stay mounted |
| Settings section highlight | `App`, initial value from `?section=` | `null` when no link named one — the highlight is an arrival cue, not decoration |
| Overall health verdict | `overallHealth` (`src/ui/status-summary.ts`), pure | One derivation, two consumers (workspace chip, System Status summary) |
| Inspector tab (`files` / `changes`) | `preferences.ts` | Retired stored values (`environment` / `diagnostics`) read as `files` |
| Theme, sidebar, presets, panel visibility | `preferences.ts` | Unchanged owner, same storage key |
| Machine operations | The environment controller | Reached from System Status only |

## Mobile: the Tools stage

The phone's workspace switcher gained a third stage, **Tools** (`src/ui/stage.ts`): it
shows the inspector column (Files / Changes) and the build panel, which were desktop-only
before. The panes were mounted all along; the stage changes visibility with CSS
(`globals.css`, `[data-stage="tools"]`), so no file tree re-walks and no state rebuilds.
System Status is reached from the workspace's status chip, the same entry the desktop
uses. The terminal keeps its home in the Agent pane — moving a live pty between DOM
parents would tear the session down — which is a stated deviation, not an oversight.

## Deliberate deviations from the remediation PRD

1. **The terminal stays in the chat pane** (also §10 of the first UI PRD). The PRD itself
   rules out moving a live PTY for visual symmetry; the Tools stage therefore links to the
   Agent stage rather than hosting a second terminal surface.
2. **Project cards do not show a build-state badge.** The PRD lists "last known build
   state" as card metadata, but project metadata (`ProjectMetadata`) carries no build
   record and fabricating one would break the honesty rule. The card shows what the store
   actually keeps: name, template/framework, file count, last-modified time.
3. **No captured project thumbnails.** The preferred order in the PRD ends at "a
   deliberate gradient/initial placeholder" when no capture mechanism exists; this build
   has no screenshot service, so the honest placeholder is the only tier, stated here.
4. **Templates is not a standalone surface.** It is the gallery on Home with its own
   sidebar entry and command; a second surface would have meant a second template
   renderer, which is the duplication this remediation deletes.

## v0.4 additions to this map (the workspace overhaul)

The workspace's mobile experience was rebuilt around one primary surface at a time:

- **Bottom navigation** (`src/ui/workspace-nav.tsx`): Agent · Preview · Files · Tools.
  Files was promoted out of Tools (a two-tap destination for the most-visited reference
  surface); the terminal became its own stage — reached from Tools and the drawer,
  because a fifth bar slot would narrow every row for a burst destination.
- **Hamburger drawer** (`src/ui/workspace-drawer.tsx`): the full destination map plus
  project context (current project, new project, all projects) and app controls. One
  vocabulary with the bar — same stage names, same icons, same verb.
- **Project selector** (`src/ui/project-selector.tsx`): the header names the current
  project and switches without leaving; a popover at tablet widths and up, a bottom
  sheet below. CRUD stays on Projects (destructive actions in a quick-switcher are how
  the wrong row loses a project).
- **Bottom sheets** (`src/ui/components/sheet.tsx`): one primitive for the drawer, the
  overflow sheet and the project sheet — modal dialog semantics, focus management,
  safe areas, portal past the shell's clipping.
- **Tools launcher** (`src/ui/tools-menu.tsx`): named, described rows with their facts
  (change count, build verdict, health dot), opening the same mounted panes the desktop
  uses.
- **The split, measured honestly** (`globals.css`): with the inspector column open, the
  agent pane's basis is the same share of the room the columns *leave* — at 1024 px the
  old percentage-of-everything left the preview a ~150 px strip.

The duplication rule is unchanged and extended: the Tools launcher's counts are
derivations of the same facts the panes render, and the drawer's rows are the same
destinations the bar carries — not copies with a second implementation.

## v0.3 additions to this map

The Scrolltide overhaul (`docs/design-language.md`, `prds/03-scrolltide-overhaul-prd.md`)
keeps every destination and owner above and changes the skin and the Home surface:

- Home's narrative sections (the pinned stages, the features, the closing band) are
  decorative around the same functional contract: the same composer, gallery, cards
  and testids; nothing gained a second manager or a second renderer.
- The stage layers are `aria-hidden` DOM drawn from the design tokens — no screenshots,
  no placeholder media, no duplicated facts.
- The "Browse templates" sidebar entry and command target `id="templates"` on Home
  (the pre-overhaul code targeted an id no element carried, so the scroll was a
  silent no-op — fixed as part of the overhaul).

## URL and history (documented current behaviour, audit PRD §6 P2)

The audit asked for a decision: either document what the app does today or define new
back/forward semantics before implementing any. This is the documentation of **current
behaviour**, verified against `src/ui/surface.ts`, `src/ui/stage.ts` and `src/ui/App.tsx`:

- **Inbound: deep links are real.** `?surface=` (landing/projects/workspace/settings/status),
  `?section=` (a Settings section) and `?pane=` (a workspace stage) are read once at load
  (`surfaceFromSearch`, `settingsSectionFromSearch`, `stageFromSearch`) and fall back to
  defaults on unrecognised values. A shared Settings link or a bookmarked workspace stage
  opens exactly there (`tests/surface.test.ts`, `tests/settings-page.test.tsx`).
- **Outbound: in-app navigation does not write the URL.** `setSurface` and the stage
  switchers change the shell's `data-surface` attribute and the workspace's stage state
  directly; there is no `history.pushState`/`replaceState` in the app's own code (the only
  pushState in the tree belongs to the *previewed project's* iframe document —
  `src/preview-browser.ts`, a different document). Back/Forward therefore behave as the
  browser treats them: one app entry, the deep link re-applied.

Why this is the recorded state rather than a change: the shell keeps every surface mounted
so live work (streams, builds, PTYs) survives navigation, and a history entry per surface
change would make Back *unmount work the user did not ask to leave* — the exact continuity
the architecture exists to protect. Changing that requires the lifecycle evidence the audit
itself defers to separate validation work (§6 P2's architecture row), so the honest state
is: deep links work, in-session navigation does not touch the URL, and this sentence is
the contract until a decision with evidence replaces it.

## Acceptance criteria coverage (evidence index)

| Criterion | Evidence |
| --- | --- |
| One canonical Projects destination; shared store; consistent order | `tests/projects-page.test.tsx`, `tests/landing.test.tsx`, `tests/app-sidebar.test.tsx`, `tests/project-time.test.ts` |
| One Settings destination; cog navigates; deep-linked sections | `tests/settings-page.test.tsx`, `tests/app.test.tsx` (cog is navigation, no `settings-region` popover), `tests/surface.test.ts` |
| One System Status destination; facts render once; controls reachable | `tests/system-status.test.tsx`, `tests/debug-popover.test.tsx` (facts absent from the workspace), `tests/inspector-panel.test.tsx` (two tabs), `tests/bottom-panel.test.tsx` (no diagnostics tab) |
| Overall verdict derived once; machine chrome subsumed | `tests/app.test.tsx` (indicator describe incl. `overallHealth`), `tests/autoboot.test.ts` (rules live in `autoboot.ts`, rendered by `workspace-status.tsx`) |
| Notifications: one event, one toast; persistent state stays | `tests/notifications.test.ts`, `tests/notification-dedup.test.tsx`, matrix in `docs/toast.md` |
| Mobile Tools stage; switcher targets; stylesheet rules | `tests/mobile-stage.test.ts`, `tests/mobile-layout.test.tsx`, `tests/mobile-docs.test.ts` |
| Build history in one place | `tests/bottom-panel.test.tsx` (history from the manager's records) |
| Preferences migration (retired tabs) | `tests/preferences.test.ts` |
| Quality gates | `bun run typecheck` clean; `bun run test` — 111 files, 1,480 tests passed; `bun run build` succeeds |
