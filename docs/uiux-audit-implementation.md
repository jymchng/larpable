# UI/UX audit — implementation record (v0.5.0)

This is the implementation record for `prds/03-uiux-audit-enhancement-prd.md` (the
ten-specialist audit converted into a prioritised program). It maps every P1 and P2
requirement to what was implemented, what evidence exists, and what remains honestly open.
Nothing below is claimed beyond what a named file, test or script run shows.

The live-product situation of the audit session improved here: this program ran with the
dev server and Chromium available, so browser-level behaviour **was** exercised where the
sections below say so. Assistive-technology testing and physical-device testing remain
unrecorded, and every claim below is scoped accordingly.

---

## Stage A — Interaction correctness (P1)

**Requirement:** modal semantics true in keyboard interaction — Tab containment, background
inertness, focus restoration, Escape policy, stacked-overlay arbitration, suppressed global
shortcuts, pointer-based dismissal — with one shared primitive, not per-overlay traps.

**Implemented**

- `src/ui/modal-layer.ts` — the one primitive: a layer stack (`registerModalLayer`,
  `isTopmostModalLayer`, `hasOpenModalLayer`), focus discovery, Tab wrap (forward, backward,
  entry from outside, no-focusable-child pinning), capture-phase Escape (topmost layer
  only), capture-phase `pointerdown` dismissal with inside/surface, notification-exempt and
  nested-overlay discrimination, `inert` background sync (`data-modal-layer-root`,
  `data-modal-inert-exempt`), and the focus-return policy (invoker still exists → restore
  when focus would otherwise be lost; invoker gone → the browser's body fallback, pinned by
  a test rather than hidden).
- `src/ui/components/sheet.tsx` — rides the layer; the backdrop carries the layer root
  marker. Its previous declare-only `aria-modal` is now enforced.
- `src/ui/command-palette.tsx` — portaled to `document.body` (same clipping reasoning the
  sheet documents), rides the layer, Escape owned by the layer, backdrop dismissal switched
  from `mousedown` to the layer's capture-phase `pointerdown` (mouse, touch and pen), focus
  returns to whoever opened it (previously never restored).
- `src/ui/use-shortcuts.ts` — global chords stand down while any modal layer is open
  (including palette-open, so a modal is left only through its documented paths) and ignore
  keys during IME composition (`isComposing` / keyCode 229).
- `src/ui/components/toast.tsx` — the stack is portaled to `document.body` and marked the
  layer's one inert exemption, so notifications keep announcing while a modal is open, and
  a press on a pill dismisses the toast, not the modal. Pure markup split into `ToastStack`
  for the static tests.
- `src/ui/components/popover.tsx` — unchanged on purpose: it is the documented non-modal
  case, and a test now pins `aria-modal="false"`, no layer registration, and no inertness.

**Evidence**

- Unit: `tests/modal-layer.test.tsx` (21 tests — wrap both directions, entry from outside,
  no-focusable pinning, palette combobox wrap, inertness on/off and stacked roots, Escape
  arbitration in a two-sheet stack, backdrop press to the top layer only, Escape/shortcut
  leak prevention, focus return on Escape + close button across re-opens, opener-removed
  fallback, palette focus return, pointer dismissal paths, exempt-host press, shortcut
  standing-down rules, IME guard, popover non-modality). Existing suites
  (`tests/workspace-sheet.test.tsx`, `tests/command-palette.test.tsx`) pass against the new
  implementation.
- Browser: `scripts/a11y-evidence.ts` (`bun run evidence:a11y`) →
  `docs/evidence/a11y-behavior-report.md` — real Chromium traversal: Ctrl+K opens, `#root`
  carries `inert`, `elementFromPoint` over background chrome resolves inside the overlay,
  seven real Tab/Shift+Tab presses never leave the dialog, Escape closes and releases the
  background. Stamped with version/revision/browser/timestamp.
- Known limitation: screen-reader conformance is not claimed from any of this; no AT run
  was recorded.

