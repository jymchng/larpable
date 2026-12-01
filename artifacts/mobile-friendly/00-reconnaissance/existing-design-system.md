# Existing design system

Source of truth: `src/ui/globals.css`, plus `docs/design-language.md` and component-role documentation. Tailwind CSS v4 theme, semantic CSS custom properties with complete light and dark palettes. Dark is default; warm-paper light and cool-ink dark; a signal-cyan primary; semantic success/warning/info/destructive colors with text-grade contrast variants. Tokens expose background/foreground/card/popover/primary/secondary/muted/accent/border/input/ring/sidebar/chart and radius families.

Typography: Inter UI, JetBrains Mono readouts, Fraunces display serif, with system fallback. Lucide React icon system. Shared Button, Card, Input, Badge, IconButton, Sheet, Popover, Tooltip, Toast, StatusDot components. Focus-visible outline; reduced motion support; tap-target pseudo-element utility for 44px effective hit areas. Safe-area variables defined from `env(safe-area-inset-*)`. Global body uses viewport-height full app, hidden overflow, no overscroll, disabled tap highlight.

Tokens and component implementation need review during mobile work; do not assume all surfaces consume roles consistently. Fonts are declared in `index.html` per CSS commentary; exact loading to verify there.
