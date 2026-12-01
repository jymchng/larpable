# CLAUDE.md

Claude Code specifics for `{{project_name}}`. The rules live in [`AGENTS.md`](AGENTS.md)
and are not repeated here — read that file first. This one only says what a Claude session
should do differently.

## Working rhythm

1. `uv run nox` once before you change anything. A red baseline you did not cause is worth
   knowing about before you touch a second file.
2. Change one thing. Re-run the narrowest session that can fail (`lint`, `typecheck`,
   `tests`), then `uv run nox` before you report.
3. Report what you ran and what it printed. The session name and its exit code are the
   claim; "tests pass" without a command is not.

## Where to look

| Question | File |
|---|---|
| Why is the toolchain configured this way? | `CONTRIBUTING.md`, then `AGENTS.md` |
| What does each session do? | `noxfile.py` — the sessions are the authority |
| Why is this lint rule on? | `[tool.ruff.lint]` in `pyproject.toml`, where it says why |
| What ships in the wheel/sdist? | `[tool.hatch.build.targets.*]` and `scripts/check_dist.py` |
| What changed recently? | `CHANGELOG.md` |

## Traps

- `uv run nox -s format` mutates files. Run it deliberately, then review the diff; use
  `format_check` when you only want to know.
- `uv sync --frozen` fails while `uv.lock` is stale. That is the point: run `uv lock` and
  commit it rather than dropping `--frozen`.
- Coverage failing by a fraction of a percent means an untested branch, not a threshold to
  lower. `nox -s coverage` writes the HTML report that names the line.
- A hook passes because nothing is staged. If something looks unchecked, `git add -A` and
  re-run `nox -s prek`.
- `ty` and ruff both derive their target from `requires-python`. Pinning either one again
  in its own config is how a project ends up type-checking a version it does not support.
