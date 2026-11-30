# Workspace overhaul — internal design reference

Working notes for the v0.4 workspace (mobile-first) overhaul. This file is the audit and
design reference the implementation was built from; the completion report lives in
`docs/workspace-overhaul-report.md`, the standing mobile architecture in `docs/mobile.md`,
and the IA map in `docs/ui-information-architecture.md`.

## 1. Reference research (jug.ag)

The brief names https://jug.ag as the primary design reference. Access attempts, in order:

1. Direct fetch (sandbox) — DNS does not resolve for `jug.ag`.
2. Server-side fetch — the server retrieves *something* but the converter fails
   (`Html Convert Error`), which suggests a JS-only shell or a non-HTML response.
3. Web search — no index of `jug.ag` as a design studio; results are `jup.ag` (Jupiter
   exchange) and unrelated homonyms.
4. Wayback Machine — 9 captures exist (Dec 2024 – Feb 2025) but every capture served an
   error page at capture time (`408 Request Timeout`, body `请求超时，请稍后重试`) and the
   archive replay surfaces the same errors.

**Conclusion, recorded honestly:** the reference could not be inspected. Per the brief's
own instruction, nothing about jug.ag is invented here. The design therefore grounds
itself in (a) the brief's detailed design principles (§4, §15: restraint, no excessive
glassmorphism, deliberate spacing, one icon system, calm hierarchy), and (b) the existing
Larpable design language (`docs/design-language.md`: tinted-ink dark ground, warm-paper
light ground, one signal-cyan accent, Fraunces/Inter/JetBrains Mono), which already
embodies the aesthetic the brief describes: modern, refined, calm, minimal, precise.

## 2. Audit — what the workspace had (v0.3)

**Architecture (kept, it is sound):**

- `App` owns all state; `Dashboard` is presentational; panes stay mounted and CSS picks
  the visible one (`data-stage` / `data-pane`), so navigation never drops a stream, a
  build or the terminal. This is exactly the "focused view without losing state" model
  the brief asks for, and it is preserved.
- Touch system (`touch.ts`): 36 px ink / 44 px hit below `lg`, proven by
  `scripts/mobile-acceptance.ts`.
- Visual viewport → `--app-height` (`use-app-height.ts`); safe-area tokens; iOS 16 px
  input guard; reduced-motion kill switch; one icon library (lucide) with enforced
  accessible names (`IconButton`).

**Gaps against the brief:**

| Brief requirement | v0.3 state | Decision |
| --- | --- | --- |
| Bottom navigation (thumb zone) | Stage switcher sits at the *top*, under the header | New `WorkspaceBottomNav` at the bottom: Agent · Preview · Files · Tools |
| Files as a primary destination | Files buried inside "Tools" | New `files` stage; bottom nav opens it directly |
| Terminal as a focused surface | Terminal shares the agent pane 50/50 with the chat on a phone | New `terminal` stage — same DOM position (pty survives), CSS shows it full-height |
| Tools screen (secondary tools) | Tools stage = inspector + build panel stacked | Tools stage opens a launcher menu (Terminal, Changes, Build output, System Status); Changes/Build render the same mounted panes |
| Hamburger drawer | None | New `WorkspaceDrawer`: workspace destinations, project context, app destinations, theme |
| Project switching in the workspace | None (Projects surface only) | New `ProjectSelector` chip: popover on desktop, sheet on mobile |
| Overflow actions | Cog + `d` glyph always visible | Mobile: ellipsis sheet (Settings, Reload preview, appearance); cog and `d` stay on desktop |
| Top app bar | Wordmark + tagline + 3 icon buttons wrap on 360 px | Compact mobile bar: menu · project · status · ellipsis |
| Bottom sheets | None (popovers only) | New `Sheet` primitive (backdrop, Escape, focus, scroll lock, safe area, drag handle) |
| One primary focus on mobile | Agent stage split chat/terminal | Each stage shows exactly one primary surface |

**Constraints honoured (do not regress):**

- The terminal must not move between DOM parents (live pty). The terminal stage keeps the
  terminal element in the agent pane and only hides the chat region.
- Panes stay mounted; stage changes are attributes + CSS, never conditionals.
- `aria-pressed` pressed-button pattern (not tablist) for navigation, matching the app's
  existing convention.
- One navigation vocabulary: the bottom nav and the drawer use the same stage names and
  the same verb (`setStage`); the drawer adds app-level destinations, it does not
  duplicate the bottom bar's four as a second system (they appear in the drawer's
  workspace section as the complete list, which is the usability reason the brief allows).

## 3. Design principles applied (visual)

1. **Calm chrome.** The workspace header loses its glow shadow and gradient wordmark on
   the tool surface; hairline borders and the mono eyebrow voice carry the hierarchy.
2. **One accent does the working.** Signal cyan = active nav item, focus, primary action.
   Status hues only in status parts (dots, badges).
3. **Whitespace before borders.** Sheets, drawer and nav separate groups with spacing and
   hairlines, not nested cards.
4. **Motion is feedback, not decoration.** 160–220 ms settle curves on sheets/drawer;
   pressed states on nav items; nothing loops; reduced-motion collapses all of it.
5. **Type roles.** Inter for UI, JetBrains Mono for readouts (build times, paths,
   versions), Fraunces only where the product speaks (not in tool chrome).

## 4. Mobile IA (v0.4)

```
Top app bar (compact):   [≡ menu] [project ▾] ··· [status dot] [⋯]
Primary surface:         one stage at a time, full height
Bottom navigation:       Agent · Preview · Files · Tools   (+ safe area)
Drawer (≡):              workspace destinations / project / app / theme
Ellipsis (⋯):            Settings · Reload preview · Switch appearance
Tools stage:             launcher menu → Changes · Build output (mounted panes)
                         Terminal → terminal stage · System Status → status surface
```

Desktop keeps the proven three-column composition (agent+terminal | preview | inspector)
with a refined header; the breakpoint stays at `lg` (1024) and is validated at 768 and
834 in visual QA rather than assumed.

## 5. Component inventory (new)

| Component | File | Role |
| --- | --- | --- |
| `WorkspaceBottomNav` | `src/ui/workspace-nav.tsx` | 4-item thumb nav, pressed pattern, preview-ready dot |
| `Sheet` | `src/ui/components/sheet.tsx` | Modal bottom sheet primitive |
| `WorkspaceDrawer` | `src/ui/workspace-drawer.tsx` | Hamburger navigation drawer |
| `ToolsMenu` | `src/ui/tools-menu.tsx` | Tools launcher list |
| `ProjectSelector` | `src/ui/project-selector.tsx` | Project chip → popover (desktop) / sheet (mobile) |
| `OverflowMenu` | inside `dashboard.tsx` | Mobile utility sheet |

Stage vocabulary (`src/ui/stage.ts`): `agent | preview | files | terminal | tools`.
