# Workspace overhaul — completion report (v0.4.0)

The record of the workspace's mobile-first overhaul: what was built, what was verified,
what was preserved, and what remains known-but-unfixed. The design reasoning is in
`docs/workspace-overhaul-notes.md`; the standing architecture lives in `docs/mobile.md`
and `docs/ui-information-architecture.md`.

## Summary

The workspace tab was rebuilt around a **mobile-first navigation model** with the same
architecture underneath: every pane stays mounted, the stylesheet picks the visible one,
and no navigation act can drop a streaming reply, a build in flight, the terminal or the
conversation. The phone gets a bottom navigation bar, a hamburger drawer, bottom sheets,
a Tools launcher screen, focused Files and Terminal stages, and a compact top app bar
with project switching. The desktop keeps its three-column composition with a refined
header, a project selector, and a split that now measures itself against the room its
columns actually leave.

The brief's primary design reference (https://jug.ag) could not be inspected from this
environment — DNS resolution, server-side conversion, web search and the Wayback Machine
all fail (attempts recorded in `docs/workspace-overhaul-notes.md` §1). Per the brief's
own instruction, nothing about jug.ag was invented; the design grounds itself in the
brief's explicit principles (restraint, deliberate spacing, one icon system, calm
hierarchy, mobile-first interaction) and the existing v0.3 design language
(`docs/design-language.md`).

## Major design decisions

1. **Bottom navigation, not a top switcher.** The most-used control in the least
   reachable place was the audit's clearest finding. Four destinations — Agent ·
   Preview · Files · Tools — in the thumb zone, 48 px rows, in flow (never `fixed`),
   the home indicator's inset spent inside the bar.
2. **Files promoted to a primary destination.** The file tree was a two-tap destination
   buried in Tools; it is now the bar's third slot and its own stage (`?pane=files`).
3. **The terminal as a focused stage — without moving it.** A live pty tears down when
   moved between DOM parents, so the agent pane carries named regions
   (`data-region="chat"` / `data-region="terminal"`) and the stylesheet shows one per
   stage. `?pane=terminal` deep-links to a full-height shell.
4. **Tools as a screen, not a wall.** A launcher with named, described rows carrying
   their facts (change count, build verdict word, health dot); each row opens the same
   mounted pane or surface the desktop uses, with a one-row back bar.
5. **One sheet primitive.** The drawer, the overflow sheet and the project sheet share
   `components/sheet.tsx`: modal dialog semantics, focus in on open and back to the
   trigger on close, Escape / backdrop / close-button dismissal, safe areas, portal into
   `document.body` (the shell clips fixed children). They cannot drift apart.
6. **Project switching in the header.** The chip names the current project; a popover at
   tablet widths and up, a bottom sheet below (`use-media-query` picks the component;
   the layout itself stays CSS-driven). CRUD deliberately stays on Projects — destructive
   actions do not live in quick-switchers.
7. **The desktop split, measured honestly.** With the inspector column open, the agent
   pane's basis is the same share of the room the columns leave — the old
   percentage-of-everything left the preview a ~150 px strip at 1024 px.

## Reference analysis, and how it influenced the design

The reference was inaccessible (recorded in the notes, §1). What the brief describes —
elegant without decoration, minimal without hiding functionality, powerful without
overwhelm, mobile-first rather than compressed — was applied as concrete decisions: calm
chrome (the wordmark lost its glow in the tool surface), one accent doing the working
parts, hairlines and spacing instead of nested cards, mono type for readouts, 160–220 ms
settle curves only where feedback needs them, and every gesture-free alternative kept
(the drag handle on sheets is an affordance; the ways to close are buttons, Escape and
the backdrop).

## Components changed or introduced

**Introduced:** `workspace-nav.tsx` (bottom bar + shared `STAGE_ICON`), `workspace-drawer.tsx`,
`components/sheet.tsx`, `tools-menu.tsx` (+ `ToolsBackBar`), `project-selector.tsx`,
`use-media-query.ts`, `scripts/workspace-overhaul-visualqa.ts`.

