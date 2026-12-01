# Source inventory — Larpable

**Scope/method:** Source-level inspection only; no application code edits. This is not a live-browser walkthrough: no viewport screenshots or runtime interactions were performed, so breakpoint behavior below is inferred from source and must not be mistaken for tested rendering. Main composition is `src/ui/App.tsx`; shell/layout in `src/ui/app-shell.tsx`, `dashboard.tsx`, and `globals.css`. Paths are repository-relative; line numbers refer to source snapshots inspected (use `nl -ba` to re-anchor if code changes).

## Routes and top-level surfaces

The app is a single-page React experience, not a route-per-screen application. `App` selects in-memory `SurfaceKind` initialized from `?surface=`; stage from `?pane=` and settings section from `?section=` are read once (`src/ui/App.tsx`, surface wiring around lines 60–80, 175–210). `AppShell` keeps surfaces mounted while selecting visibility, preserving ongoing work (see component comment in `App.tsx` lines 1–9 and shell construction near file end). Canonical surfaces:

| Surface | Entry points / content | Source |
|---|---|---|
| Home / landing | Prompt creation, readiness notice, discovery storytelling, template gallery, recent project cards | `src/ui/landing.tsx` (Landing; hero/stages/gallery/recent/closing), `src/ui/discovery/stages.tsx` |
| Projects | Search by name, grid/list toggle, open, rename/delete via cards; list rows only open | `src/ui/projects-page.tsx` (state/search/view and branches), `src/ui/project-card.tsx` |
| Workspace | Agent/chat, terminal, preview, files/change inspector, build output; mobile stages | `src/ui/dashboard.tsx` |
| Settings | General (theme/layout presets), AI provider settings, Preview configuration, Advanced/security, status link | `src/ui/settings-page.tsx`; forms in `src/ui/settings-panel.tsx` |
| System Status | Health, support, environment and machine controls/self-test | `src/ui/system-status.tsx`; mounted from `App.tsx` |

Sidebar order is Home, Projects, Workspace, Templates, Settings (`src/ui/app-sidebar.tsx`, `SIDEBAR_NAV`). Templates is a landing-page anchor, not a distinct surface; callbacks scroll and focus `#templates` (`App.tsx` navigateToTemplates and `landing.tsx` browseTemplates). System Status intentionally has no sidebar item; reachable via workspace status indicator/debug popover, drawer/tools row and Settings link. Command palette adds direct navigation commands.

## Navigation, menus and overlays

- **App sidebar** (`app-sidebar.tsx`): new project; five surface/anchor items; recent five projects; All projects; theme/help; collapse/expand (48px collapsed rail). Uses `<nav aria-label="Application">`, real buttons in DOM order, `aria-current="page"`, labels/tooltips on collapsed controls. Project entries open workspace. Availability may disable project/workspace destinations until Linux ready.
- **Mobile workspace bottom navigation** (`workspace-nav.tsx`): Agent, Preview, Files, Tools, pressed-button semantics, controls relationship; Preview can show an accessible ready dot. `dashboard.tsx` state selects stages; files also sets inspector tab; Tools resets launcher view. CSS hides nav at `lg` (`workspace-nav.tsx` comment/class; actual styling in globals.css).
- **Workspace drawer** (`workspace-drawer.tsx`): modal Sheet opened by hamburger. Workspace stages plus terminal, changes, build output; current project, New project, All projects; System Status, theme, Settings. Navigation closes drawer; `Sheet` centralizes focus/escape/backdrop (`components/sheet.tsx`).
- **Mobile overflow Sheet** in `dashboard.tsx`: settings, reload preview when available, theme. Rows are omitted when action unavailable. Theme toggle does not explicitly close sheet in its click callback.
- **Tools launcher** (`tools-menu.tsx`): Terminal, Changes, Build output, System Status, with count/verdict/health readouts. Changes/build open the existing inspector/build panes with back bar; terminal navigates to terminal stage. Same panes remain mounted.
- **Project card overflow menu** (`project-card.tsx`): Rename, Delete; pointer-down outside dismisses; rename opens inline form; delete opens inline confirmation. Menu semantics `role=menu/menuitem` exist; keyboard arrow-key menu handling is not evident in inspected source.
- **Debug popover** (`dashboard.tsx`, `components/popover.tsx`): environment/support summary, requirements, full Status link, version. Trigger exposes expanded/controls. Popover is nonmodal dialog with focus behavior implemented centrally.
- **Command palette** (`command-palette.tsx`): modal combobox, filtering, arrows/Enter/Escape, available commands omitted, backdrop dismissal, focus trap/background inert/focus restoration via `modal-layer.ts`; opened by global shortcut. Commands include create/home/projects/workspace/settings/AI/preview/status, layout toggles/presets/theme, files/changes/build/reload.
- **Toasts** (`components/toast.tsx` and `toast.ts`): app-wide transient notifications, dismissible; sources are coordinated in `App.tsx` through `useNotifications` and `useToast`.

## Forms, CRUD and workflows (source-defined)

