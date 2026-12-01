# Dependencies and regression risk analysis

## Dependency graph

```text
                         ┌─ STAGE-TYPE ──────────────┐
QA-BASE ─ VIEWPORT-AUDIT ├─ TOUCH-VERIFY ────────────┼─ FINAL CAPTURES ─ RELEASE-REGRESSION
                         └─ TARGETED FIXES ─ VISUAL ─┘
```

`STAGE-TYPE` can be implemented independently, but final regression must include it. QA-BASE is a prerequisite for credible viewport/touch evidence. Responsive fixes depend on reproduced failures, not on inferred defects. Final captures must reflect the final revision.

## Principal risks and mitigations

| Risk | Likelihood / impact | Affected behavior | Mitigation / regression check |
|---|---|---|---|
| Workspace stage changes unmount panes or lose active work | Medium / High | Agent, terminal, preview, selected files | Keep CSS visibility and mounted state. Test chat draft/activity, terminal session/scroll, preview and file selection before/after repeated stage changes and resize. |
| Breakpoint edits damage desktop split, inspector or bottom panel | Medium / High | Workspace and desktop quality | Preserve current 1024px transition absent measurement. Screenshot/interact at 1023/1024/1025 and 1280/1440/1920; verify split presets and resizable panes. |
| Enlarged hit regions overlap or intercept adjacent controls | Medium / Medium | Stage nav, preview toolbar, send/dismiss | Probe center and all edges; assert exactly one intended dispatch; inspect spacing and scroll gesture behavior. Keep compact visuals only when effective hit target works. |
| Global overflow fixes clip content or disable intended code/preview scroll | Medium / High | All surfaces, terminal, preview | No blanket `overflow-x:hidden`; identify owning container. Test page-level overflow separately from intentional terminal/preview scrollers and ensure full scroll reachability. |
| Fixed/sticky navigation obscures content, focus, composer or keyboard | Medium / High | Phone shell, forms, chat, overlays | Exercise safe-area and virtual keyboard states; scroll last item/focused control above chrome; short-landscape checks. Prefer visual-viewport-aware sizing and bounded scroll regions. |
| Overlay behavior breaks focus or dismissal on touch/keyboard | Medium / High | Dialogs, sheets, popovers, palette | Test focus entry/containment/restoration, Escape, explicit close/back, inert background, viewport repositioning and keyboard-open scroll. Preserve nonmodal popover semantics. |
| Responsive duplicate nav remains exposed to screen readers/tab order | Medium / Medium | App shell | Test accessibility tree and tab sequence at each layout mode; hide inactive representation from both visual and assistive navigation. |
| Settings/provider or project action reflow hides function/feedback | Low-Medium / High | Settings, Projects | Test all fields/actions at 320px and keyboard-open; retain labels, errors, confirmation and saved state. Do not expose credentials in URLs/screenshots. |
| Visual refinement drifts from established tokens or harms desktop | Medium / Medium | Whole application | Reuse current tokens/components; compare before/after captures in both themes and on phone/tablet/desktop; reject unsubstantiated broad redesign. |
| Guest/browser limitations block full workflow verification | High / Medium | Linux boot, build, preview, diagnostics | Mark exact surface/action unavailable and reason; test surrounding UI states and rely on source/tests only as clearly labeled evidence. Never report as passed. |
| Baseline build/test constraints or flaky long browser run obscure regressions | Medium / Medium | CI/release | Baseline: 1,536 passed, 8 skipped; build passed; typecheck failed pre-existing. Run checks separately; keep guest integration skips explicit; ensure automation lifecycle exceeds startup/navigation time. |

## Regression guardrails

- Preserve all five application surfaces and every workflow enumerated in `01-interrogation/route-screen-workflow-inventory.md`.
- Preserve four phone surface destinations and five Workspace stages; Tools retains menu/inspector/build.
- No mobile breakpoint may discard persistent state, remove settings/diagnostics or make command palette the only access route.
- Preserve theme tokens, reduced-motion behavior, focus-visible styling, safe-area variables and sandbox/security boundaries.
- Distinguish intentional horizontal scroll (terminal/code/preview) from unintended document overflow.
- Re-run test suite and build independently from typecheck; baseline skips and known failures are not to be silently reclassified.