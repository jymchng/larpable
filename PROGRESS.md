# Progress

PRD queue (in order): 05 connectors → 06 composer & explorer → 07 browser & port forwarding →
08 terminal & process manager → 09 concurrent agents. All five are saved in `prds/`.

## Done: PRD 05 — Connectors platform (2026-12-02)

Scope amendment from the user: Larpable ships **no** built-in connectors; every connector is an
MCP server the user adds and connects (no auth, API key, or MCP OAuth with a public client).

- `src/connectors/`: core (types, errors, naming, registry, permissions, manager), runtime
  (dispatcher, agent tools, approvals broker, untrusted-content envelope), MCP client on the
  official SDK (Streamable HTTP, schema validation, permission classification), credential vault
  in a worker (memory only, origin-bound, no redirects), MCP OAuth (PKCE, DCR, RFC 8707), server
  URL policy, IndexedDB metadata repository, UI (directory, add/connect dialogs, details,
  connected apps, activity log, approval and connect-request cards, composer control).
- Agent integration: per-turn `dynamicTools` in `src/agent/session.ts`; connectors section in the
  system prompt; `useAgentChat` takes `connectors` + `sessionId`.
- Old `src/agent/mcp/*` removed. Docs: `docs/connectors.md`, `docs/security.md` §11.
- Verified: 407 connector tests, 94.9% line coverage of `src/connectors/**`; end-to-end security
  tests (credential never reaches the model/transcript/storage/guest; injection envelope;
  approval gating). Browser acceptance in Chromium against https://lauren-py.dev/api/mcp passes
  7/7 (`bun run acceptance:connectors`, screenshots in `docs/evidence/connectors/`): add →
  connect → review tools → save → agent calls the connector tool and answers.
- Typecheck (`bun run typecheck`) passes. Three pre-existing type errors on the previous HEAD were
  fixed minimally (dead `theme` props in `dashboard.tsx`, a read-only ref in
  `file-explorer.tsx`, a narrowed `server` in `scripts/composer-responsive-acceptance.ts`).
- Known: 24 UI tests (surface, debug-popover, first-run-readiness, landing TemplateGallery,
  status-dot, dashboard-regions, workspace-sheet) already failed on the previous HEAD and still do.

## In progress: PRD 06 — Composer & Workspace Explorer

Contracts written: `src/workspace/types.ts` (WorkspaceService, events with origin, versions,
search), `src/workspace/intents.ts` (Explorer ↔ Composer bus), `src/composer/types.ts` (draft,
attachments, modes, queue, commands, context resolution), `tests/workspace/memory-service.ts`.
Workers: workspace service, Explorer/editor, Composer. Lead: agent modes (read-only tool set for
Plan/Ask), message queue in the chat controller, App wiring, file references in tool activity,
browser acceptance.

## History

### Active: read-only file viewer enhancements

Implemented so far in `src/ui/file-explorer.tsx`:
- Replaced plain-text `<pre>` display with read-only CodeMirror, line numbers and language modes for JavaScript/TypeScript, JSON, Markdown, CSS, HTML, and Python.
- Added line-wrap toggle, Markdown source/preview toggle, formatted collapsible JSON tree toggle, and download control.
- Added language, full-path, and byte-size metadata.
- Wired selected file size and viewer download callback in `src/ui/App.tsx`.
- Added JPEG/PNG/GIF/WebP/AVIF/BMP inline previews for files up to the existing viewer-size limit; unsupported binary assets keep an explanatory message.
- Added initial viewer assertions in `tests/inspector-panel.test.tsx`.

Verification: `git diff --check` succeeded; `bun run test -- tests/inspector-panel.test.tsx tests/file-operations.test.ts` passed (16 tests). CodeMirror emits expected SSR `useLayoutEffect` warnings in static-markup tests; tests pass. The repository instructions prohibit routine `bun run typecheck`, so it was not run.

Remaining: inspect final diff and ensure the test coverage/status are accurate. A separate queued request asks to convert editor-header text controls into icon-only buttons.

### Completed immediately before this goal

The optional manual editor is implemented with CodeMirror, explicit enablement, dirty/save/revert behavior, conflict protection, and manual-change labeling. Targeted tests passed (16 tests).
