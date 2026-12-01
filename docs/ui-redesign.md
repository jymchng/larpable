# The UI transformation

The redesign that lands with this document reorganises Larpable into the surfaces the UI
PRD (`prds/02-ui-transformation-prd.md`) asks for — a landing page, a project workspace
and a settings page — without replacing any of the execution architecture the first PRD
built. The IA remediation that followed (see **docs/ui-information-architecture.md** for
its own map) extended the shell to five surfaces — Home, **Projects**, Workspace,
Settings and **System Status** — and deleted the duplicated diagnostics, settings and
environment surfaces this document still describes below. This document is the map: what
each surface is, who owns each piece of state, what was deliberately not done, and what
the acceptance evidence actually says.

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
| Home | Welcome heading, the hero prompt composer, suggested prompts, the template gallery, recent project cards (curated, with a hand-off to Projects) | `src/ui/landing.tsx` |
| Projects | The canonical project directory: search, grid/list views, the manager's open/rename/delete actions | `src/ui/projects-page.tsx` |
| Workspace | The existing `Dashboard` (chat + preview + terminal), now with the inspector column (Files / Changes), the build-only bottom panel, layout presets, one status chip and an inspector toggle in the header | `src/ui/dashboard.tsx` |
| Settings | General (theme, layout), the AI provider panel, the preview fields, and the advanced/security note — plus a link to System Status, where the machine's facts moved | `src/ui/settings-page.tsx` |
| System Status | The canonical diagnostics destination: overall verdict, the status facts rendered once, browser requirements, and the machine's boot / self-test / shutdown controls | `src/ui/system-status.tsx` |

A `?surface=workspace` deep link opens a surface directly (`src/ui/surface.ts`); Settings
accepts `&section=ai` and friends for the deep links the workspace cog produces; the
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
   current integration is tested end to end. The bottom panel carries the build's own
   record and its session history — and, since the IA remediation, *only* that: the
   diagnostics tab it briefly had moved to System Status with the rest of the copies.
2. **The inspector is desktop-kept, mobile-shown on the Tools stage** (hidden below `lg`
   by the same media-query mechanism as the stage switcher, except on the phone's Tools
   stage, which shows the Files / Changes column and the build panel). The IA
   remediation's third stage closes the gap this deviation used to state: files,
   changes and build output are reachable on a phone without a second rendering of
   them. System Status is reached from the workspace's status chip on either device.
3. **No attachment or voice controls on the composer** (§4.3's honesty clause): the agent
   cannot process attachments, and no voice-input runtime is wired, so neither capability is
   advertised. Prompts are text-only; there is no file upload, microphone capture, speech
   recognition, or voice transcription in this build.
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

## The v0.3 overhaul (Scrolltide) — what changed on top

The complete product overhaul (`prds/03-scrolltide-overhaul-prd.md`, reference
**docs/design-language.md**) re-skins every surface and rebuilds Home as a
scroll-driven discovery experience, with the IA of this document and of the remediation
left structurally intact:

- **Home is the product's discovery page.** A hero with the real composer, a pinned
  assembly stage (the workspace composing itself, drawn from the design tokens), a
  quiet features section, a pinned drawn-pipeline stage, the functional templates and
  recent-projects sections, and a closing band with the fitted wordmark. The scroll
  engine, its rules and its checkpoint verification are documented in
  **docs/design-language.md**; the implementation is `src/ui/discovery/` plus
  `scripts/discovery-scrollshot.mjs` (the skill's checkpoint script adapted to the
  app's inner scroll container).
- **Design tokens replaced.** Tinted ink (dark) and warm paper (light) grounds, one
  signal-cyan accent, the Fraunces / Inter / JetBrains Mono trio, house curves, pill
  actions, `--radius-card`. Page titles on Projects, Settings and System Status are set
  in the display face; the sidebar wordmark lost its gradient mark.
- **Nothing structural moved.** Surfaces, state ownership, the notification matrix,
  the mobile Tools stage, the touch-target system and the toast rules are exactly as
  the sections above describe them. Acceptance for the overhaul is the checkpoint
  report plus the unchanged 1,480-test suite; the evidence numbers in the section
  above describe the v0.2 tree and are retained as its record.
