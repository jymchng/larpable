# Component roles and the sizing contract

The audit PRD's §6 P2 asks for two things this document records: named shared text roles
applied to representative shared components, and one sizing contract that separates a
control's *visible geometry* from its *interactive hit area*. It also records the deliberate
exceptions, so a future change can tell drift from intent.

---

## Text roles

Defined once in `src/ui/globals.css` (`@layer components`); Tailwind utilities in component
files may express one-off layout, but a *voice* that repeats across components is a role.

| Role | Definition | Applied to | Rule |
| --- | --- | --- | --- |
| `text-role-meta` | `text-muted-foreground text-[11px] font-semibold tracking-[0.1em] uppercase` | `Sheet` heading, `Popover` heading (both were byte-identical copies of this string — the exact drift the role replaces) | Chrome labelling only: titles of overlays, eyebrows. The smallest text the app ships, reserved for nonessential, repeated labels — never for content a user must read. |
| `text-role-note` | `text-foreground/90 text-[12.5px] leading-snug font-medium` | Readiness notice's message line (`DiscoveryHero`) | The one visible sentence that explains a state. Content, so foreground-adjacent. |
| `text-role-detail` | `text-muted-foreground text-[11.5px] leading-snug` | Readiness notice's supporting sentence (`DiscoveryHero`) | Supporting detail under a note; may be muted because the note above it carries the meaning. |

**Known exceptions, intentional:** the command palette's group labels use a 10px variant of
the meta voice inline (they are one-off section markers inside the list, not shared chrome);
toasts set their own 12px medium voice (a notification is a different surface with its own
tone colours); the discovery page's display voices (`d-display`, `d-eyebrow`, `d-serif`) are
the expressive identity documented in `docs/design-language.md` and are not chrome roles.

**Contrast note:** both themes' `--muted-foreground` is measured against its real ground in
the published contrast matrix (`docs/evidence/contrast-matrix.md`); the roles inherit tokens,
so a token fix moves every role at once.

---

## The sizing contract: visible geometry vs. hit area

One source of truth: `src/ui/touch.ts`. The contract's sentences:

1. **The requirement is the hit area, not the ink.** Below the laptop breakpoint
   (`max-lg`), every interactive control reaches a 44 × 44 CSS px live area
   (`TOUCH_TARGET_MIN_PX`), per WCAG 2.5.5's target size.
2. **The paint is 36 px.** A phone control paints at 36 px (`size-9` / `min-h-9`) —
   `TOUCH_TARGET_VISUAL_PX` — and the `tap-target` utility (globals.css) grows the live
   area to 44 px with a transparent, clickable `::after` inset of 4 px per side
   (`TOUCH_TARGET_HIT_MARGIN_PX`).
3. **Composition is one expression.** `TOUCH_TARGET_ICON` (icon buttons) and
   `TOUCH_TARGET_BLOCK` (controls with words) are the only sanctioned spellings; callers do
   not re-derive the arithmetic.
4. **Desktop keeps 32 px ink (`size-8`).** Dense toolbars two pixels apart are a pointer's
   problem, and the breakpoint boundary is exactly where the two audiences split.

### Inline exception (documented, not silent)

A `data-inline="true"` control that lives *inside a line of text* (`Button size="inline"`,
e.g. links inside a sentence) is allowed 24 px of visual height with no `tap-target`
inflation: inflating it would break the line it sits in, and WCAG 2.2 SC 2.5.8 permits
smaller inline targets where their size is set by the surrounding text line. The mobile
acceptance report measures inline controls against the 24 px floor and names the exception
per control rather than summarising it away.

### How the claim is checked

- Unit level: `tests/mobile-layout.test.tsx` and `tests/icon-buttons.test.tsx` pin the
  constants and the composition.
- Browser level: `scripts/mobile-acceptance.ts` (`bun run acceptance:mobile`) measures the
  rendered rectangles in real Chromium at 390 × 844 and 844 × 390.
- Dispatch level (new in v0.5.0): `scripts/touch-dispatch-evidence.ts`
  (`bun run evidence:touch-dispatch`) probes *where presses actually land* — synthetic
  pointerdowns at the visual centre and at the inflated target's edges, with the real event
  target recorded — so "the pseudo-element's area dispatches to the intended control" is
  measured, not inferred from arithmetic. Provenance (version, commit, browser, viewport,
  timestamp) is stamped into the report.

---

## Modal overlay ownership

For completeness of the interaction contract: modal overlays (`Sheet`, `CommandPalette`)
ride the shared modal layer in `src/ui/modal-layer.ts` — focus containment, `inert`
background, stacked-overlay arbitration, pointer dismissal, focus return. The settings
`Popover` is *intentionally* non-modal (`aria-modal="false"`, no layer) so the conversation
behind it stays usable; that is a documented exception, not an oversight.
