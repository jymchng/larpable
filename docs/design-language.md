# The Larpable design language (v0.3)

This document is the reference for the v0.3 product overhaul: the visual identity, the
design tokens, the type and motion systems, the discovery experience's scroll
choreography, and the rules that keep the workspace calm while the marketing surface
performs. It records what exists in the build, not what was intended — the intent and
the phase-by-phase record live in `prds/03-scrolltide-overhaul-prd.md`.

## Direction

**The scroll moment, in one sentence:** *scrolling assembles the studio — a typed
prompt pulls the machine's terminal, the agent's reply, the changed files and the
production preview into place around itself.*

Two experiences, deliberately different:

- **Discovery (Home)** — cinematic. A pinned layered stage and a self-drawing path,
  built with the Scrolltide AI Studio skill's patterns (one rAF loop, beats as windows
  of scroll progress, reveals, the fitted wordmark). The reference build is SELENE
  (layered hero → drawn route → cards → closing band), ported as patterns rather than
  copied, because Larpable is an existing app with its own stack and IA.
- **The workspace and every other surface** — quiet. The tokens, typography, spacing,
  curves and micro-motion of this language apply fully; there is no pinned scrolling,
  no scroll hijacking, no ambient motion. A tool's job is to disappear while it works.

## Where the design comes from

