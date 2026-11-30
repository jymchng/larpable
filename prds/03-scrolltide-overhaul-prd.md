# PRD: Larpable — Complete Product UI/UX Overhaul (v0.3)

Status: **implemented**. This PRD records the overhaul's brief, decisions and
acceptance evidence. The living reference for the design system is
`docs/design-language.md`; the IA map it builds on is
`docs/ui-information-architecture.md`; the remediation it supersedes (Phase 0–8 of
the earlier UI PRD, `prds/02-ui-transformation-prd.md`) remains the baseline for
everything this PRD does not touch.

## 1. Brief

A complete product-level UI/UX overhaul of Larpable, acting as principal product
designer / creative director / senior frontend engineer / design systems architect.
Not a reskin: rethink the visual identity, information architecture, navigation,
interaction patterns, page composition, typography, visual hierarchy, responsive
behaviour and overall feel.

Hard requirements:

- **The Scrolltide AI Studio skill** (`scrolltide-ai-studio`) is the central design
  and implementation reference. Its principles must be visible in the finished
  product, not claimed in prose.
- **Two experiences, two sets of rules.** Marketing / product discovery may use
  pinned scrolling and cinematic transitions. The actual working surfaces may take
  the skill's typography, colour, spacing, hierarchy, curves and detail — and must
  never take pinned scrolling, scroll hijacking or cinematic effects into
  operational workflows.
- **Preserve the product.** React + TypeScript + Vite + Tailwind v4, the existing
  state hooks, the Unkernel integration, the PTY terminal, the in-browser production
  build, the project/session persistence. No framework swaps, no mock data where
  real features exist, no rewriting the execution backend for visual reasons.
- Deliver a **version-tagged .zip** of the full implementation.

## 2. Research (Phase 0)

- The skill was cloned and read in the prescribed order (SKILL.md → library INDEX →
  the chosen build → house-style → patterns → checks → scrollshot script).
- The repository's PRDs and docs were read (`prds/01`, `prds/02`,
  `docs/ui-redesign.md`, `docs/ui-information-architecture.md`, `docs/mobile.md`,
  `docs/toast.md`, `docs/definition-of-done.md`).
- Baseline gates recorded green before any change: `bun run typecheck` clean;
  `bun run test` 106 files / 1,480 tests passed; `bun run build` succeeds.
- Reference build chosen: **SELENE** — layered pinned hero, drawn path, reel,
  cards, closing band. Chosen because its shape (a story told in stages) maps onto
  Larpable's story (a blank prompt becomes a working studio) and it needs no
  WebGL/frame films, which suits an existing React app that must not take heavy
  media dependencies.

## 3. Design direction (Phase 1)

- Scroll moment: *scrolling assembles the studio — the machine, the agent, the
  files and the preview compose themselves around a typed prompt.*
- Mood: engineered, luminous, unhurried.
- Identity: cool ink ground (dark-first), warm paper (light), one accent — signal
  cyan — on working parts; Fraunces display with the italic serif word, Inter for
  text and UI, JetBrains Mono for readouts; pill actions, crisp technical panels;
  house curves for every entrance.

## 4. Implementation (Phases 2–7)

- `index.html`: the three families, the `js` class for reveal gating, the new
  theme colors and description.
- `src/ui/globals.css`: the token block (grounds, accent, radii, curves), the
  product-wide type roles (`.d-display/.d-serif/.d-eyebrow/.d-readout`).
- `src/ui/discovery/`: scroll maths, one-loop engine (no Lenis), hooks, one
  content file, scene styles, stage components; `src/ui/landing.tsx` recomposed
  around them with the functional contract intact (same composer, gallery, cards,
  testids).
- Workspace and surfaces: pill buttons, display-face page titles, house-radius
  cards, sidebar wordmark re-set; IA untouched.
- The "Browse templates" navigation now targets `#templates`, which exists (the
  old code's `#template-gallery` id matched nothing).

## 5. Verification (Phase 8)

- `bun run typecheck` clean; `bun run test` 106 files / 1,480 tests passed;
  `bun run build` succeeds.
- `scripts/discovery-scrollshot.mjs` (the skill's checkpoint script adapted to the
  app's inner scroll container) run against `dist/` with desktop 1440×900,
  mobile 390×844, and a reduced-motion pass; **nothing blocking**; h1 set in
  Fraunces; Fraunces/Inter/JetBrains Mono all loaded; no sideways scroll; every
  checkpoint opened and inspected (two fix rounds were driven by this: a shorter
  assembly stage with earlier beats, denser responsive diorama panels, an exit
  window that lands at the unpin so the hand-off has no dead band, and a
  Newton-step wordmark fit that survives the web-font swap).
- Tool surfaces shot in dark and light at 1440×900 plus the phone workspace
  (switcher, Agent stage, terminal): tokens, display titles, pills and chrome
  verified visually.
- Reduced motion: all content visible at every stop, no entrance left pending.

## 6. Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Scrolltide principles visible in the product | `docs/design-language.md` §Where the design comes from; the discovery page's engine, windows, reveals, fitted wordmark; the house palette and curves in `globals.css` |
| Cinematic discovery, calm workspace | `src/ui/discovery/` (stages pinned) vs. untouched workspace scroll model |
| IA hard rules preserved | `docs/ui-information-architecture.md` unchanged in substance; all 1,480 tests, incl. notification-dedup and single-destination suites |
| Mobile first-class | mobile checkpoints inspected; Tools stage and touch rules untouched |
| Reduced motion honoured | global kill switch + JS gates; reduced pass shots |
| No-JS content visible | reveals keyed on `html.js`; stage layers default to the assembled state |
| No fake media | diorama drawn from tokens; no screenshots, no placeholder boxes |
| Quality gates | typecheck / 1,480 tests / build green; checkpoint report "nothing blocking" |

## 7. Delivered

`larpable-v0.3.0-scrolltide-overhaul.zip` — the repository source (no
`node_modules`, no `.git`, no build output, no downloaded distro images), version
bumped to 0.3.0, with this PRD, `docs/design-language.md`, the updated IA and
redesign docs, and the changelog entry.
