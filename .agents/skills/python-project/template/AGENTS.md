# AGENTS.md

How to work in `{{project_name}}`. Any agent — Claude Code, Codex, Cursor, Copilot, a
script — should read this file before touching the repository, and `CLAUDE.md` should add
no rules that are not here. If the two disagree, this one is correct.

## The one command

```bash
uv run nox
```

That runs `lint`, `typecheck`, `tests`, `build_check` and `prek` — the same five gates CI
runs, through the same sessions, with `--frozen` installs from `uv.lock`. If it is green,
the change is acceptable. Nothing else counts as verification.

Individual sessions, when you need to isolate a failure:

```bash
uv run nox -s lint          # ruff check + ruff format --check, never fixing
uv run nox -s format        # ruff format + ruff check --fix — this one mutates
uv run nox -s typecheck     # ty check
uv run nox -s tests         # full suite, coverage floor enforced
uv run nox -s coverage      # same suite, terminal + XML + HTML reports
uv run nox -s build_check   # twine check --strict + archive contents
```

## Rules that are not negotiable

1. **Do not install anything globally.** Every tool is in the `dev` dependency group and
   runs through `uv run`. A globally installed ruff hides a missing pin, and a session that
   passes only because of it is a session that fails in CI.
2. **`--frozen` stays on every install.** It is what makes a local run reproduce CI. If a
   dependency changed, run `uv lock` and commit the lockfile — never let a gate re-resolve.
3. **The coverage floor is 81 and it goes up, not down.** `fail_under` in
   `[tool.coverage.report]` and `--cov-fail-under` on the session are the same number on
   purpose, so a bare `pytest` run cannot be laxer than the gate. A failing coverage run is
   a missing test, not a reason to edit the number.
4. **Warnings are errors.** `filterwarnings = ["error"]` is deliberate. A `DeprecationWarning`
   that appears today is a broken release tomorrow.
5. **One source of truth per fact.** `requires-python` owns the Python floor; `noxfile.py`
   owns the session list; `pyproject.toml` owns every tool configuration. Do not add
   `target-version` to ruff — it derives from `requires-python`.
6. **`.cache/` is not source.** It is the workspace-local uv cache (`UV_CACHE_DIR=.cache/uv`),
   ignored by git, by ruff, by pytest and by the sdist guard. Do not commit it, walk it, or
   ship it.
7. **A test is the evidence.** "I checked it manually" is not a result; a test that fails
   before the fix and passes after it is.

## Layout

```
src/{{package_name}}/     the package; every public name is typed and exported on purpose
tests/unit/               fast, no I/O
tests/integration/        slower, exercises the real wiring
scripts/check_dist.py     asserts what build_check expects in the archives
noxfile.py                the sessions — the only supported entry point for checks
pyproject.toml            metadata, dependencies, and every tool's configuration
CONTRIBUTING.md           the long form: how to run, test and release
AGENTS.md                 this file; CLAUDE.md is the Claude-specific companion
llms.txt / llms-full.txt  the project summarised for models that have no file access
```

## Changing things safely

| Change | Do this |
|---|---|
| New dependency | add to `[project].dependencies`, then `uv lock`, then commit both |
| New dev tool | add to the `dev` group, not to a published extra |
| New session | add it to `noxfile.py`, then to the tables in `README.md` and `CONTRIBUTING.md` |
| New hook | fast checks on commit, slow ones on push; call `uv run` so it uses the lock |
| New workflow step | `uv run --frozen nox -s <session>` and nothing else |
| Version bump | `pyproject.toml` and `CHANGELOG.md` in the same commit as the tag |

## Before you say it is done

```bash
uv run nox                              # must be green
git status --short                      # no .cache/, no uv.lock surprise, no dist/
```

If a gate could not run — no network, a missing interpreter, an absent PyPI token — say so
explicitly and show the error. A skipped check reported as a pass is the one failure that
no later stage can catch.