**Changed:** `dashboard.tsx` (header, regions, tools views, bottom nav, drawer, overflow
sheet), `stage.ts` (five-stage vocabulary), `globals.css` (allow-list stage rules, region
rules, desktop split rule, toast offset, sheet/drawer motion), `App.tsx` (project/theme/
preview props, health tone, change count, build label), `workspace-status.tsx` (touch
floor on the settled chip, exported `healthDotTone`), `app-shell.tsx` (notch inset on the
switcher strip), `mobile-acceptance.ts` / `ui-acceptance.ts` (canonical navigation and
boot paths), `tests/mobile-layout.test.tsx`, `tests/mobile-stage.test.ts` (new
vocabulary), new suites `tests/workspace-nav.test.tsx`, `tests/workspace-sheet.test.tsx`.

**Removed:** `stage-switcher.tsx` (replaced by the bottom bar).

## Functionality preserved

Agent execution, streaming, tool calls and cancellation; conversation and draft
persistence across stages and surfaces; project filesystem and file operations; the
read-only file viewer with its honest failure states; terminal sessions (tabs, key rows,
clipboard) with the pty in its original DOM position; preview lifecycle (build → publish
→ reload, dev attach, device presets) including the landscape fit rules; production
builds and the build panel's history; project switching, creation from prompt or
template; the command palette, keyboard shortcuts and every pre-existing testid contract
that other evidence depends on (`boot-spinner`, `boot-failed`, `environment-summary`,
`diagnostics-toggle`, `settings-toggle`, `inspector-toggle`, `split-handle`, the chat and
terminal and preview selectors).

## Tests and commands executed

| Command | Result |
| --- | --- |
| `bun run typecheck` | pass |
| `bun run test` | **1501 passed** / 8 skipped (was 1480 before the overhaul; +21 new) |
| `bun run build` | pass (pre-existing chunk-size warning only) |
| `bun run acceptance:mobile` | **46 passed, 0 failed** (`docs/mobile-report.md`) |
| `bun run acceptance:ui` | **27/27 passed** (`docs/evidence/ui-acceptance.txt`) |
| `bun run evidence:workspace-overhaul` | **68 assertions passed**, 48 screenshots (`artifacts/workspace-overhaul/`) |

The visual QA screenshots were inspected individually (mobile 320/375/430/768 in every
interaction state; desktop 1024/1366/1440/1920 with the inspector open). Two defects
were found by inspection and fixed: the Files stage opening to an empty pane (the stage
rules hid the inspector without re-showing it) and the 1024 px preview strip (the split
rule above). The acceptance runs then found three latent failures **left behind by the
previous IA remediation** (not by this overhaul): the mobile and desktop boot waits
targeted `env-status` badges that had moved to System Status, a desktop navigation click
targeted the phone's switcher, and the touch floor flagged the settled status chip
(28 px tall, no touch treatment) — all fixed in this overhaul.

## Known limitations

- **The design reference was not inspectable.** jug.ag could not be reached from this
  environment; no claim in this report rests on an observation of it.
- **The Tools stage's inspector keeps its desktop tab strip on a phone** (Files ·
  Changes). It is functional and consistent; a dedicated mobile sub-navigation could be
  larger, at the cost of a second pattern.
- **File actions (rename, delete, duplicate) are not exposed as per-file mobile action
  sheets** — the read-only viewer and the agent's own tools are the paths. The brief's
  §11.3 asks for action sheets where the application supports those operations; the
  current filesystem layer exposes create/write/delete through the agent, not through
  per-file UI, so there is nothing to surface yet.
- **The EROFS build failure seen in one acceptance run was transient** (guest npm
  tarball extraction under WASM memory pressure); the immediate re-run built in 15.1 s.
  Recorded here because a red run must never be quietly renamed into a green one.
- **Drag-to-dismiss on sheets is deliberately not implemented** — three dismissal paths
  already exist, and a gesture would be a fourth way to do one thing.
