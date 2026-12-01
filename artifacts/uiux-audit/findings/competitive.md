# Competitive research: browser AI coding workspace

## Scope and inspection limits

The requested references were inspected as follows:

- https://jug.ag — unavailable. Browser navigation failed with “Destination could not be resolved” on both attempts. No site content or design patterns could be observed; none are inferred here.
- https://github.com/scrolltide/ai-studio-skill — accessible. Findings below are limited to the publicly rendered GitHub repository README.
- `docs/design-language.md` — read locally from this repository (Larpable design language v0.3).

This report distinguishes reference observations from Larpable’s own documented design decisions. It does not claim inspection of Scrolltide source files or live template pages.

## Observed patterns and relevance

### One intentional scroll moment, not motion everywhere

**Observed source:** Scrolltide AI Studio’s README describes building a landing page around a scroll moment, giving examples such as a camera moving as the visitor scrolls, a scene parting, or a route drawing itself. It also describes selecting a starting build by scroll moment and shape. [Scrolltide AI Studio README](https://github.com/scrolltide/ai-studio-skill)

**Larpable relevance/adaptation:** `docs/design-language.md` describes a cinematic discovery experience with a pinned assembly stage: terminal, agent reply, changed files, and production preview are revealed around a typed prompt. It explicitly distinguishes discovery from the workspace: the workspace remains quiet, has native pane scrolling, and uses animation for state rather than theatrical scrolling.

**Trade-off:** A distinctive scroll sequence can make a product story legible and memorable, but using it in a coding workspace would undermine the documented preference for calm, native scrolling and could interfere with tool use.

### Scroll checkpoint testing across devices

**Observed source:** The README says the skill checks screenshots at 0, 25, 50, 75, and 100% scroll on desktop and phone, and reports on errors, sideways scroll, fonts, video, and hotlinked assets. [Scrolltide AI Studio README](https://github.com/scrolltide/ai-studio-skill)

**Larpable relevance/adaptation:** `docs/design-language.md` records an adapted checkpoint script for the app’s inner landing container, including desktop/mobile checks and a reduced-motion pass. It says the script retains the checkpoint discipline while changing the scroll driver because the app scrolls inside a pane.

**Trade-off:** Checkpoints can expose failures that a good initial viewport conceals. A test must drive the actual scroll container: Larpable documents that `window.scrollTo` does not move its inner app pane, so the reference driver cannot be used unchanged.

### A documented house style and restrained workspace chrome

**Observed source:** The Scrolltide README describes a house-style guide covering grounds, accent, type, shape, motion, and scroll lengths, and says it is measured from published builds. [Scrolltide AI Studio README](https://github.com/scrolltide/ai-studio-skill)

**Larpable relevance/adaptation:** `docs/design-language.md` specifies tinted rather than pure black/white grounds, one accent hue, separate display/UI/monospace type roles, defined motion curves, pill-shaped actions, and crisp technical workspace chrome. It states that workspace chrome retains tool radii while discovery cards use a larger house curve.

**Trade-off:** A consistent visual system can unify the product while preserving hierarchy between marketing and tools. Applying the discovery treatment indiscriminately to tool surfaces would conflict with Larpable’s documented decision to keep workspace chrome crisp and quiet.

## Reference coverage caveat

The accessible GitHub page provided README-level descriptions only. No claims are made here about the detailed implementation of Scrolltide patterns, its skill instructions, code, or individual builds, which were not opened during this inspection. The unavailable `jug.ag` reference contributes no observed patterns.

## Sources

- Larpable, `docs/design-language.md` (local project document, v0.3).
- Scrolltide AI Studio, public repository README: https://github.com/scrolltide/ai-studio-skill
- Requested but unavailable reference: https://jug.ag
