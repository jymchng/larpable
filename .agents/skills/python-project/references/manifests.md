# Manifests and configuration ownership

This reference assigns every setting in the project to exactly one file, explains what each field
does and why it holds its value, and gives the command that tells you what is actually in effect.
Read it when you add a tool, move a setting, or need to answer "why is this configured here and not
there".

## One concern, one file

If two files can disagree, eventually they will, and the disagreement is invisible until a green
build means less than it appears to. Every setting therefore has one canonical home. A second
appearance is allowed only when it is generated, derived from the canonical value, or a deliberate
duplicate with a reason written next to it.

| File | Owns | Never contains | Drift check |
| - | - | - | - |
| `pyproject.toml` | metadata, dependencies, build config, ruff/ty/pytest/coverage config | task definitions, CI logic | `uv run nox -s build_check` |
| `uv.lock` | exact resolved versions (generated) | hand edits | `uv lock --check` |
| `noxfile.py` | every check's command line, the session vocabulary | project metadata | `uv run nox -l` |
| `.pre-commit-config.yaml` | which checks run at which hook stage | version pins of project dependencies | `uv run nox -s prek` |
| `.python-version` | the interpreter for local development | the supported-version guarantee | `uv run python -V` |
| `.gitignore` | what never enters version control | build or tool policy | `git status --porcelain --ignored` |
| `MANIFEST.in` | nothing, unless the backend is setuptools | Hatchling-only projects | `uv run nox -s build_check` |
| `.github/workflows/` | triggers, permissions, runner, caching, artefact flow | tool flags | `uv run --frozen nox -s <session>` |
| `README.md` | what it is, install, quick start, the session table | internal design notes | none, review only |
| `CONTRIBUTING.md` | setup, the same session table, coverage and release policy | duplicated session commands that differ | none, review only |

The two documentation files restate the session table on purpose; keep the rows identical to
`SKILL.md` rather than paraphrasing them.

## `pyproject.toml`

One file serves metadata and every tool, so CI and hooks never need a second config file. There is
no `setup.cfg`, no `pytest.ini`, no `.ruff.toml`, no `.coveragerc`, and no `ty.toml`. Adding any of
them re-creates the split this layout exists to remove, because a tool config that sits beside this
file wins silently over the table inside it.

### `[build-system]`

```toml
[build-system]
requires = ["hatchling>=1.27"]
build-backend = "hatchling.build"
```

The floor on `hatchling` is a requirement, not a habit: 1.27 is the first release that accepts an
SPDX license string in `[project].license`, so a lower pin makes the metadata section below
unbuildable.

### `[project]`

| Field | Value | Why |
| - | - | - |
| `name` | `"{{project_name}}"` | distribution name, the string that appears on the index |
| `version` | `"0.1.0"`, static | the release workflow asserts `v<tag>` equals it; a dynamic version makes that check impossible |
| `description` | `"{{description}}"` | one line, reused as the summary metadata |
| `readme` | `"README.md"` | the long description, and the reason `README.md` must exist before the first build |
| `requires-python` | `">={{python_floor}}"` | the version claim users and resolvers see |
| `license` | `"{{license_id}}"` | SPDX expression, which is what makes the Hatchling floor above matter |
| `authors` | `[{ name = ..., email = ... }]` | attribution in the wheel metadata |
| `keywords`, `classifiers` | short list | discoverability only; license classifiers are omitted because the SPDX string replaces them, and no per-version classifiers are listed because `requires-python` already carries the version |
| `dependencies` | `[]` | runtime requirements only |

`requires-python` is the single source of the Python version. Nothing else in the project restates
it: ruff's `target-version` is absent because ruff derives it from this field, and ty has no
analysis version pinned for the same reason. A second copy of the version is a drift bug, not
redundancy.

`version` is static. Do not switch it to `dynamic = ["version"]`; the tag assertion in the release
workflow reads `project.version` out of this file and compares it with the tag, and a computed
version defeats the comparison.

There is no `[project.scripts]` table in the template. Add one only when the project ships a console
entry point, and put the command's real logic in the package, never in the entry point.

### `[project.urls]`

