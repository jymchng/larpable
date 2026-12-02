# Current goals

Workflow goal list snapshot; the live workflow goal list remains authoritative.

1. **[verified] Composer interaction upgrade.** Auto-grow with capped height, Enter/Shift+Enter behavior and accessible mode toggle; preserve IME handling and send gating.
2. **[verified] Draft persistence and mobile composer layout.** Validate Workspace tab persistence, mobile navigation, visual viewport, and safe areas.
3. **[verified] Agent Composer capabilities supported by runtime APIs.** Responsive actions, model/tool selection, real slash suggestions, send/stop states, and documentation of unsupported voice/attachments.
4. **[postponed] Preinstall `uv` in the unkernel environment.** Integrate with image/build and add focused verification.
5. **[verified] `! <bash>` composer shortcut.** Execute in the guest terminal and send command plus captured output to the agent, with error/cancellation handling.
6. **[verified] Button-only composer submission.** Enter inserts a newline; send occurs through the Arrow button; remove the Enter-submit toggle.
7. **[postponed] Remaining Agent Composer PRD work.** Backend model discovery, functional slash commands, per-session permission-respecting tool toggles, and documentation of unsupported features.
8. **[verified] Browser-level composer verification.** Responsive action bar and overflow behavior across desktop/mobile, including safe-area fit.
9. **[verified] Backend-discovered AI settings models.** Include loading/error/fallback handling and settings UI coverage.
10. **[verified] Slash-command behavior.** Implement the promised behavior for all 20 commands, including ZIP export, terminal and help behavior; add per-command dispatch coverage.
11. **[postponed] File explorer operations.** Create files/directories; rename, delete, duplicate, move, and copy paths/content; download files and directory ZIPs; upload files/directories. Confirm destructive operations.
12. **[active] Read-only file viewer enhancements.** Syntax highlighting, line numbers, wrapping, copy/download and metadata; Markdown and JSON views; common image previews. Implementation is in progress; see `PROGRESS.md`.
13. **[verified] Optional manual file editor.** Preserve read-only default; explicit enablement, dirty state, save/revert, clear manual-vs-agent changes, and conflict protection.
14. **[pending] Changes tab improvements.** Group added/modified/deleted/renamed files, Git-style indicators and counts, inspect highlighted diffs in unified/side-by-side modes, and show empty state.
15. **[pending] Editor-style file tabs.** Keep multiple files open, switch without losing context, show filename/type and modified state, close one/all, persist across Workspace sections, and horizontally scroll on mobile.
16. **[pending] Desktop IDE layout.** Resizable/collapsible explorer beside viewer, draggable resizing, shortcuts, and multiple file tabs.
17. **[pending] File explorer feedback states.** Loading/refreshing, empty directory/project, no results/selection, load failures, unsupported previews, and in-progress operations.
18. **[pending] Agent-to-explorer synchronization.** Detect agent-generated changes, refresh the tree automatically, highlight and navigate to changed files, keep Changes as the review source of truth, show activity feedback, and avoid interrupting inspection. Distinguish agent changes from manual operations.
19. **[pending] Mobile-first file explorer.** Separate full-screen tree/viewer views with back navigation; keep common actions reachable and touch-friendly; support long-press context menus; prevent horizontal overflow; horizontally scroll breadcrumbs/tabs; preserve bottom navigation.
20. **[pending] Editor-style file tabs (follow-up).** Maintain multiple open files across Workspace sections, show type and unsaved/modified indicators, close individual/all tabs, and provide a horizontally scrollable mobile strip.

## Decisions recorded for Agent Composer work

- The model selector uses an extensible set of model IDs, initially containing only `openrouter/free`.
- Tool permissions are per-session enable/disable, with current tools enabled initially.
- The 20 slash commands are `/clear`, `/stop`, `/help`, `/new`, `/model`, `/tools`, `/status`, `/settings`, `/preview`, `/agent`, `/files`, `/changes`, `/build`, `/terminal`, `/theme`, `/export`, `/retry`, `/undo`, `/compact`, and `/explain`.
- `@mentions` are not required by the current authoritative composer goal unless explicitly added later.

22. **[pending] Mobile Harness tool descriptions.** Fix truncation in Settings → Harness → Tools and verify responsive layout.
23. **[pending] File editor header controls.** Use accessible icon-only buttons instead of text buttons and verify labels/actions.
