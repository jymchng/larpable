# Responsive testing — gates report

Run date: 2026-12-01 (workspace timestamp). Repository: `larpable`.

## Scripts and scope inspected

`package.json` exposes `test` (`vitest run`), `typecheck` (both TS configs), `build` (`vite build`, preceded by `fetch:distros`), `test:guest`, and browser acceptance scripts including `acceptance:mobile` (`bun scripts/mobile-acceptance.ts`). The test tree includes mobile-focused `tests/mobile-layout.test.tsx`, `tests/mobile-stage.test.ts`, and `tests/mobile-docs.test.ts`; there are 119 listed test files including guest tests. The mobile acceptance runner documents real browser layout checks at 390×844 portrait and 844×390 landscape, plus a live guest pass.

No application source was modified. Dependency executables/packages were absent in this worktree (`vitest`, `tsc`, and `node_modules/unkernel`).

## Gate results

| Gate | Command | Result |
|---|---|---|
| Unit/integration suite | `bun run test` | **BLOCKED / failed to start** (exit 127) |
| Typecheck | `bun run typecheck` | **BLOCKED / failed to start** (exit 127) |
| Production build | `bun run build` | **BLOCKED** (exit 1 during prebuild) |
| Mobile browser acceptance | `bun run acceptance:mobile` | **Runner exit 0; 46 reported passed, 0 failed**, with a touch-target discrepancy detailed below |

### Captured errors and output

`bun run test`:
```text
$ vitest run
/usr/bin/bash: line 1: vitest: command not found
error: script "test" exited with code 127
```

`bun run typecheck`:
```text
$ tsc -p tsconfig.json --noEmit && tsc -p tsconfig.node.json --noEmit
/usr/bin/bash: line 1: tsc: command not found
error: script "typecheck" exited with code 127
```

`bun run build`:
```text
$ bun run fetch:distros
$ bun scripts/fetch-distros.ts
[fetch:distros] ENOENT: no such file or directory, open '/root/.agenthicc/worktrees/larpable/78620778af73442a/node_modules/unkernel/package.json'
error: script "fetch:distros" exited with code 1
error: script "prebuild" exited with code 1
```

`bun run acceptance:mobile` ended with:
```text
[mobile] PASS: 46 passed, 0 failed
[mobile] wrote docs/mobile-report.md, docs/evidence/mobile-portrait.png, docs/evidence/mobile-landscape.png
```
Browser: Chromium 159.0.8154.6. It reported no overflow/clipping in portrait 390×844 or landscape 844×390; the guest reached Ready in 13,000 ms and produced 3 tool rows. Pane switching and subsequent landscape resize checks passed. The runner generated `docs/mobile-report.md` and portrait/landscape evidence screenshots.

### Important discrepancy (not a runner failure)

Although acceptance output says “PASS … every control reaches the 44 px touch floor,” the same output lists multiple visible controls with **36 px** dimensions (e.g. “Open the workspace menu,” “Debug: this browser,” “More workspace actions,” and “Send the prompt”), as well as a 38×36 px status button. Therefore the output does **not** substantiate that all visible buttons meet 44×44 px. Treat touch-target compliance as **unverified / apparent mismatch**, despite the script’s green summary. This is recorded as an observation, not an assertion that the app was changed or the runner failed.

## Overall

Automated unit/integration, typecheck, and build gates could not execute due to missing installed dependencies. The responsive browser acceptance script did execute successfully according to its own assertions (46/46), but its reported touch-floor pass conflicts with its recorded measurements. Install/restore dependencies and rerun the blocked gates; investigate the touch-target audit’s 36 px measurements before claiming full touch compliance.