## Stage B — Accessibility and mobile evidence (P1)

**Requirement:** reproducible evidence for rendered contrast, keyboard/focus/live-region/
reduced-motion behaviour, and mobile hit-target *dispatch* with provenance.

**Implemented and measured**

- **Contrast matrix** — `scripts/contrast-matrix.ts` (`bun run evidence:contrast`) →
  `docs/evidence/contrast-matrix.md` + `.json`. Parses both themes' tokens, converts
  oklch through the CSS Color 4 path, composites alpha sources over their real ground the
  way browsers do, and judges each pair *as used* against WCAG 2.2 thresholds.
  **58 pass · 0 FAIL · 4 exempt (inactive controls) · 6 documented exceptions** (the 1px
  hairline boundaries, with rationale).
  The matrix found four real failures that are fixed in this version:
  - light `--primary` 4.46:1 for text on the primary fill → darkened to `oklch(0.545 …)`,
    now 4.55:1;
  - light `--warning` 2.66:1 as an indicator → darkened to `oklch(0.645 …)`, now 3.05:1;
  - text-grade status hues: toast/badge/strip text sat on its own tint at 2.2–3.6:1 in the
    light theme → new `--success-text` / `--warning-text` / `--info-text` /
    `--destructive-text` tokens (darker in light, equal in dark), applied to the toast
    pills, the badge success/warning variants, the chat error strip, the environment
    panel's destructive strips, and the workspace status's warning chip. All tint-text
    rows now pass 4.5:1.
- **Behaviour evidence** — `scripts/a11y-evidence.ts` →
  `docs/evidence/a11y-behavior-report.md`: reduced-motion collapse measured from computed
  styles in both states (and the rule verified scoped, not blanket), the live-region
  inventory (toast host mounted before its first message, `aria-live="polite"`), focus
  visibility (real Tab → shell ring present, control inside the viewport), plus the modal
  checks listed in Stage A.
- **Touch dispatch** — `scripts/touch-dispatch-evidence.ts` (`bun run
  evidence:touch-dispatch`) → `docs/evidence/touch-dispatch-report.md` + `.json`. Every
  visible control at 390×844 and 844×390 receives a synthetic pointerdown at the visual
  centre, the inflated 44px target's centre, and four edge midpoints, through the real
  input pipeline (activation suppressed — the run observes, it does not operate). Verdicts:
  **20 controls · 120 probes · 0 findings**; 6 edge points won by a neighbour's own margin
  (adjacency, listed), 22 edge points falling into container chrome (listed).
  The run's first version *found a real defect*: the surface switcher's hit margins were
  painted over by the pane container below it — fixed with `relative z-10` on the switcher.
- **Provenance** — `scripts/mobile-acceptance.ts` now stamps its report (generated-at, app
  version, source revision, browser, orientations, scenario); the checked-in
  `docs/mobile-report.md` is marked historical until a run on the current tree
  regenerates it.

**Limitations, stated**: contrast is computed from tokens and documented composites, not
sampled from screenshots; AT announcements are not exercised; real-device dispatch (iOS
Safari / Android Chrome, safe areas, visual-viewport keyboard states) is unrecorded; both
evidence scripts record these limitations in their output.

## Stage C — First-run readiness and discovery (P1 + P2)

**Requirement:** at a disabled action, visible plain-language explanation and a direct
route to the canonical fix; Linux readiness and provider readiness explained as separate
prerequisites; prompt preserved through setup; additive early access to templates and
projects without redesigning Home.

**Implemented**

- `src/ui/readiness.ts` — a pure function over (machine status, support, provider problem)
  returning a structured notice: state sentence, next-step detail, and canonical actions.
  Five machine states each get their own copy; when the machine is ready but the provider
  is not, the notice says creation still works and only the agent waits, with an action to
  AI settings (the canonical provider owner). Machine facts stay in System Status; nothing
  is duplicated.
