# Contributing to {{project_name}}

Thanks for taking the time. This page covers the short version: set up once, run the loop while you
work, and run the full gate before you push.

## Set up

```bash
uv sync --frozen --group dev
uv run prek install
```

`uv sync --frozen` creates the environment and installs the `dev` group from the committed
`uv.lock` without re-resolving, so your environment matches CI; run `uv lock` separately when you
mean to change the lockfile. `uv` manages the interpreters for you: there is no manual virtualenv
to create, activate or delete, and no `python -m venv` step to remember. `prek install` writes both
hook scripts, so checks run on commit and on push without you doing anything else.

## The loop

1. `uv run nox -s format` — rewrites files in place, then `uv run nox -s lint` confirms nothing is
   left to report.
2. `uv run nox -s typecheck` — `ty check` over the tree.
3. `uv run nox -s tests_unit` — the fast feedback loop; the unit suite runs in seconds.
4. `uv run nox` — the whole default gate, before pushing.

Sessions are independent, so a single one is cheap to re-run. If a session is not in the table
below, it does not exist.

## Sessions

| Session | What it does | Part of the default gate? |
|---|---|---|
| `lint` | `ruff check --force-exclude`, then `ruff format --check --force-exclude` | yes |
| `format` | `ruff format --force-exclude`, then `ruff check --fix --force-exclude` | no |
| `format_check` | `ruff format --check --force-exclude` | no |
| `typecheck` | `ty check` | yes |
| `tests` | `pytest` with coverage flags and the floor, on every supported Python | yes |
| `tests_unit` | `pytest tests/unit` (no coverage) | no |
| `tests_integration` | `pytest tests/integration` (no coverage) | no |
| `coverage` | `pytest` with coverage flags, the floor, and every report format | no |
| `build` | `uv build` into a clean `dist/` | no |
| `build_check` | clean, then `uv build`, `twine check --strict dist/*.whl dist/*.tar.gz`, and `python scripts/check_dist.py` | yes |
| `prek` | `uv run prek run --all-files` | yes |
| `clean` | delete generated artefacts | no |

## Coverage policy

The floor is **81%** with branch coverage on. It is deliberately one point above 80: the report is
printed with a single decimal, so 80.0 exactly must not pass. The number lives in two places,
`fail_under = 81` in `pyproject.toml` and `--cov-fail-under=81` on the session command, and both are
changed together or not at all.

Coverage exclusions are limited to four constructs:

- `if TYPE_CHECKING:` blocks, which never execute at runtime.
- `raise NotImplementedError` stubs.
- a bare `...` body.
- `@abstractmethod` declarations.

Anything else counts against the number, including `__repr__` helpers and `__main__` blocks; either
restructure the code or test it. Lowering the global floor is a policy
change and needs a maintainer's approval in the pull request that does it.

Numbers are a consequence of good tests, not a goal. Tests must assert behaviour:

- No assertion-free tests. A test that only calls a function and returns proves nothing.
- No duplicated assertions written to raise the number. Copying the same check into five test names
  is padding and will be asked to justify itself.
- No mocking the thing under test. Mock the boundary, the clock or the network, never the function
  whose behaviour the test is named after.

## Adding a dependency

```bash
uv add <pkg>
uv add --group dev <pkg>
```

Use the first for a runtime dependency and the second for something that only the toolchain needs
(`nox`, `pytest`, linting, typing). Both rewrite `pyproject.toml` and `uv.lock`, so commit the
updated `uv.lock` with the change. CI installs with `--frozen`, which means a stale lock file fails
the run instead of quietly re-resolving to something the review never saw.

## Releasing

1. Bump `version` in `pyproject.toml`.
2. Commit that bump.
3. Tag the commit `v<version>` and push the tag.

```bash
git add pyproject.toml
git commit -m "Release v0.2.0"
git tag v0.2.0
git push origin v0.2.0
```

The release workflow refuses a tag that does not match the version in `pyproject.toml`, so a typo
fails before anything is published. Do not move or re-point a tag after it is pushed; cut a new
version instead.

## Hooks

Two hook stages are installed:

- **On commit** — the fast checks (lint and format) run over the files you are committing. Seconds,
  not minutes.
- **On push** — `ty` plus the unit tests run, so a push that would fail CI is stopped first.

`--no-verify` exists for emergencies, such as fixing a hook you just broke. It is not a workflow:
CI and `uv run nox -s prek` run the same hooks, so skipping them locally only moves the failure to a
slower machine.
