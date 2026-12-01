# Claude Code instructions

## Subagent use

- Use subagents by default for project work. For every non-trivial task, delegate at least one independent workstream when subagents are available; split implementation, research, testing, and review across agents when those parts are independent.
- For a genuinely trivial, single-step request, or when subagents are unavailable/prohibited, proceed directly and briefly state why delegation was not useful or possible.
- The foreground agent remains responsible for task scope, permissions, integration, reviewing all subagent changes, running appropriate verification, reconciling conflicting results, and communicating limitations. Delegation does not count as validation.
- Give each worker a narrow, non-overlapping file/area scope and the relevant acceptance criteria. Collect every worker result before recording completion; do not guess pending results or repeatedly poll.

## TypeScript checks

- Do not run `bun run typecheck` during routine agent work; it is slow in this repository.
- The Git Husky pre-commit hook runs the typecheck automatically before commits. Keep that hook enabled and do not bypass it.
