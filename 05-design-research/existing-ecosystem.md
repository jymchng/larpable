# Existing UI ecosystem

Scope: repository inspection only; no application files were changed. Evidence below describes the current checked-in implementation, not a recommendation to replace it.

## Framework and styling

- The application is React 18 + TypeScript, bundled with Vite; the entry point imports `src/ui/globals.css` before rendering the app (`src/main.tsx:1-9`). Dependency/script evidence: `package.json:11-17,37-60`.
- Tailwind CSS v4 is integrated via `@tailwindcss/vite`; `globals.css` imports Tailwind and `tw-animate-css` (`package.json:51-60`; `src/ui/globals.css:1-4`). `components.json` records a shadcn/ui New York-style configuration, CSS variables, `src/ui/globals.css`, Lucide icon library and `@/ui/components` alias; it is configuration evidence, not proof every component is generated from shadcn (`components.json:1-20`).
- Shared class composition uses `clsx` and `tailwind-merge` via the local `cn` helper (`package.json:42-49`; `src/lib/utils.ts`). Variant-driven controls use `class-variance-authority`; `Button` uses `cva` and Radix `Slot` for `asChild` (`package.json:38,42-49`; `src/ui/components/button.tsx:1-5,42-60`).

## Existing shared components

There are ten files under `src/ui/components/`: `badge.tsx`, `button.tsx`, `card.tsx`, `icon-button.tsx`, `input.tsx`, `popover.tsx`, `sheet.tsx`, `status-dot.tsx`, `toast.tsx`, and `tooltip.tsx` (file inventory from `src/ui/components/`). This is a local component layer, not a broad imported widget suite.

- **Button / icon button:** `Button` offers default, destructive, outline, secondary, ghost and link variants and default/sm/lg/icon sizing; uses semantic Tailwind token utilities and visible focus styling (`src/ui/components/button.tsx:7-40`). `IconButton` requires a label at the type level, maps action tones to semantic colors, uses native `title` by default, and centralizes touch target sizing (`src/ui/components/icon-button.tsx:34-62`).
- **Overlay primitives:** `Popover` is an anchored, non-modal labelled dialog; stays mounted while closed, focuses on opening, closes on Escape/outside pointer press, and restores focus on keyboard/close-button dismissal (`src/ui/components/popover.tsx:1-20,66-125`). `Sheet` is a portalled modal dialog with focus/inertness delegated to the shared modal layer, safe-area padding, close button and backdrop dismissal (`src/ui/components/sheet.tsx:1-25,48-65,108-160`).
- **Tooltip:** CSS-driven hover/focus-visible tooltip, with `role="tooltip"`, caller-linked ID and a shared anchor contract; no JS state (`src/ui/components/tooltip.tsx:1-19,40-51,72-145`).
- **Toast:** persistent live-region host, portalled to `document.body`, tone-specific text/icon and dismiss button (`src/ui/components/toast.tsx:1-24,67-140`).
- `badge.tsx`, `card.tsx`, `input.tsx`, and `status-dot.tsx` are additional in-repo primitives. Larger product surfaces are composed in `src/ui/*.tsx`, including `app-shell.tsx`, `dashboard.tsx`, `chat-panel.tsx`, `preview-pane.tsx`, `terminal-panel.tsx`, and `settings-page.tsx`.

## CSS, tokens and responsive behavior

- `src/ui/globals.css` is the central stylesheet and token source. Root variables establish the warm-light palette and semantic colors (`:root`, lines 21-73); `.dark` overrides them for the default dark-first UI (lines 75-139). Token groups include backgrounds/foregrounds, primary/secondary/muted/accent, destructive/success/warning/info and text-grade status colors, border/input/ring, charts and sidebar. Tailwind theme aliases are exposed under `@theme inline` (lines 141-201).
- Radius tokens include the base `0.65rem`, derived small/medium/large/xl values, and larger card/stage radii; font tokens specify Inter, JetBrains Mono and Fraunces with system fallbacks; easing tokens define expo/settle/spring/in-out curves (`globals.css:21-22,176-197`). `index.html:1-4,27-46` confirms dark root class and Google Fonts loading/preconnects; its script applies stored theme before React starts.
- Global baseline includes safe-area CSS variables, viewport-height sizing, text-size adjustment, hidden page overflow, overscroll/tap-highlight behavior and `:focus-visible` outline (`globals.css:221-266`). Mobile stage visibility is CSS-driven below 1024px, and short-landscape preview handling is explicitly included (`globals.css:268-350`).
- A `tap-target` utility expands the hit area with an out-of-flow pseudo-element (`globals.css:366-408`); text role classes centralize metadata/note/detail styles (`globals.css:410-453`). Reduced-motion preference globally minimizes animation and transition duration (`globals.css:525-535`).
- `docs/design-language.md` and `docs/component-roles.md` are referenced as design intent/inventory by CSS comments; the current implementation evidence is the source itself, not an assumption that all documented conventions are uniformly applied.

## Icons and animation

- `lucide-react` is the declared icon package (`package.json:44`), also selected by the component generator configuration (`components.json:11`). Product components import named Lucide icons, e.g. sheet, popover and toast (`src/ui/components/sheet.tsx:48`; `popover.tsx:39`; `toast.tsx:34`). Decorative icons are generally marked `aria-hidden`; icon-only actions use `IconButton` and required accessible labels.
- Animation infrastructure consists of `tw-animate-css` imported by globals (`globals.css:2`; `package.json:60`), Tailwind animation utilities (e.g. spinner/pulse in `src/ui/prompt-composer.tsx`, `src/ui/chat-panel.tsx`, `src/ui/environment-panel.tsx`) and custom discovery animations (`src/ui/discovery/discovery.css:65-91`). Sheet and toast use enter utilities (`sheet.tsx:114-127`, `toast.tsx:99-101`). Global reduced-motion handling is in `globals.css:525-535`; discovery CSS also has local reduced-motion rules (`src/ui/discovery/discovery.css:73-91`).

## Mobile/accessibility evidence worth retaining

The existing system is already designed for touch and small screens: `src/ui/touch.ts` centralizes target constants; `IconButton` consumes these; the CSS utility expands hit regions while retaining compact visual controls. `package.json:25-35` lists dedicated mobile acceptance and evidence scripts (mobile, contrast, accessibility, touch dispatch, icons, spacing), indicating there are existing validation paths. Overlay primitives explicitly handle dialog naming, focus, keyboard Escape, outside dismissal, inertness and focus restoration as appropriate; do not assume the non-modal popover should behave like the modal sheet.

## Practical implications for follow-up design work

Prefer extending the existing React/Tailwind/local-component system and semantic CSS tokens before adding another component framework or icon/animation dependency. Preserve the dark/light token pair, safe-area and responsive stage conventions, `IconButton` accessible-name contract, focus treatment and reduced-motion behavior. Existing primitives are purpose-built and not identical to full-featured third-party overlay packages; inspect the relevant component before assuming capabilities such as collision-aware placement or built-in focus management (popover positioning is caller-owned; modal focus is in `src/ui/modal-layer.ts`).
