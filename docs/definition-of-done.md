# Definition of Done

PRD §21's checklist, with the evidence for each line. Three words are used precisely:

- **Met** — the behaviour was exercised and the result recorded; the evidence column names
  the file, test or command output.
- **Met, with a limitation** — it works, and the limitation is stated rather than hidden.
- **Open** — it is not proven yet. The evidence column says what is missing.

No line is marked Met on the strength of "the code exists". Last reviewed 2026-11-30
(the IA remediation's own acceptance lines are in `docs/ui-information-architecture.md`).

| # | §21 item | Status | Evidence |
| --- | --- | --- | --- |
| 1 | unkernel boots successfully | Met | Browser: "the guest booted to Ready — 5506 ms" in `docs/evidence/ui-acceptance.txt`; Node backend: "Alpine booted in 613 ms" in `docs/feasibility-report.md`; production: `docs/evidence/production-boot.png` |
| 2 | Linux commands execute | Met | Feasibility probe "Execute shell commands — uname and /etc/os-release both succeeded (exit 0/0)"; the in-app self-test asserts `uname -a` shows aarch64 (`src/env/self-test.ts`, `tests/self-test.test.ts`) |
| 3 | Filesystem operations work | Met | Feasibility "Host-mounted filesystem round-trip — host → guest and guest → host both visible without a remount"; `tests/fs-bridge.test.ts`, `tests/unkernel-environment.test.ts` |
| 4 | JavaScript runtime works | Met | "node v26.13.1, npm 11.20.0" in `docs/evidence/runtime-bootstrap-guest.json`; runtime panel shows the detected versions |
| 5 | Bun works or a documented fallback exists | Met, with a limitation | Debian: `bun --version` → 1.4.5, 67 packages installed in 41.9 s, `bun run build` in 143.8 s (`docs/evidence/build-guest.json`). Alpine: exit 127 (`docs/feasibility-report.md`), so Node + npm is the fallback. The measured reason is in `src/runtime/bootstrap.ts` and the README's "toolchain" section |
| 6 | Dependencies install inside Linux | Met | `docs/evidence/build-guest.json` — install exit 0, 41.9 s, 67 packages; `docs/evidence/nextjs-guest.txt` — 22 packages in 76–141 s |
| 7 | React applications can be generated | Met | `tests/scaffold.test.ts`; the scaffold used in `docs/evidence/build-guest.json` is the `react-ts` template |
| 8 | Production builds execute inside Linux | Met | `docs/evidence/build-guest.json` — `bun run build`, exit 0, 143.8 s, `dist/index.html` 0.39 kB + hashed assets |
| 9 | Build artifacts are accessible to the browser | Met | `docs/preview-browser-report.md` — the guest's `dist/` is listed, published to the worker, and served at `/__preview__/b-19w7puy/` |
| 10 | Website previews render in a sandboxed iframe | Met | `src/preview/sandbox.ts` + `tests/preview-frame.test.tsx` (sandbox string, no top-navigation/popups/modals/downloads); browser: `docs/evidence/preview-browser-desktop.png`, `preview-browser-mobile.png` |
| 11 | JavaScript modules load correctly | Met | `docs/preview-browser-report.md` — "the build's module executed inside the iframe: #answer reads "42"" |
| 12 | CSS and assets load correctly | Met | `docs/preview-browser-report.md` — "computed body background is rgb(18, 52, 86), expected rgb(18, 52, 86)"; the UI acceptance run's mobile check also reads the built page's own text inside the frame |
| 13 | Client-side routing works | Met | `docs/preview-browser-report.md` — "the deep link keeps its own path: #route reads "/__preview__/b-19w7puy/app/editor""; `tests/preview-routing.test.ts`, `tests/preview-browser.test.ts` (`pathFromFrameUrl`) |
| 14 | LLM can autonomously create websites | Met, with a limitation | The demo provider drives the real tools end to end in the browser (`docs/evidence/ui-acceptance.txt`, 25/25: prompt → 3 `write_file` rows → build → preview); the same procedure is asserted against the mock provider in `tests/agent-workflows.test.ts` ("ends with a validated netlify.toml, a successful build and a preview of that build"). A run against a *real* model is gated behind `LARPABLE_GUEST_TESTS=1` plus a key and has no recorded evidence yet |
| 15 | LLM can modify existing websites | Met, with the same limitation | `tests/agent-workflows.test.ts` — "rebuilds, republishes under a new id, and preserves the rest of the page" |
| 16 | LLM can recover from build failures | Met, with the same limitation | `tests/agent-workflows.test.ts` — "fails, reads the compiler, fixes the source, rebuilds and publishes the new build", and "reports a build that fails again as still failing, rather than looping silently" |
| 17 | Preview refreshes after successful builds | Met | Build-id routing (`src/preview/build-id.ts`, `tests/preview-build-id.test.ts`) plus the pane's reload path (`src/ui/App.tsx` → `preview.refresh(buildId)`); `docs/evidence/ui-acceptance.txt` — "reload loads a fresh document at the same URL" |
| 18 | `netlify.toml` is generated automatically | Met | `src/netlify/generator.ts`, `tests/netlify-generator.test.ts`, `tests/netlify-flow.test.ts`; guest-side write in `docs/evidence/netlify-guest.json` |
| 19 | Netlify configuration matches the actual project | Met | `tests/netlify-matrix.test.ts` — every framework × package-manager pair (6 × 3) is checked for command spelling, publish directory and SPA decision |
| 20 | Netlify configuration validation works | Met | `tests/netlify-validator.test.ts`, `tests/netlify-verdict.test.ts`; issues are returned to the agent, which corrects the file |
| 21 | Projects persist across sessions | Open (partly evidenced) | CRUD, path boundaries and metadata round-trip are unit-tested (`tests/project-manager.test.ts`) against `IndexedDbProjectStore`, and the guest's data disk is proven to survive a reboot (`docs/evidence/runtime-bootstrap-guest.json`, `reused: true`). A full browser reload showing a project file and its `netlify.toml` still present is not recorded — tracked as work |
| 22 | UI remains responsive during execution | Met | `docs/evidence/ui-acceptance.txt` — during a real 15.8 s build: 16,721 frames, max gap 67 ms, **0 gaps over 250 ms**, 3 long tasks, longest 59 ms (regenerated by the UI-transformation tree) |
| 23 | Unit tests pass | Met | `bun run test` — **104 files passed, 7 skipped (guest), 1,475 tests passed**, 8 skipped. `bun run typecheck` exits 0 and `bun run build` succeeds on the same tree. The 1,362-test pre-transformation suite is unchanged and green inside that total |
| 24 | Integration tests pass | Open (gated, evidence per file) | The guest suite runs only with `LARPABLE_GUEST_TESTS=1` (Node ≥ 24 + the Debian image). Recorded results exist per area — `docs/evidence/build-guest.json`, `runtime-bootstrap-guest.json`, `netlify-guest.json`, `preview-guest.md`, `nextjs-guest.txt` — but the Next.js guest run is stale (its runtime line reads `warm.warm is not a function`) and needs a re-run |
| 25 | End-to-end tests pass | Met, with a limitation | The demo-provider end-to-end run is recorded and green on the transformed UI (`docs/evidence/ui-acceptance.txt`, 27/27, now including the landing surface and surface navigation, prompt → tools → build → preview). A real-model end-to-end run is gated and unrecorded |
| 26 | Security limitations are documented | Met | `docs/security.md` — the ten §15 controls, the §16 failure table, and five named limitations (origin storage shared with the preview, no approval gate, Wisp visibility, WebAssembly is not a security boundary, dev-server exposure) |
| 27 | README and changelog are updated | Met | `README.md` (setup, interface, architecture, unkernel notes, Wisp caveat with a self-hosted option, security summary, docs index) and `CHANGELOG.md` |

## UI transformation (`prds/02-ui-transformation-prd.md`) — status

The UI PRD's §23 acceptance list is tracked in
[`docs/ui-redesign.md`](ui-redesign.md), next to the surfaces' map and the deliberate
deviations. The short form, with evidence:

- **Met and evidenced** — landing surface with composer, suggestions, templates and
  project cards; surface navigation that never drops state; the workspace's inspector
  (Files/Changes/Environment/Diagnostics) and bottom panel (Build/Diagnostics); layout
  presets; persisted preferences with a pre-paint theme; markdown replies with a live
  activity timeline; the settings page; the command palette and shortcuts. Evidence:
  1,475 unit tests (`bun run test`), `acceptance:ui` **27/27**
  (`docs/evidence/ui-acceptance.txt`), `acceptance:preview` **19 checks**
  (`docs/preview-browser-report.md`), typecheck and production build clean.
- **Met, with a limitation** — the mobile run (`docs/mobile-report.md`) passes 40 checks
  and fails 6, all in the touch-floor audit, decomposed in `docs/ui-redesign.md`: a
  transient toast over secondary chrome during the sample window, and the hit-probe
  reporting disabled controls (which are `pointer-events: none` by design). The real
  defects the audit exposed — a 2 px horizontal overflow and a 20 px terminal close
  control — are fixed on this tree.
- **Not shipped, stated rather than hidden** — preview element selection (§8.5, gated on
  its own feasibility assessment), a mobile files surface, attachment support, and
  reserved toast space on phones.

## What is still open, and where it is tracked

Nothing below is claimed anywhere in the README or the docs as working.

- **Project persistence across a page reload (#21)** — the browser proof is missing.
- **The gated guest/integration suite (#24)** — the Next.js guest test needs a re-run under a
  longer-lived runner; its last recorded line is a stale API call, not a result.
- **Real-model end-to-end (#14–#16, #25)** — the workflow is proven with the demo and mock
  providers; a paid-model run is opt-in and has no recorded transcript.
- **Approval gates for sensitive operations** — designed, not built (`docs/security.md` §10).
- **The provider key in origin storage** — a previewed page can read `localStorage`; the fix
  is to stop persisting the key or serve the preview from another origin.
- **Production deployment checks** — the deployed site boots and the preview renders
  (`docs/preview-browser-report.md`, 17/17 against `https://larpable.netlify.app`), while the
  `/distros/*` cache rules still need a post-deploy verification.

## UI/UX audit enhancement (`prds/03-uiux-audit-enhancement-prd.md`) — v0.5.0 status

The audit program's own acceptance lines (§11), with evidence. Full record:
[`docs/uiux-audit-implementation.md`](uiux-audit-implementation.md).

| §11 item | Status | Evidence |
| --- | --- | --- |
| Sheet + command palette meet the documented modal focus/background contract, with automated and browser keyboard evidence | Met | `src/ui/modal-layer.ts`; `tests/modal-layer.test.tsx` (21 tests); browser keyboard run in `docs/evidence/a11y-behavior-report.md` |
| Focus return, accessible naming, dismissal, nested-overlay policy, non-modal popover behaviour tested | Met | Same suite: focus return across Escape/close-button/re-open, opener-removed fallback pinned, two-sheet arbitration, popover pinned non-modal (`aria-modal="false"`, no layer, no inertness) |
| Contrast matrix covers representative rendered states in both themes; no unexplained applicable failures remain | Met, with documented exceptions | `docs/evidence/contrast-matrix.md` + `.json` (58 pass, 0 FAIL, 4 exempt inactive, 6 hairline exceptions with rationale); four real failures fixed (light primary, light warning, text-grade status hues) |
| Keyboard, focus visibility/not-obscured, live-region, reduced-motion checks recorded with limitations | Met, with limitations | `docs/evidence/a11y-behavior-report.md` (stamped); AT (NVDA/VoiceOver) behaviour not exercised — stated in the report |
| First-run copy distinguishes Linux creation readiness from provider execution readiness; prompt preserved through recovery | Met | `src/ui/readiness.ts` + `tests/first-run-readiness.test.tsx`; composers writable while gated (`tests/prompt-composer.test.tsx`, `tests/chat-panel.test.tsx`) |
| Home task discovery and terminology grounded in task testing, or explicitly hypotheses/deferred | Open (explicitly deferred) | No moderated task run exists; the PRD's additive option shipped (hero shortcuts, focus-handed template jump — `tests/landing.test.tsx`); structural changes stay blocked on evidence |
| Mobile report distinguishes visual and interactive bounds, validates dispatch, includes provenance | Met for the dispatch layer | `docs/evidence/touch-dispatch-report.md` + `.json` (stamped; 20 controls, 120 probes, 0 findings, adjacency/chrome listed); `scripts/mobile-acceptance.ts` now stamps its report; the checked-in `docs/mobile-report.md` is marked historical |
| Shared visual role/sizing changes preserve the discovery/workspace distinction and pass regression review | Met | `docs/component-roles.md` inventory; text roles applied to Sheet/Popover/readiness notice; full suite + build green |
| Hidden-surface lifecycle and URL/history decisions documented and evidence-backed | Open (unchanged scope) | Deliberately not touched in v0.5.0 (PRD §8 sequencing); the open rows below remain the trackers |
| New acceptance claims reproducible and dated; open persistence/guest/real-model evidence not relabeled | Met | Evidence scripts stamp version/revision/browser/viewport/time; the open rows below are unchanged |
| Canonical destination ownership and real execution/build/preview behaviour intact | Met | Readiness notice and shortcuts only link to System Status / AI settings / Projects; no owner moved or duplicated; full suite and build green |
| Documentation and evidence ledger updated; no unsupported capability represented as shipped | Met | `docs/uiux-audit-implementation.md`, this table, the historical note on `docs/mobile-report.md` |

## Re-running the evidence

```bash
bun run typecheck && bun run test && bun run build   # the three gates
bun run acceptance:ui                                # prompt → tools → build → preview, frame gaps
bun run acceptance:preview                           # guest build → worker → iframe, CSS/JS/deep link
LARPABLE_GUEST_TESTS=1 bun run test:guest            # in-guest install/build/netlify/e2e
bun run feasibility                                  # the measured probes behind docs/feasibility-report.md
bun run evidence:contrast                            # rendered contrast matrix, both themes
bun run evidence:touch-dispatch                      # where presses actually land, stamped
bun run evidence:a11y                                # browser keyboard/motion/live-region evidence
```
