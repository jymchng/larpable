# Progress

## Active: read-only file viewer enhancements

Implemented so far in `src/ui/file-explorer.tsx`:
- Replaced plain-text `<pre>` display with read-only CodeMirror, line numbers and language modes for JavaScript/TypeScript, JSON, Markdown, CSS, HTML, and Python.
- Added line-wrap toggle, Markdown source/preview toggle, formatted collapsible JSON tree toggle, and download control.
- Added language, full-path, and byte-size metadata.
- Wired selected file size and viewer download callback in `src/ui/App.tsx`.
- Added initial viewer assertions in `tests/inspector-panel.test.tsx`.

Still to do before this goal is complete:
- Add image preview support for common image types and an honest unsupported-asset state.
- Run targeted tests; resolve any component/SSR issues.
- Review final diff and add focused assertions for the new viewer controls and preview cases.

Dependencies added for CodeMirror language modes in `package.json` and `bun.lock`.

## Completed immediately before this goal

The optional manual editor is implemented with CodeMirror, explicit enablement, dirty/save/revert behavior, conflict protection, and manual-change labeling. Targeted tests passed (16 tests).
