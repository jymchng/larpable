# IA remediation — completion report

The implementation report the remediation PRD (§22.8) asks for. Companion documents:
`docs/ui-information-architecture.md` (the IA map and audit), `docs/toast.md` (the
notification ownership matrix), `docs/mobile.md` (the Tools stage), `CHANGELOG.md` (the
0.2.0 entry).

## Summary of duplicated information eliminated

1. **Status facts (3 renderings → 1).** `StatusFacts` rendered in the debug popover, the
   inspector's Diagnostics tab and the bottom panel's Diagnostics tab. One render remains,
   on System Status. The popover keeps a summary (environment sentence, support verdict,
   requirements) and an *Open System Status* link; the inspector and the bottom panel lost
   their diagnostics tabs entirely.
2. **Environment card (3 renderings → 1).** `EnvironmentPanel` (boot / self-test /
   shutdown + machine facts) rendered in the debug popover, the inspector's Environment
   tab and the Settings page. One render remains, on System Status. Settings no longer
   presents machine facts as preferences; it links to System Status instead.
3. **Settings forms (2 renderings → 1).** The workspace cog's popover rendered the same
   provider/preview forms the Settings page renders. The cog now navigates to
   Settings (AI section highlighted); one form remains.
4. **Project management (3 surfaces → 1 canonical + 2 shortcuts).** The landing cards, the
   sidebar rows and an unmounted `ProjectSwitcher` each represented the project
   collection. Projects is now the canonical directory (search, grid/list, CRUD); the
   landing keeps a curated recent section using the same cards, store and order; the
   sidebar rows are open-only shortcuts with an *All projects* hand-off. The dead
   `ProjectSwitcher` was removed (`relativeTime` / `describeProjectStatus` moved to
   `src/ui/project-time.ts`).
5. **Status signalling (machine-only → one verdict).** The header's boot indicator and
   System Status's summary are one component (`workspace-status.tsx`) over one pure
   derivation (`overallHealth`), so build/preview/Netlify failures now colour the
   workspace chip too, and clicking it always opens the same page.
6. **One toast per event.** Project deletion now announces itself once
   (`project-deleted`); the ownership matrix in `docs/toast.md` records, event by event,
   which announcements are toasts and which are persistent state.

## New information architecture

Home · Projects · Templates (a view of Home) · Workspace · Settings · System Status —
all mounted, CSS-selected via `data-surface`; `?surface=` and `?surface=settings&section=…`
deep links; the phone gains a third workspace stage (Tools) exposing Files, Changes and
build output. Details: `docs/ui-information-architecture.md`.

## Components changed

`src/ui/App.tsx` (wiring: new surfaces, cog/status navigation, project toasts, commands),
`dashboard.tsx` (one status chip, cog → navigation, summary popover, always-mounted
inspector/build panel with visibility classes), `app-shell.tsx` (Projects/Status panes,
four-tab phone switcher), `app-sidebar.tsx` (Projects nav, All-projects link),
`settings-page.tsx` (canonical sections, deep-link ids, System Status link, no machine
facts), `inspector-panel.tsx` (two tabs), `bottom-panel.tsx` (build-only + history),
`landing.tsx` (view-all hand-off), `project-card.tsx` (overflow menu, active marker),
`stage.ts`/`stage-switcher.tsx` (Tools stage), `preferences.ts` (retired-tab migration),
`surface.ts` (five surfaces + settings sections), `notifications.ts` (matrix doc source),
`globals.css` (surface + tools-stage rules), `command-palette.tsx` consumers in `App.tsx`.

## Components removed or consolidated

- **Removed:** `src/ui/boot-indicator.tsx` (subsumed by the workspace status chip);
  `src/ui/project-switcher.tsx` + `tests/project-switcher.test.tsx` (dead component; its
  helpers and their tests live on as `src/ui/project-time.ts` + `tests/project-time.test.ts`).
- **Consolidated (surfaces deleted):** inspector Environment/Diagnostics tabs; bottom-panel
  Diagnostics tab; the workspace cog's settings popover; the Settings page's Environment
  section.

## New components introduced

`src/ui/projects-page.tsx`, `src/ui/system-status.tsx`, `src/ui/workspace-status.tsx`,
`src/ui/status-summary.ts` (pure), `src/ui/project-time.ts` (extracted helpers).

## Test results

- `bun run typecheck` — clean (two tsconfig projects).
- `bun run test` — **106 files, 1,480 tests passed** (8 skipped: the guest suite, gated by
  `LARPABLE_GUEST_TESTS=1`). New suites: `system-status`, `projects-page`, `project-time`,
  plus `overallHealth` and the workspace status indicator cases in `app.test.tsx`, the
  settings-section deep-link cases, the legacy-tab migration case in `preferences.test.ts`,
  and the Tools-stage cases in `mobile-stage.test.ts` / `mobile-layout.test.tsx`.
- `bun run build` — production build succeeds; `__APP_VERSION__` embeds 0.2.0.
- Acceptance scripts were updated to the new destinations (`scripts/lib/boot.ts` reaches
  the machine controls via System Status; `ui-acceptance.ts` reads the status facts and
  settings on their canonical surfaces) but were **not executed in this environment** —
  they require a real Chromium and a full Linux guest boot; the recorded evidence in
  `docs/evidence/` predates this change and is labelled as such below.

## Known limitations and outstanding deviations

1. **Acceptance evidence is static.** `bun run acceptance:ui / preview / mobile / debug /
   autoboot` need a browser with the full guest; they were updated but not re-run here.
   The recorded reports under `docs/evidence/` and `docs/*-report.md` describe the
   pre-remediation build. Before/after screenshots are therefore pending a real-browser
   run of the updated scripts.
2. **Mobile toast overlap** (transient toast over secondary chrome for its few seconds of
   life) remains as documented in `docs/ui-redesign.md`; the structural fix (reserved
   space / inline region) is still future work, unchanged by this remediation.
3. **Project cards carry no build-state badge and no captured thumbnails** — project
   metadata holds no build record and the app has no screenshot service; fabricating
   either would break the honesty rule. Stated in the IA document's deviations.
4. **The terminal stays in the Agent pane** on mobile; the Tools stage links there rather
   than hosting a second PTY surface (the PRD's own rule against moving a live session).