`Homepage`, `Issues` and `Changelog` point at the hosting account, with `OWNER` as a placeholder and
an `ADAPT` comment above the table. Replace the placeholder before the first release; the URLs are
metadata, so a stale one ships to the index.

### `[dependency-groups]` vs `[project.optional-dependencies]`

Development tooling lives in `[dependency-groups].dev`: `nox`, `prek`, `pytest`, `pytest-cov`,
`ruff`, `twine`, `ty`. Those are the only names the group needs, because coverage itself arrives
as a dependency of `pytest-cov`. Groups are never published, so an end user cannot accidentally
install ruff or pytest.

| Need | Table | Published | Reason |
| - | - | - | - |
| tooling needed to work on the project | `[dependency-groups]` | no | users must not be forced to install lint or test tools |
| optional runtime capability of the library | `[project.optional-dependencies]` | yes | the user opts in to a real feature |
| a dependency you ship and always need | `[project].dependencies` | yes | default import path must work |

The template has an empty `dependencies = []` and no extras. When a user-facing feature needs
optional runtime packages, add a named extra for that feature then, and leave the dev group alone.
`dev` as an *extra* is the classic mistake: it becomes part of the published surface and pulls
developer tools into user environments.

### `[tool.hatch.build.targets.wheel]` and `[tool.hatch.build.targets.sdist]`

```toml
[tool.hatch.build.targets.wheel]
packages = ["src/{{package_name}}"]

[tool.hatch.build.targets.sdist]
include = ["/src", "/tests", "/README.md", "/pyproject.toml", "/uv.lock"]
```

`packages` encodes the `src/` layout: the import name resolves only after an install or an explicit
`PYTHONPATH`, so a stale in-repo copy can never shadow the built package.

The sdist include list is declared explicitly instead of relying on VCS listing, so the archive is
identical whether it is built from a clone or from an export without `.git`. The list is also the
contract `scripts/check_dist.py` enforces: allowed top-level entries are `.gitignore`, `PKG-INFO`,
`README.md`, `pyproject.toml`, `src`, `tests`, `uv.lock`, and Hatchling adds the `.gitignore` and
`PKG-INFO` itself.

### `[tool.ruff]` and `[tool.ruff.lint]`

| Key | Value | Why |
| - | - | - |
| `line-length` | `100` | wide enough for real code, narrow enough to review side by side |
| `extend-exclude` | `[".cache"]` | the workspace-local uv cache holds thousands of unpacked wheels |
| `select` | `["E4", "E7", "E9", "F", "W", "I", "UP", "B", "SIM", "RUF"]` | safe core plus high-value bug and modernisation rules |
| `[tool.ruff.format] quote-style` | `"double"` | one quote style, no per-file negotiation |
| `[tool.ruff.format] docstring-code-format` | `true` | code samples in docstrings are formatted too |

`target-version` is deliberately absent. Curated families only: the selection above catches real
defects without dragging in opinionated style families that would bury the signal.

`[tool.ruff.lint.per-file-ignores]` is empty and stays that way until a family earns a scoped
ignore. Extra ignores belong there, keyed by path and scoped to one family at a time, for example
`"tests/**" = ["S101"]` once the `S` family is selected. Never exclude tests wholesale: an
`exclude = ["tests"]` would also switch off format and import checks for the directories where
fresh code lands.

### `[tool.ty.src]`

```toml
[tool.ty.src]
include = ["src", "scripts", "tests"]
exclude = [".cache"]
```

The include list matches what ruff and pytest look at, so a file cannot be linted but never
type-checked. The exclude mirrors ruff's for the same reason: the workspace-local uv cache must
never be type-checked.

### `[tool.pytest.ini_options]`

| Key | Value | Why |
| - | - | - |
| `testpaths` | `["tests"]` | a bare `pytest` collects the suite, not the tree |
| `pythonpath` | `["src"]` | the suite imports the working copy, so tests need no install step |
| `addopts` | `["-ra", "--strict-markers", "--strict-config"]` | a typo in a marker or a config key is a failure |
| `xfail_strict` | `true` | an unexpectedly passing xfail is a failure, not a note |
| `filterwarnings` | `["error"]` | deprecations surface at the commit that introduces them |
| `markers` | `unit`, `integration` | the two axis the session table and hooks rely on |

