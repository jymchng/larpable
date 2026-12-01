# Reproduction steps

## MF-001 — touch target discrepancy
1. Open `docs/mobile-report.md` and find the portrait and landscape live/initial control tables.
2. Compare the stated “every control reaches the 44 px touch floor” PASS with listed 36px-high buttons.
3. For a current verification, run `bun run acceptance:mobile` and review `scripts/mobile-acceptance.ts` / `docs/evidence/touch-dispatch-report.md`; specifically validate dispatch at 44px boundary coordinates, not only `getBoundingClientRect()` size. Historical report explicitly predates provenance stamping and cannot establish current behavior.

## MF-002 — missing viewport/surface coverage
1. Use a current dev server and browser with viewport/device emulation enabled.
2. Visit Home, Projects, Workspace, Settings and System Status; inspect dialogs, drawers, command palette, menus and forms.
3. Run at 320×568, 375×812, 430×932; 768×1024, 1024×768; 1280×800, 1440×900, 1920×1080; test rotation and virtual keyboard.
4. Capture each viewport, check horizontal overflow, clipped content, focus, touch target hit areas and persistent navigation; record inaccessible stages honestly if Linux boot is unavailable.

## MF-003 — typecheck
1. From repository root, run `bun run typecheck`.
2. Baseline expected error: `src/ui/stage-switcher.tsx` omits `files` and `terminal` keys in `Record<PaneStage, ReactNode>` and `Record<PaneStage, string>`.
