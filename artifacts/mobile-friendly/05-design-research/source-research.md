# Design research and authoritative sources

## Research scope
The confirmed need is mobile usability and visual refinement across the existing React/Tailwind application. Finding MF-001 is a historical mismatch between 36px painted controls and a 44px assertion; it does not yet establish inadequate effective hit target. MF-002 is lack of current viewport evidence, and MF-003 is incomplete stage maps. Therefore research favors current infrastructure over adopting a new component library.

## Candidate approaches

### A. Existing native HTML + Tailwind utilities (recommended)
Use native `button`, `input`, `dialog`/existing modal patterns and current shared components; reuse `tap-target`, semantic tokens and existing app-specific acceptance harness. **Accessibility/keyboard/touch:** browser-native activation; actual focus and touch behavior still must be tested. **Maintenance/docs:** codebase conventions and comprehensive local tests. **Size/performance:** no added runtime dependency. **Theming:** direct use of existing CSS tokens. **Tradeoff:** app owns details, so local test coverage is essential.

### B. Existing Radix primitives (selectively, already installed)
`@radix-ui/react-slot` is already present, and app currently owns Popover/Sheet/modal behavior. Radix provides primitives for more controls, with keyboard/ARIA interaction behavior, but adding more Radix packages expands dependency tree and may duplicate carefully tailored app semantics. Adopt only for a specific identified control if a current reproducible accessibility issue warrants it; do not replace working patterns wholesale.

### C. Add a general UI library (not recommended)
MUI/Chakra/Ant design system would bring component and styling runtime, default visual language, bundle cost, and migration/reconciliation with Tailwind tokens. No evidence supports that cost. Their docs/keyboard behavior could be valuable for an app lacking its own system, but Larpable already has components, tokens, modal layer and acceptance scripts.

### D. Add animation framework (not recommended)
No need identified; existing CSS animation utilities and reduced-motion handling suffice. A JS animation runtime would add code and another motion preference integration surface.

## Decision
No new dependencies for the identified responsive/touch needs. First correct/verify current touch-dispatch evidence and exhaustive stage maps; then make narrowly scoped fixes within existing component abstractions. Add a primitive only with a documented behavior gap, verified bundle impact and a migration plan.

## Source references
- W3C WCAG 2.2 Target Size (Minimum), criterion 2.5.8: https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html (24×24 CSS px minimum with listed exceptions; distinguish from AAA 2.5.5 44×44).
- W3C WCAG 2.2 Target Size (Enhanced), criterion 2.5.5: https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html (44×44 CSS px at AAA; useful product target, not AA baseline).
- MDN `prefers-reduced-motion`: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion (user preference exposed to CSS; current implementation already honors it).
- Tailwind CSS v4 theme variables: https://tailwindcss.com/docs/theme (maps CSS variables into utility tokens; current `@theme inline` approach is native).
- Radix UI primitives overview: https://www.radix-ui.com/primitives/docs/overview/introduction (un-styled accessible primitives; candidate only when specific control needs justify dependency).
- React accessibility guide: https://react.dev/learn/accessibility (React supports standard HTML semantics; no specialized runtime is required for basic controls).

Research claims about external candidates are limited to official documentation; exact package size/runtime cost is not asserted because no bundle comparison was conducted.