The marker list is small on purpose. Every marker you add must also appear here, because
`--strict-markers` rejects anything undeclared.

### `[tool.coverage.run]` and `[tool.coverage.report]`

| Key | Value | Why |
| - | - | - |
| `run.branch` | `true` | branch coverage is the number worth acting on |
| `run.source` | `["{{package_name}}"]` | import name, not `src/{{package_name}}` |
| `run.relative_files` | `true` | reports collected in another directory still map back |
| `report.fail_under` | `81` | the floor, strictly more than 80 percent |
| `report.precision` | `1` | so 80.1 passes and 80.0 does not |
| `report.show_missing` | `true` | the report names the lines that are not covered |
| `report.skip_covered` | `true` | covered files stay out of the way |
| `report.exclude_also` | `if TYPE_CHECKING:`, `raise NotImplementedError`, `\.\.\.`, `@(abc\.)?abstractmethod` | structural lines, not untested behaviour |

`source` takes the import name because coverage maps measured files back to module names; a path
would make every source lookup miss. The value of the floor, the exclusion policy and how to raise
or lower it belong to `coverage.md`; this file only owns where the number lives.

## `noxfile.py` — the only place a command line lives

Every check's command line is defined here and nowhere else: not in a workflow, not in a hook, not
in the README. A session passes `*session.posargs` through, so `uv run nox -s tests -- -k foo` works
and ruff's `B026` stays quiet.

| Module-level setting | Value | Why |
| - | - | - |
| `PRIMARY_PYTHON` | `"{{primary_python}}"` | the one interpreter most sessions run on |
| `SUPPORTED_PYTHONS` | `{{python_matrix}}` | must stay in step with `requires-python` |
| `default_venv_backend` | `"uv"` | nox delegates environment creation to uv |
| `reuse_venv` | `"yes"` | a warm default run stays under a minute |
| `options.sessions` | `["lint", "typecheck", "tests", "build_check", "prek"]` | the default gate |
| `COVERAGE_ARGS` | `--cov={{package_name}}`, `--cov-branch`, `--cov-fail-under=81`, `--cov-report=term-missing:skip-covered`, `--cov-report=xml`, `--cov-report=html` | one definition for every session that measures |

Sessions install with `uv sync --frozen --group dev --inexact` through `session.run_install`, with
`UV_PROJECT_ENVIRONMENT` pointed at the session virtualenv. Only `uv` itself runs with
`external=True`; marking a Python tool external collapses the session virtualenv onto the project
`.venv` and silently defeats a multi-interpreter run.

`SUPPORTED_PYTHONS` is the one deliberate duplicate of `requires-python`, because nox needs a
concrete list of interpreters rather than a specifier. Keep the `ADAPT` comment above it and change
both in the same commit.

## `.pre-commit-config.yaml` — which check, at which stage

The file decides *when* a check runs. It does not decide *what* the check does: every entry is
either a third-party hook or a `uv run` of the same tool the sessions use.

| Stage | Hook | Runs | Why here |
| - | - | - | - |
| `pre-commit` | `trailing-whitespace`, `end-of-file-fixer` | whitespace hygiene | milliseconds |
| `pre-commit` | `check-yaml`, `check-toml`, `check-json` | syntax | a broken config should not reach CI |
| `pre-commit` | `check-merge-conflict`, `check-added-large-files`, `detect-private-key` | repository safety | cheap and unrecoverable if missed |
| `pre-commit` | `ruff-check` | `uv run ruff check --fix --force-exclude` | fixes are worth having before the commit exists |
| `pre-commit` | `ruff-format` | `uv run ruff format --force-exclude` | same |
| `pre-push` | `ty` | `uv run ty check` | seconds, and whole-project |
| `pre-push` | `unit-tests` | `uv run pytest tests/unit -q` | seconds, and whole-project |

`default_stages: [pre-commit]` makes the fast stage the default, so a hook added without a stage is
fast by construction. The slow stage is `pass_filenames: false` on purpose: a type error or a test
failure is rarely confined to the files that happened to change.

