# The UI transformation

The redesign that lands with this document reorganises Larpable into the three surfaces
the UI PRD (`prds/02-ui-transformation-prd.md`) asks for — a landing page, a project
workspace and a settings page — without replacing any of the execution architecture the
first PRD built. This document is the map: what each surface is, who owns each piece of
state, what was deliberately not done, and what the acceptance evidence actually says.

## Surfaces, and why they all stay mounted

The application shell (`src/ui/app-shell.tsx`) renders the sidebar and three content
panes. Every pane is always mounted; the visible one is chosen by CSS, keyed on the
shell's `data-surface` attribute (`globals.css`), exactly the mechanism the phone's
stage switcher already used for its two panes. The consequence is the property §7.8
demands — switching surfaces never drops a streaming reply, a build in flight, the
terminal session or the conversation — because the elements that hold that state are
the same elements before and after the switch.

| Surface | What it is | File |
| --- | --- | --- |
| Landing | Welcome heading, the hero prompt composer, suggested prompts, the template gallery, recent project cards | `src/ui/landing.tsx` |
| Workspace | The existing `Dashboard` (chat + preview + terminal), now with the inspector column, the bottom panel, layout presets and an inspector toggle in the header | `src/ui/dashboard.tsx` |
| Settings | General (theme, layout), the provider panel, the preview fields, the environment body, and the advanced/security note | `src/ui/settings-page.tsx` |

A `?surface=workspace` deep link opens a surface directly (`src/ui/surface.ts`); the
workspace's own `?pane=` deep link still works underneath it.

## State ownership

No new state machine owns something an existing controller already owns. The additions:

| State | Owner | Persisted |
| --- | --- | --- |
| Theme, sidebar collapsed, layout preset, inspector tab and visibility, bottom panel | `src/ui/preferences.ts` via `usePreferences` wiring in `App` | Yes — `larpable.preferences.v1`, validated field-by-field on read |
| Which surface is on screen | `App` (`useState`), initial value from the URL | Session only; the workspace is one surface away |
| The shared prompt draft | `App`, passed into the landing composer and the chat panel (both render the same text; §12.3's flow) | No |
| The workspace listing, its diff-driven change log, file reads | `src/ui/use-workspace-files.ts` — walks the guest through `ExecutionEnvironment.listFiles`, diffs each poll, reads at call time | No (it is a view of the machine) |
| The selected file and its viewer content | `App` (selection + strict-decode read) | No |

The theme is applied before React mounts: `index.html` runs a two-line script that
reads the same storage key and toggles `.dark`, so a light-theme user never sees a dark
flash (`tests/preferences.test.ts` asserts the script and the key stay in step).

## New modules

Vocabulary and pure logic (each with its own test file):

- `surface.ts`, `preferences.ts`, `templates.ts`, `suggestions.ts`,
  `workspace-presets.ts`, `project-naming.ts`, `agent-activity.ts`, `files-tree.ts`,
  `markdown.ts` (a data-only parser; `markdown-view.tsx` renders it as React elements —
  there is no HTML sink anywhere in the chat pipeline, per §13.3).

Components: `app-shell.tsx`, `app-sidebar.tsx`, `landing.tsx`, `prompt-composer.tsx`,
`template-gallery.tsx`, `project-card.tsx`, `file-explorer.tsx` (with the read-only
viewer), `change-explorer.tsx`, `inspector-panel.tsx`, `bottom-panel.tsx`,
`settings-page.tsx`, `command-palette.tsx`, `use-shortcuts.ts`.

The templates are data-driven and every entry names a framework `src/runtime/scaffold.ts`
can actually write — a card that scaffolds a broken project would be worse than no card.

## Deliberate deviations from the UI PRD

1. **The terminal keeps its home in the chat pane** instead of moving into a
   workspace-wide bottom panel (§10.1). The terminal is a live pty session; moving it
   between DOM parents on a preset change would tear the session down, and the pane's
   current integration is tested end to end. The bottom panel carries the two views that
   had no dedicated home — the build's own record (§10.3) and the environment facts
   (§10.4) — which is what made them discoverable without duplicating the terminal.
2. **The inspector is desktop-only** (hidden below `lg` by the same media-query
   mechanism as the stage switcher). A phone's workspace is two panes and a switcher;
   files, changes and diagnostics wait for a wider window. The PRD's mobile section
   asks for chat/preview/files switching on mobile; this build ships chat/preview and
   leaves the mobile files view as future work, stated here rather than shipped half.
3. **No attachment button on the composer** (§4.3's honesty clause): the agent cannot
   process attachments, so the composer does not advertise them.
4. **Preview element selection** (§8.5) is untouched — the PRD itself gates it behind a
   feasibility assessment.

## Acceptance evidence, recorded honestly

Run on this tree (Chromium 143 via `playwright-core`, Debian guest):

- `bun run typecheck` — clean. `bun run test` — **104 files, 1,475 tests passed**
  (1362 of them the pre-existing suite, unchanged and green). `bun run build` —
  production build succeeds.
- `bun run acceptance:ui` — **PASS, 27/27** (`docs/evidence/ui-acceptance.txt`): the
  landing surface, surface navigation, the §13 flow prompt → tool activity → build →
  preview, frame-gap sampling during the build (16,721 frames, max gap 67 ms).
- `bun run acceptance:preview` — **PASSED (19 checks)** (`docs/preview-browser-report.md`).
- `bun run acceptance:mobile` — **40 checks passed, 6 failed** (`docs/mobile-report.md`).
  The failures decompose into two known classes, stated here rather than hidden:
  1. *Transient toast over secondary chrome.* The machine's own boot toast floats over
     the header's second row (debug, inspector, settings toggles) for its few seconds of
     life; the audit samples in that window. The primary navigation (the surface
     switcher) is deliberately kept clear — the toast stack drops below it on phones.
     Any fixed placement collides with some phone chrome; reserving space (inline
     banners) is the structural fix and is future work.
  2. *Disabled controls in the hit-probe.* The audit's `elementFromPoint` check reports
     a disabled button as "covered" because disabled controls are `pointer-events: none`
     by design (the shared button variant) and the browser returns their parent instead.
     A disabled control is not an interactive target; the same controls measure 36 px
     with a 44 px hit area when enabled. Two real fixes did land from this audit: the
     2 px horizontal overflow the surface switcher introduced, and the terminal tab's
     close control, which was 20 px — below the 24 px inline floor it claims.
- The guest suite (`bun run test:guest`) remains gated behind `LARPABLE_GUEST_TESTS=1`
  and is unchanged by this work.

## What is not in this build

Element selection in the preview (§8.5), mobile file browsing, attachment support, and
reserved toast space on phones are the four items this build does not ship. Everything
else the UI PRD's §23 acceptance list names is either implemented and evidenced above or
was already evidenced before the transformation and is unchanged.