The [Scrolltide AI Studio skill](https://github.com/scrolltide/ai-studio-skill)
(`scrolltide-ai-studio`) was read in order — SKILL.md → library INDEX → the SELENE
build → `house-style.md` → `patterns/` (engine, layers, drawn, reveals, type, reel) →
`checks.md` → `scripts/scrollshot.mjs` — and its measured house style sets the
defaults here:

- one accent hue per page, used on small working parts only;
- dark ground is tinted ink, never pure `#000`; light ground is warm paper, never
  pure `#fff`;
- display type is fluid with tight tracking; one italic serif word does the emphasis;
- actions are pills; cards take the house curve; technical parts stay crisp;
- entrances use `cubic-bezier(0.16, 1, 0.3, 1)`; scroll motion is arithmetic on
  progress, never a CSS transition;
- `prefers-reduced-motion` is honoured, content is visible without JavaScript, and
  nothing scrolls sideways at any width.

## Tokens (`src/ui/globals.css`)

One block, shadcn-style semantics, exposed to Tailwind via `@theme inline`.

| Token | Dark (default) | Light | Notes |
| --- | --- | --- | --- |
| `--background` | `oklch(0.148 0.014 262)` — cool ink | `oklch(0.964 0.009 85)` — warm paper | The grounds are tints, not black/white |
| `--card` / `--popover` | lifted ink steps | lifted paper steps | Surfaces, not washes |
| `--primary` | `oklch(0.74 0.115 205)` — signal cyan | `oklch(0.55 0.105 220)` | The ONE accent: actions, links, focus, the serif word |
| `--muted-foreground` | `oklch(0.68 0.02 255)` | `oklch(0.5 0.02 258)` | Secondary text, never lower |
| `--success` / `--warning` / `--info` / `--destructive` | unchanged semantics | | States, not decoration — never applied to cards or headers as tint |
| `--radius` | `0.65rem` | | Tool radii: buttons `sm/md/lg`, panels, inputs |
| `--radius-card` / `--radius-stage` | `1.25rem` / `1.75rem` | | Discovery cards and stage chrome only |
| `--ease-out-expo` / `--ease-settle` / `--ease-spring` / `--ease-inout` | the house curves | | Every animation references one of these |

The status hues (success/warning/info/destructive) are unchanged in kind: a toast is
still blue, an error still red, a pass still green. What changed is what does *not*
carry colour: cards, headers and surfaces stay neutral graphite (dark) or stone
(light) with a faint inset highlight.

## Type

Three families, loaded once in `index.html` with metric-neighbour fallbacks:

| Role | Family | Where |
| --- | --- | --- |
| Display + the serif word | **Fraunces** (variable, `--font-display`) | Hero headline, page titles (`d-display`), wordmark, the italic word (`.d-serif`) |
| Text and UI | **Inter** (`--font-sans`) | Everything else |
| Readouts, labels, code, counts | **JetBrains Mono** (`--font-mono`) | `.d-eyebrow` (tracked uppercase), `.d-readout` (HUD), terminal, status facts |

Product-wide rules:

- Display sizes are fluid clamps — hero `clamp(2.35rem, 6vw, 4.25rem)`, stage titles
  `clamp(2rem, 4.6vw, 3.5rem)`, tool page titles `1.55rem`.
- Display tracking `-0.02em`, line-height `1`; body `1.5–1.6`; uppercase mono labels
  `+0.14em`.
- Anything that counts uses `font-variant-numeric: tabular-nums`.
- The serif word: one italic Fraunces word per headline, in the accent — "a
  *working* studio", "*one* line of description", "*already* in the tab".

## Shape

- Actions are pills (`rounded-full`): every `Button`, the composer's submit, the
  suggestion chips, the CTA.
- Discovery cards take `--radius-card` (20px); the stage diorama panels are crisp
  10px technical parts with a faint inset highlight.
- The workspace keeps its crisp tool radii unchanged — chrome is not softened.

## Motion

- **Timed motion** (entrances, hovers, state): house curves only, durations
  200ms (hovers) / 250–400ms (state) / 600–800ms (entrances). No `ease`, no `linear`
  entrances.
- **Scroll motion** (discovery only): arithmetic on progress inside windows, eased
  with `easeOutCubic`; discrete changes (a terminal line, a step caption) write to
  the DOM only when the index changes.
- **One rAF loop** (`src/ui/discovery/scroll-engine.ts`) runs the discovery page.
  No Lenis and no second scroll library: the landing scrolls in the shell's inner
  container, which is the app's own scroll implementation — the skill's fallback
  branch ("drive the sections from the loop the project already has").
- `prefers-reduced-motion: reduce`: the global kill switch in `globals.css` zeroes
  CSS animation; the scroll mapping keeps working (the visitor is driving it);
  ambient motion (the clock tick, the scroll cue, the caret) stops; reveals render
  in their final state.

## The discovery experience (`src/ui/discovery/`)

| File | What it is |
| --- | --- |
| `scroll-math.ts` | `clamp/lerp/range/smoothstep/easeOutCubic` and `pinProgress(section, container)` — the engine's maths, measured against the app's inner scroll container |
| `scroll-engine.ts` | the one rAF loop, `onFrame`, `drive` (skip-when-hidden, skip-when-unchanged), `scrollToWithin` |
| `hooks.ts` | `useReducedMotion`, `useReveals` (once-only `.is-in`, jsdom-safe), `useFitText` (Newton-step wordmark fit) |
| `content.ts` | every word on the page — the one file a copy edit touches |
| `discovery.css` | scene styles: type sizes, reveals (keyed on `html.js`), stage layout, panels, apron, wordmark |
| `stages.tsx` | hero, assembly stage, features, pipeline, closing band |

Structure of the page, top to bottom:

1. **Hero** (100cqh) — mono eyebrow readout with a live local clock, the display
   headline (pinned verbatim by tests), the sub, the real composer with the real
   suggestion chips, the environment note, a scroll cue.
2. **Assembly stage** (pinned, 300cqh) — the one scroll moment. Six DOM layers
   (glow → terminal → agent → files → preview → apron), beats as windows
   (`ASSEMBLY_WINDOWS` in `stages.tsx`): the title resolves (tracking closes, blur
   lifts), the terminal boots line by line, the agent's prompt types itself, the
   files land, the preview lights up, and the apron — a block of the next section's
   colour — rises to hand off with no seam. The layers are the product's own
   vocabulary drawn from the tokens (never screenshots, never grey placeholders),
   decorative (`aria-hidden`), with an sr-only narrative carrying the content.
3. **Features** (quiet) — three cards with once-only reveals: the agent, the Linux
   machine, the preview.
4. **Pipeline stage** (pinned, 340cqh) — the drawn path (`patterns/drawn.md`): four
   legs of the journey from prompt to served build, inked in order, a rider on the
   active leg, step captions swapping discretely, step bars filling, an `01 / 04`
   counter. `aria-live="polite"` on the caption, `aria-hidden` on the counters.
5. **Templates** (`id="templates"`) — the functional gallery, unchanged contract.
6. **Recent projects** — the same cards and store as Projects, with the
   *View all projects* hand-off.
7. **Closing band** — the fitted `LARPABLE` wordmark (`useFitText`, measured not
   guessed), one line, and the CTA that walks back to the composer (real scroll +
   focus).

### Testing the discovery page

`scripts/discovery-scrollshot.mjs` is the skill's `scrollshot.mjs` adapted at exactly
one point: it scrolls the INNER container (`--selector`, default the landing surface)
instead of the window, keeping the checkpoint discipline — half-screen steps, settle,
hash comparison, sideways/fonts/ground/error probes, desktop + mobile + a
`--reduced` pass. Run it against `dist/`:

```bash
bun run build && node scripts/discovery-scrollshot.mjs dist shots --reduced
```

Every checkpoint is then *looked at* — the report flags, a human (or agent) confirms.
The v0.3 record: desktop 0–100% in 10% stops, mobile the same, reduced 0/50/100,
"nothing blocking", h1 in Fraunces, three families loaded, no sideways scroll.

## Accessibility and the house "Always" list

- Reveal targets are hidden only under `.js` (set by the inline script in
  `index.html`), so a browser without JavaScript renders the whole page.
- `prefers-reduced-motion` honoured everywhere, including the JS-driven ambient
  motion.
- No pointer-only effects; the reel-free design needs no hover to be understood.
- No sideways scroll at 390, 768, 1280 or 1920 (probed by the checkpoint script).
- Decorative layers carry `aria-hidden` + a sr-only narrative; readouts that tick
  are `aria-hidden`; step captions are `aria-live="polite"`; the focus ring is the
  accent and never removed.
- The hero H1 renders the test-pinned sentence as plain text — no markup inside the
  sentence.

## The workspace and the other surfaces

The IA remediation's map (`docs/ui-information-architecture.md`) is unchanged:
Home, Projects, Workspace, Settings, System Status, one destination each. The v0.3
overhaul changes their skin and voice, not their structure:

- Page titles (`Projects`, `Settings`, `System Status`) are set in the display face.
- Buttons are pills; cards take the house radius; the sidebar's wordmark is the
  display face over one solid accent mark (the old gradient mark is gone).
- The status chip, the build panel, the terminal and the toast system are untouched
  behaviourally — one destination, one owner, one announcement each.
- Nothing in the workspace scrolls theatrically. Its panes scroll natively; the only
  animation is state (streaming, spins, transitions).

## Known deviations, stated

1. **No Lenis.** The skill's engine ships with Lenis smoothing; Larpable's landing
   scrolls in an inner app container where a document-smoother is the wrong tool and
   a second scroll implementation is against the brief. The wheel scrolls natively;
   the loop only reads it.
2. **The diorama is DOM, not media.** The house style prefers the user's own media,
   then generated media, then stand-ins. Larpable's honest option is none of those:
   the stage draws the product's own UI vocabulary from the design tokens. It cannot
   drift from the real chrome, and it can never read as a fake screenshot.
3. **Stage heights use `svh` with a `cqh` upgrade.** The landing's viewport is the
   app pane, so `cqh` (container units) is the honest unit; the `svh` values are the
   fallback for engines without container queries.
4. **`scripts/discovery-scrollshot.mjs` is a fork, not a call.** The skill's script
   drives `window.scrollTo`, which never moves inside an app pane. The fork keeps
   every probe and the checkpoint discipline, and changes only the scroll driver.