Pin third-party hooks (`pre-commit-hooks` at `rev: v5.0.0`) by tag; pin project tool versions in
`[dependency-groups]` only. A hook file that also carries tool versions is a second dependency
manifest.

## `.github/workflows/` — orchestration only

There is no tool flag anywhere in the YAML. A workflow sets up uv, runs `uv run --frozen nox -s
<session>`, and handles artefacts. Everything configurable about a check lives in `pyproject.toml`
or `noxfile.py`.

| Workflow | Triggers | Jobs | Command |
| - | - | - | - |
| `tests.yml` | push to `main`, `pull_request`, `workflow_call` | one job | `uv run --frozen nox -s tests` |
| `lint.yml` | push to `main`, `pull_request`, `workflow_call` | `lint`, `typecheck`, `prek` | `uv run --frozen nox -s lint`, `-s typecheck`, `-s prek` |
| `release.yml` | `v*` tag, `workflow_dispatch` | `verify` (tag assertion), `tests.yml`, `lint.yml`, `build`, `publish-pypi`, `github-release` | `uv run --frozen nox -s build_check` |

`tests` and `lint` declare `workflow_call` so `release.yml` re-runs the exact same gates on the tag
instead of trusting whatever state the branch happened to be in. The release assertion reads
`project.version` from `pyproject.toml` and compares it with the tag before anything is built.

Workflow-level policy, all of it deliberate: `permissions: contents: read` at the top with
`id-token: write` only on the publish job and `contents: write` only on the release job; a
`concurrency` group with `cancel-in-progress: true`; `timeout-minutes` on every job; action
references pinned to a commit SHA with the version in a trailing comment; no secret reachable from
`pull_request`.

## `.python-version`, `uv.lock`, `MANIFEST.in`, `.gitignore`

| File | Contains | Rule |
| - | - | - |
| `.python-version` | `{{primary_python}}` | the interpreter uv and nox use locally; it must be a version `requires-python` allows, and it is not a substitute for `requires-python` |
| `uv.lock` | the full resolution | commit it, never hand-edit it; `--frozen` everywhere means CI fails rather than re-resolves |
| `MANIFEST.in` | sdist include lines | a conditional file: keep it only when the project builds with setuptools, because Hatchling ignores it |
| `.gitignore` | ignore patterns | `.cache/` must be listed, alongside the usual build, coverage and virtualenv entries |

`MANIFEST.in` and `[tool.hatch.build.targets.sdist]` say the same thing in two dialects. With
Hatchling, the `pyproject.toml` table is the source of truth and the file is dead weight; if the
project switches to setuptools, the table loses its effect and the file becomes the source of truth.
Never maintain both by hand and assume they agree.

`.cache/` is excluded in three places — `.gitignore`, ruff's `extend-exclude`, ty's `exclude` — and
all three are required: git, ruff and ty each read their own list, none of them generates another.

## Where a value legitimately appears twice

| Value | Canonical | Second appearance | Kept honest by |
| - | - | - | - |
| Python floor | `requires-python` | `SUPPORTED_PYTHONS`, `.python-version` | `ADAPT` comment; change both in one commit |
| Coverage floor | `[tool.coverage.report] fail_under = 81` | `--cov-fail-under=81` in `COVERAGE_ARGS` | a bare `pytest` run has to enforce the same floor as the sessions |
| uv cache path | `UV_CACHE_DIR=.cache/uv` | `.gitignore`, ruff, ty | three independent readers, three entries |
| Directories in scope | `[tool.ty.src] include` | ruff default, pytest `testpaths` | keep the three lists identical |
| Session names | `noxfile.py` | `SKILL.md`, `README.md`, `CONTRIBUTING.md`, workflows, hooks | one vocabulary; a session not in the table does not exist |

Everything else appears once. If you find a setting in a third place, delete one of the copies
rather than documenting the disagreement.

## Drift symptoms and the command that answers each

