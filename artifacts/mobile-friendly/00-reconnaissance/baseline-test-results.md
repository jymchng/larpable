# Baseline test results

Captured before implementation.

- **Unit/component suite:** `bun run test`: 110 test files passed, 7 skipped; 1,536 tests passed, 8 skipped (1,544 total). Includes 25 mobile-layout and 22 mobile-stage tests. Suite duration reported 114.86s. Seven guest integration files were skipped by default. React SSR `useLayoutEffect` warnings appear in Landing-related tests.
- **Typecheck:** `bun run typecheck` fails in `src/ui/stage-switcher.tsx` lines 45 and 52. `Record<PaneStage,...>` lacks `files` and `terminal` properties in stage content and labels. This is a pre-existing source/type inconsistency.
- **Production build:** `bun run build` succeeds (Vite 5.4.21; 2,373 modules, 36.32s). Distro fetch found cached Debian image and verified SHA-256. Build emits warning that chunks exceed 500 kB (xterm 329.53 kB, web 533.16 kB, main 685.50 kB).
- A combined test/typecheck/build shell exceeded its execution limit after tests had completed; checks were then run separately. No source changes were made for these checks.
