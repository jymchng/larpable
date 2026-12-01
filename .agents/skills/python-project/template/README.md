# {{project_name}}

{{description}}

Status: unreleased template starter. Version `0.1.0`, Python `{{python_floor}}` and newer.

## What it is

A small, opinionated Python package skeleton with a `src/` layout, one static version string and a
toolchain that fails early. `uv` drives environments, dependencies and builds; `nox` is the single
task runner; `ruff`, `ty` and `pytest` do the checking. The same nox sessions run locally and in
CI, so a green local run means a green pipeline.

## Requirements

- Python `{{python_floor}}` or newer.
- [uv](https://docs.astral.sh/uv/) for interpreters, dependencies, environments and builds.

## Install

With pip:

```bash
pip install {{project_name}}
```

Or, if the project already uses uv:

```bash
uv add {{project_name}}
```

## Quick start

```python
import {{package_name}}
from {{package_name}}.core import normalise

print({{package_name}}.__version__)
print(normalise(["  Example Input  ", "example input"]))
```

`normalise` lives in `{{package_name}}.core` next to `Bucket`, for grouping values, and
`EmptyInputError`, raised when a call is given nothing to work with. The distribution version is
available as `{{package_name}}.__version__`.

## Development

Run these four commands in order, once, from a fresh clone:

```bash
git clone <repository-url> {{project_name}}
cd {{project_name}}
uv sync --frozen --group dev
uv run nox
uv run prek install
```

1. `git clone <repository-url> {{project_name}}` — get the sources.
2. `uv sync --frozen --group dev` — create `.venv` and install the `dev` dependency group from the
   committed `uv.lock`. `--frozen` refuses to re-resolve, so what you install is exactly what CI
   installs; drop it only when you have deliberately run `uv lock` to change the lockfile.
3. `uv run nox` — run the default gate: `lint`, `typecheck`, `tests`, `build_check` and `prek`.
4. `uv run prek install` — install both the pre-commit and the pre-push hooks.

After that, `uv run nox` is the check to run before every push.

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

Run one session by name, for example `uv run nox -s typecheck`; run everything with `uv run nox`.

## Quality gates

- **Ruff.** Line length `100`, quote style double, docstring code formatted. The selected rule
  families are `E4`, `E7`, `E9`, `F`, `W`, `I`, `UP`, `B`, `SIM` and `RUF`. Tests are linted like
  everything else.
- **ty.** Static typing runs over `src`, `scripts` and `tests`; the target version is derived from
  `requires-python`, so there is nothing to keep in sync by hand.
- **Coverage.** Branch coverage is on and the floor is **81%**, because the requirement is strictly
  above 80 and the report is printed with one decimal. The floor is enforced twice: as
  `fail_under = 81` in `pyproject.toml` and as `--cov-fail-under=81` on the session command.
- **Hooks.** A commit runs the fast checks; a push runs `ty` plus the unit tests. Both are the same
  checks nox and CI run, just earlier.

## Ephemeral and sandbox workspaces

Point uv's cache at the checkout when the home directory is read-only or throw-away:

```bash
export UV_CACHE_DIR="$PWD/.cache/uv"
mkdir -p "$UV_CACHE_DIR"
```

`.cache/` is gitignored and already excluded from `ruff`, `ty` and the sdist, so a local cache never
reaches a commit, a check result or a release artefact.

## License

Released under `{{license_id}}`.

## Adapting this template

`# ADAPT:` replace the nine tokens below, then delete this section. Nothing else needs editing to
get a working project; everything project-specific is already a token.

- `pyproject.toml` — `{{project_name}}` for the distribution name, `{{description}}`,
  `{{author_name}}`, `{{author_email}}`, `{{license_id}}`, and `{{python_floor}}` inside
  `requires-python`.
- `.python-version` — `{{primary_python}}`, the interpreter used for lint, typecheck and build.
- `noxfile.py` — `{{primary_python}}` and `{{python_matrix}}` (a JSON array literal, which is valid
  Python and valid YAML, so the same token serves the sessions and the CI matrix), plus
  `{{package_name}}` where the coverage source is named.
- `.github/workflows/release.yml` — `{{project_name}}` in the Trusted Publishing URL. The workflow
  has no version of its own to bump: it delegates to `tests.yml` and `lint.yml`.
- `src/{{package_name}}/` — the directory name is the import name, so `{{package_name}}` must match
  the package directory and every import path inside the source tree.
