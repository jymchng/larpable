# Current goals

Workflow goal list as of 2026-11-18. This file is a project-side snapshot; the workflow's live goal list remains authoritative.

1. **[verified] Complete and verify the ChatPanel composer upgrade.** Auto-growing multiline input capped at 160px with internal scrolling; Enter submits by default, Shift+Enter inserts a newline, accessible composer toggle changes Enter to newline; preserve IME handling and existing send gating; focused interaction/growth regression tests.
2. **[verified] Confirm draft persistence and validate mobile layout.** Confirm draft retention across Workspace Agent/Preview tabs; validate mobile navigation, visual-viewport keyboard resizing, safe-area layout; make necessary fixes and add focused tests.
3. **[active] Implement remaining Agent Composer capabilities supported by runtime APIs.** Responsive action bar/overflow; backend-backed model selection; permission-respecting tool selection; slash suggestions restricted to real commands; correct send/stop/composer states. Document unsupported features, including optional voice and attachments.
4. **[pending] Preinstall `uv` into the unkernel environment.** Integrate with image/build and add focused verification.

## Decisions recorded for goal 3

- The model selector should use an extensible set of model IDs, initially containing only `openrouter/free`.
- Tool permissions should be per-session enable/disable, with all current tools enabled initially.
- User requested at least 20 slash-command suggestions/actions. Candidate commands discussed: `/clear`, `/stop`, `/help`, `/new`, `/model`, `/tools`, `/status`, `/settings`, `/preview`, `/agent`, `/files`, `/changes`, `/build`, `/terminal`, `/theme`, `/export`, `/retry`, `/undo`, `/compact`, `/explain`.
- `@mentions` should suggest files through the existing guest file-listing API and insert a selected path reference into prompt text (not attach file contents).
5. **[pending] Implement explicit `! <bash>` composer shortcut.** Execute the remainder in the guest terminal, then send both command and captured output to the agent, with error/cancellation handling and focused tests.
6. **[pending] Make Enter always insert a newline in both composers.** Send only through the Arrow button; remove conflicting Enter-submit toggle and revise interaction tests.