- `src/ui/discovery/stages.tsx` (`DiscoveryHero`) — the notice renders as a visible
  `role="status"` block under the composer with real navigation buttons
  (`readiness-action-status` / `readiness-action-provider`), never tooltip-only.
- `src/ui/App.tsx` — computes the notice from the same facts the status surfaces use; the
  actions navigate to System Status and AI settings.
- **Prompt preservation** — the composer's `disabled` now gates *submission*, not
  composition: the landing and workspace composers stay writable while the machine boots or
  a provider is missing, so a prompt typed before readiness is still there when it arrives
  (`src/ui/prompt-composer.tsx`, `src/ui/chat-panel.tsx`; `createFromPrompt` already
  carried a blocked submission's prompt into the workspace).
- **Additive early access** — two quiet hero shortcuts: "Start from a template" (in-page
  jump that scrolls and hands the gallery section focus, so the jump is announced — the
  section is focusable now) and "Your projects" (navigation to the canonical directory).
  The narrative's order is untouched; the gallery and Projects stay the only owners.
  The sidebar/palette "Browse templates" jump now focuses the section too.

**Evidence**

- Unit: `tests/first-run-readiness.test.tsx` (state copy per machine state, provider
  separation, action kinds, no provider mention while the machine is down; landing renders
  the notice and its actions); `tests/landing.test.tsx` (shortcuts, focus-on-jump,
  caller-gating); `tests/prompt-composer.test.tsx` + `tests/chat-panel.test.tsx`
  (writable-while-gated, send disabled, reason printed).
- **Deferred on purpose:** moderated first-run task testing (§6 P2's "validate before
  redesign") has not been run — there are no recorded participants. The early-access
  shortcuts are the PRD's additive-first option; the narrative itself is unchanged, and any
  structural change to Home remains blocked on evidence that does not yet exist. The
  terminology question (whether the switcher labels carry) is likewise an open hypothesis.

## Stage D — Consistency and operational honesty (P2)

**Implemented**

- **Shared text roles** — `text-role-meta` / `text-role-note` / `text-role-detail` defined
  once in `src/ui/globals.css` and applied to the shared surfaces that had drifted-prone
  copies (Sheet and Popover headings; the readiness notice). The inventory, the rules and
  the intentional exceptions live in `docs/component-roles.md`.
- **Sizing contract** — already existed in `src/ui/touch.ts` (visual 36px / hit 44px below
  `lg`, the `tap-target` utility, the inline exception); now documented as a contract with
  its checks in `docs/component-roles.md`, and *demonstrated* by the dispatch run above.
- **Honest ledgers** — this document; the DoD table's new §-rows below; the historical
  marking on `docs/mobile-report.md`.

**Not done here, on purpose** (scope discipline per PRD §8): no URL/history policy change,
no hidden-surface pausing, no persistence/guest/real-model claim changes — those are
separate validation work in the DoD ledger and remain open there.

---

## Verification summary

- `bun run typecheck` — clean (both configs).
- `bun run test` — full suite green (see CHANGELOG for the count at this revision;
  1508 → 1544+ tests as the program added suites).
- `bun run evidence:contrast` — 58 pass, 0 fail, 4 exempt, 6 documented exceptions.
- `bun run evidence:touch-dispatch` — 20 controls, 120 probes, 0 findings (stamped).
- `bun run evidence:a11y` — all behaviour checks pass (stamped).
- `bun run build` — clean production build.

## What this program does not claim

- WCAG conformance for the product: the matrix covers the token pairs the components use;
  a full conformance audit (every state, every viewport, AT testing) has not been run.
- Screen-reader behaviour: nothing here substitutes for an NVDA/VoiceOver run.
- Real-device touch behaviour: headless Chromium dispatch is evidence about the mechanism,
  not about a physical thumb on iOS.
- Any change to the persistence/guest/real-model ledger: those DoD rows stay open.
- Home structural redesign: deferred pending task evidence, per the PRD's own gate.
