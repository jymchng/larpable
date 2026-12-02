# Progress

## Active: read-only file viewer enhancements

Implemented so far in `src/ui/file-explorer.tsx`:
- Replaced plain-text `<pre>` display with read-only CodeMirror, line numbers and language modes for JavaScript/TypeScript, JSON, Markdown, CSS, HTML, and Python.
- Added line-wrap toggle, Markdown source/preview toggle, formatted collapsible JSON tree toggle, and download control.
- Added language, full-path, and byte-size metadata.
- Wired selected file size and viewer download callback in `src/ui/App.tsx`.
- Added JPEG/PNG/GIF/WebP/AVIF/BMP inline previews for files up to the existing viewer-size limit; unsupported binary assets keep an explanatory message.
- Added initial viewer assertions in `tests/inspector-panel.test.tsx`.

Verification: `git diff --check` succeeded; `bun run test -- tests/inspector-panel.test.tsx tests/file-operations.test.ts` passed (16 tests). CodeMirror emits expected SSR `useLayoutEffect` warnings in static-markup tests; tests pass. The repository instructions prohibit routine `bun run typecheck`, so it was not run.

Remaining: inspect final diff and ensure the test coverage/status are accurate. A separate queued request asks to convert editor-header text controls into icon-only buttons.

## Completed immediately before this goal

The optional manual editor is implemented with CodeMirror, explicit enablement, dirty/save/revert behavior, conflict protection, and manual-change labeling. Targeted tests passed (16 tests).