- **PromptComposer**: landing prompt is shared with chat draft; submit creates a unique project, opens workspace and sends when ready, otherwise retains draft with notice (`App.tsx` createFromPrompt; `discovery/stages.tsx`/`prompt-composer.tsx`). Template creation creates project and places its brief in composer rather than auto-sending. Errors land in project state / visible surface.
- **Projects**: search trims/case-folds and filters name only; clear control appears with query; grid/list state. Grid cards open project, overflow rename, delete confirmation; list rows open only. Empty/no-match/unavailable/error states. Create button returns to Home. `App.tsx` owns create/open/rename/remove callbacks; newest-first shared ordering.
- **Settings**: theme and presets are pressed buttons; AI/provider fields and preview port/build-directory/mode controls in SettingsPanel; persistence hooks use browser storage. Settings section deep-link highlight is visual arrival cue, not automatic scroll/focus in source. Advanced explicitly calls out preview same-origin localStorage risk.
- **Workspace**: chat send/stop and unavailable/blocking states; terminal shell, tabs/clipboard/key support; preview address attach/reload/build/run; inspector file tree/select/refresh/read-only viewer and changes; build output/collapse; resizable split by pointer and keyboard; status page boot/retry/self-test/shutdown. `App.tsx` handles file-read errors, oversize/non-text states. See component source files named above plus `terminal-panel.tsx`, `preview-pane.tsx`, `file-explorer.tsx`, `change-explorer.tsx`, `bottom-panel.tsx`, `system-status.tsx`.

## Component inventory (major surfaces)

- Shell: `app-shell.tsx`, `app-sidebar.tsx`, `dashboard.tsx`, `workspace-nav.tsx`, `workspace-drawer.tsx`, `tools-menu.tsx`.
- Landing/discovery: `landing.tsx`, `discovery/stages.tsx`, `discovery/hooks.ts`, `template-gallery.tsx`, `prompt-composer.tsx`, `project-card.tsx`.
- Projects/settings/status: `projects-page.tsx`, `project-card.tsx`, `settings-page.tsx`, `settings-panel.tsx`, `system-status.tsx`, `workspace-status.tsx`, `status-bar-view.tsx`.
- Workspace: `chat-panel.tsx`, `terminal-panel.tsx`, `preview-pane.tsx`, `preview-chrome.tsx`, `preview-frame.tsx`, `file-explorer.tsx`, `inspector-panel.tsx`, `change-explorer.tsx`, `bottom-panel.tsx`.
- Shared interaction primitives: `components/button.tsx`, `icon-button.tsx`, `input.tsx`, `popover.tsx`, `sheet.tsx`, `tooltip.tsx`, `toast.tsx`, `status-dot.tsx`; `command-palette.tsx`, `modal-layer.ts`.
- Behavior state/controllers: `use-projects.ts`, `use-environment.ts`, `use-agent-chat.ts`, `use-build.ts`, `use-preview.ts`, `use-app-preview.ts`, `use-workspace-files.ts`, `use-shortcuts.ts`, `preferences.ts`, `mobile.ts`, `touch.ts`, `viewport.ts`.

## Accessibility implications from source

**Positive patterns:** semantic nav/main/sections/headings/lists; accessible names on icon-only controls; `aria-current`, `aria-pressed`, `aria-controls`, dialog labels/modal semantics; visible focus rings; focus-managed Sheet/Popover/Command Palette; modal palette traps focus and inerts background; escape handling and return focus; live polite environment summary; project errors `role=alert`, unavailable state `role=status`; decorative icons/images hidden; reduced-motion-aware landing scroll and focused anchor destination; split separator keyboard support and values; buttons rather than custom clickable divs; touch-size floor for tools/drawer rows.

**Review points (not runtime-verified):** Project card menu advertises menu roles, but source inspection did not find arrow-key roving/menu keyboard behavior; verify keyboard operation and focus after closing/edit/delete. Settings section query selects a highlight but not an explicit focus/scroll handoff; ensure deep link target is perceivable. Sidebar uses `aria-current="true"` on recent project buttons, not a page token; confirm intended semantics. Workspace nav `aria-controls` maps terminal to agent pane and Tools to inspector pane even though Tools also routes build/status/menu; verify relationships communicate intended destinations. Native `title` supplements appear in places; check for redundant announcements. Narrow viewport and keyboard interactions need real-browser checking, especially dense chat/terminal/preview controls, overflow sheets, project card action menu, and orientation.

## Responsive/layout expectations (source only; not tested)

Workspace uses measured visual viewport height (`use-app-height.ts`) to accommodate mobile keyboard; bottom bar is in flow with safe-area padding; drawer/sheets use safe areas; desktop split panes and inspector/bottom panel appear from `lg`, while mobile hides desktop extras and uses four-stage navigation (`dashboard.tsx`, `workspace-nav.tsx`, CSS `globals.css`). Projects/cards use 1-column default, 2 at `sm`, 3 at `lg`; settings/landing content is max-width constrained. **No 320x568, 375x812, 430x932, tablet, desktop, portrait/landscape, or keyboard browser captures were performed**; all listed responsive behavior remains to validate empirically.

## Test/source evidence and limits

The repository includes focused UI tests for app wiring, shell/sidebar, landing, projects page, settings, dashboard regions, mobile layout/stages, workspace nav/sheets, modal layer, command palette, popover and status (`tests/app-wiring.test.ts`, `app-sidebar.test.tsx`, `landing.test.tsx`, `projects-page.test.tsx`, `settings-page.test.tsx`, `mobile-layout.test.tsx`, `workspace-nav.test.tsx`, `workspace-sheet.test.tsx`, `modal-layer.test.tsx`, `command-palette.test.tsx`, `debug-popover.test.tsx`). This inventory does not execute those tests or establish actual browser rendering. No screenshot references are available from this source-only pass.