| Symptom | Likely cause | Command |
| - | - | - |
| ruff reports findings in `.cache/` or `.venv/` | exclude list broken or file moved | `uv run ruff check --show-settings src` |
| ruff and `nox -s lint` disagree | flags added on the command line instead of the table | `uv run ruff check --statistics` |
| a formatting diff appears on a file nobody touched | `format` session run without committing | `uv run ruff format --check` |
| type check passes locally, fails in CI | different interpreter or stale session venv | `uv run python -V`, then `uv run nox -s typecheck` |
| `uv sync` silently rewrites `uv.lock` | lock file out of date or edited by hand | `uv lock --check` |
| CI resolves fresh on every run | `--frozen` missing, or `uv.lock` untracked | `git ls-files --error-unmatch uv.lock` |
| a dependency is installed for users that should be dev-only | it landed in `[project].dependencies` or an extra | `uv run python -c "import tomllib; d = tomllib.load(open('pyproject.toml', 'rb')); print(d['project']['dependencies'], d['dependency-groups']['dev'])"` |
| `pytest` ignores a marker or a config key | table typo, rejected by strict modes | `uv run pytest --markers` |
| the suite collects zero tests | `testpaths` or `pythonpath` wrong | `uv run pytest --co -q` |
| coverage floor differs between `pytest` and `nox -s tests` | the two copies of the floor diverged | `grep -rn 'cov-fail-under\|fail_under' pyproject.toml noxfile.py` |
| the wheel ships `tests/` or `scripts/` | wheel `packages` list wrong | `uv run nox -s build_check` |
| the sdist contains `.nox`, `dist` or `.venv` | sdist include list or a stale `dist/` | `uv run python scripts/check_dist.py` |
| `twine check` rejects an "unknown distribution format" | a directory or `.gitignore` handed to twine | `uv run twine check --strict dist/*.whl dist/*.tar.gz` |
| release fails on the tag | tag and `project.version` disagree | see the assertion snippet below |
| a hook never runs | stage mismatch between config and installed hook types | `grep -n 'stages:' .pre-commit-config.yaml` |
| a hook passes but the session fails | the hook is not running the same command | `uv run nox -s prek` |
| the tool table is ignored | a second config file shadows it | `git ls-files \| grep -E '^(pytest\.ini\|ruff\.toml\|ty\.toml\|\.coveragerc\|setup\.cfg)$'` |

To read the version the release workflow compares against:

```bash
uv run python -c "import tomllib, pathlib; print(tomllib.loads(pathlib.Path('pyproject.toml').read_text())['project']['version'])"
```

To list what the default gate will actually run:

```bash
uv run nox -l
```

## Substitution tokens

The template is rendered by replacing nine tokens; every one of them lands in a manifest above.

| Token | Lands in |
| - | - |
| `{{project_name}}` | `[project].name`, URLs |
| `{{package_name}}` | wheel `packages`, coverage `source`, `--cov` |
| `{{description}}` | `[project].description` |
| `{{author_name}}`, `{{author_email}}` | `[project].authors` |
| `{{license_id}}` | `[project].license` |
| `{{python_floor}}` | `requires-python` |
| `{{python_matrix}}` | `SUPPORTED_PYTHONS` |
| `{{primary_python}}` | `.python-version`, `PRIMARY_PYTHON` |

A token that survives rendering is a string in a metadata field, so grep for `{{` before the first
build:

```bash
git ls-files -z | xargs -0 grep -ln '{{'
```

## Checklist when you add a tool

1. Add the dependency to `[dependency-groups].dev`, never to `dependencies` or an extra.
2. Configure it in `pyproject.toml` under `[tool.<name>]`, not in its own file.
3. Define exactly one session for it in `noxfile.py`, and decide whether it belongs to
   `options.sessions`.
4. Add a hook only if it is fast; otherwise leave it to the sessions and CI.
5. Call it from a workflow only as `uv run --frozen nox -s <session>`.
6. Add it to the session table in `SKILL.md`, `README.md` and `CONTRIBUTING.md` in the same change.
7. Re-run `uv run nox -s build_check` so the new dependency does not leak into the archives.

Tool behaviour, project-type deviations and coverage policy are covered by `tooling.md`,
`project-types.md` and `coverage.md`; this document only fixes where each setting lives.
