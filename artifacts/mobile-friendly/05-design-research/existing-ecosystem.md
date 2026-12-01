# Existing component and styling ecosystem

## Framework and styling
React 18.3 + TypeScript 5.7; Vite 5.4; Tailwind CSS 4.3 via Vite plugin. `globals.css` defines Tailwind theme with `@theme inline`; app-wide utility styles and media queries co-exist. `clsx` + `tailwind-merge` are wrapped by `cn`; class-variance-authority defines Button variants. No component framework or animation runtime beyond `tw-animate-css` is required.

## Shared components
`src/ui/components/`: Button (`@radix-ui/react-slot` composition), IconButton (required accessible label), Input, Card, Badge, Popover, Sheet, Tooltip, Toast, StatusDot. Modal behavior is centralized in `src/ui/modal-layer.ts`. Workspace uses `StageSwitcher`, `WorkspaceNav`, `AppShell`, split panes and stage CSS. Most controls are native HTML buttons/inputs styled with Tailwind.

## Icons, fonts, visual tokens
Icons: `lucide-react` (single existing dependency). CSS tokens in `globals.css`: semantic surfaces/text, primary/accent, status colors and text-grade status colors, border/input/ring/sidebar, chart colors, radii. Dark-first cool ink and light warm paper palettes; one signal-cyan action/focus hue. Typography roles: Inter UI, JetBrains Mono labels/readouts, Fraunces display serif. Fonts are defined in CSS and index.html with system fallbacks.

## Responsive/touch conventions
Breakpoint is 1024px (`STAGE_BREAKPOINT_PX`). Workspace uses CSS `data-stage` visibility and keeps panes mounted. Safe-area variables, short landscape preview scrolling, reduced motion, and viewport-specific rules live in `globals.css`. `src/ui/touch.ts` defines 44px touch target minimum, 36px visual target, 4px pseudo-element hit margin, plus shared class helpers `TOUCH_TARGET_ICON/BLOCK`. IconButton composes these; callers should reuse helpers rather than add framework abstractions.

## Animation
`tw-animate-css` utility classes power popover/sheet transitions. Shared easing tokens are in `@theme`; global `prefers-reduced-motion: reduce` collapses animation/transition duration and scroll behavior. No Framer Motion/GSAP dependency.

## Verification tools
Vitest component/unit tests, Playwright-core-based browser acceptance, `scripts/mobile-acceptance.ts`, touch dispatch evidence, icon and accessibility evidence scripts. Current baseline test suite passes; typecheck has the stage-switcher missing map entries documented under reconnaissance.
