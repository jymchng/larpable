# Workspace developer experience audit

## Overall assessment

The workspace has a coherent development loop: prompt → agent tool activity → build → preview, with files, terminal, and build records available alongside it. State ownership is deliberately centralized in `App` and the domain hooks/controllers; navigation hides panes rather than unmounting them. This is a strong basis for continuity, and the documentation records both implemented behavior and known gaps instead of treating planned capabilities as shipped.

## Workflow and surfaces

- **Home and chat:** Home’s composer and the workspace chat share a draft owned by `App`; submitting moves the prompt into the workspace flow. The chat exposes a stop action during a run, a live activity timeline, and expandable tool-call output. `src/ui/chat-panel.tsx:4–20, 64–70, 110–136`; `docs/ui-redesign.md:41–45`.
- **Dashboard and navigation:** The app has Home, Projects, Workspace, Settings, and System Status. The workspace composes agent, preview, inspector, and build output. On mobile, Agent, Preview, Files, and Tools are primary stages; Terminal is reachable through Tools and the drawer. `docs/ui-information-architecture.md:15–29, 95–113`; `docs/mobile.md:15–19, 49–64`.
- **Preview:** The preview is driven by the same environment/build wiring as the workspace; a successful build refreshes the preview with its build ID. `src/ui/App.tsx:117–138, 146–152`; `docs/definition-of-done.md:23–27, 31`. The documented acceptance evidence covers rendered modules, CSS/assets, and client-side routes. Preview element selection is explicitly not shipped. `docs/ui-redesign.md:84–85, 116–121`.
- **Files and Changes:** The file view reads the guest filesystem, refreshes periodically, and supports manual refresh; file contents are read at call time. Changes are inferred from successive listings, not agent claims. `src/ui/use-workspace-files.ts:4–19, 28–65`. The change list is capped at 50 observations; it is a “what changed” view, not a durable event log. `src/ui/use-workspace-files.ts:64–65`.
- **Terminal:** The terminal provides real guest ptys, tabs, and shell semantics; its DOM location is preserved because moving a live pty would tear down the session. `src/ui/terminal-panel.tsx:1–21`; `docs/workspace-overhaul-report.md:35–38`. Terminal remains in the Agent pane on desktop and has a focused mobile stage. `docs/ui-information-architecture.md:73–81`; `docs/mobile.md:35–40`.
- **Build and diagnostics:** Build output is the bottom panel’s single responsibility and includes session history from the build manager. Diagnostics have one canonical destination, System Status; the workspace status chip is a summary that navigates there. `src/ui/bottom-panel.tsx:1–15`; `docs/ui-information-architecture.md:35–40, 52–65`.
- **Project switching:** Projects is the canonical place for project CRUD; the workspace header selector switches projects without leaving the workspace. `docs/ui-information-architecture.md:20, 38, 101–107`; `src/ui/dashboard.tsx:95–109`. The selector intentionally does not offer rename/delete actions; those remain in Projects. `docs/workspace-overhaul-report.md:46–49`.

## Continuity, state, and execution visibility

Surface and mobile-stage navigation preserve ongoing activity because panes remain mounted and CSS controls visibility. That includes streaming chat, builds, terminal sessions, and conversation state. `docs/ui-redesign.md:13–21`; `docs/ui-information-architecture.md:25–29`; `docs/mobile.md:33–44`. The workspace component also documents that the inspector and build panel stay mounted when hidden. `src/ui/dashboard.tsx:70–87`.

Preferences such as theme, layout, inspector tab/visibility, and bottom-panel visibility persist; the shared prompt draft and file/change view are not persisted. `docs/ui-redesign.md:35–49`. Execution visibility is split sensibly: live agent status/activity and expandable tool output in chat, persistent build status/history in Build, and an overall health summary that links to detailed diagnostics. `src/ui/chat-panel.tsx:110–136`; `src/ui/bottom-panel.tsx:11–15`; `docs/ui-information-architecture.md:39–47`.

## Known limitations and caveats

- **Project persistence is not fully proven across reloads.** The Definition of Done marks this open: IndexedDB behavior is tested, but a browser reload demonstrating that project files and `netlify.toml` persist is not recorded. `docs/definition-of-done.md:35, 67–73`.
- **Real-model execution evidence is absent.** End-to-end creation/recovery is evidenced with demo and mock providers; a real-model run is gated and unrecorded. `docs/definition-of-done.md:28–30, 74–75`.
- **Guest/integration suite remains gated**, and the recorded Next.js guest run is stale and needs rerunning. `docs/definition-of-done.md:38, 72–73`.
- **Some UI capabilities are deliberately absent:** preview element selection, attachments, and mobile file actions are not shipped; mobile files are reachable, but file operations are not exposed as per-file UI actions. `docs/ui-redesign.md:82–85, 116–121`; `docs/workspace-overhaul-report.md:123–127`.
- **Mobile audit evidence has changed over time.** `docs/ui-redesign.md` records an earlier run with 40 passed / 6 failed, while the later v0.4 workspace report records 46 passed / 0 failed. The latter attributes the earlier defects to the preceding IA remediation and notes fixes. Treat these as dated results, not contradictory claims about one run. `docs/ui-redesign.md:87–112`; `docs/workspace-overhaul-report.md:95–114`.
- **Transient build instability has been observed:** an EROFS build failure under WASM memory pressure passed on immediate rerun. `docs/workspace-overhaul-report.md:128–129`.
- **Mobile Tools retains the desktop inspector tab strip**, and sheet drag-to-dismiss is intentionally omitted. `docs/workspace-overhaul-report.md:116–132`.
- **Project cards do not show build state or captured thumbnails** because the project metadata/store does not provide those facts and there is no screenshot service. `docs/ui-information-architecture.md:82–88`.

## Evidence scope and caveat

The repository documents successful typecheck, unit tests, production build, UI acceptance, preview acceptance, and the later mobile acceptance run. The workspace report lists 1,501 tests passed / 8 skipped, 46 mobile checks passed, 27/27 UI acceptance, and 68 visual QA assertions. These are recorded project evidence, not a fresh execution in this audit. `docs/workspace-overhaul-report.md:95–104`.

## Synthesis

The workspace is designed to keep the developer’s workflow intact while moving among chat, preview, files, terminal, build, and diagnostics; mounted panes and shared controllers support continuity, and the UI exposes execution through activity timelines, tool output, build history, and health summaries. The clearest remaining uncertainties are verified project survival across reloads, real-model end-to-end behavior, and the gated guest suite; several intentional product gaps and one transient build failure are also documented.
