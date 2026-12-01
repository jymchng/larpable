---
name: python-project
description: "Configure, repair and standardise a Python project's engineering scaffolding — packaging, dependencies, lint, formatting, typing, tests, coverage, git hooks, CI and releases — with uv, nox, ruff, ty, pytest + coverage.py, prek, Hatchling and GitHub Actions. Use when asked to set up a new Python project, write or fix pyproject.toml, noxfile.py, .pre-commit-config.yaml, .gitignore or a GitHub workflow, adopt uv or migrate off pip, pip-tools, poetry or setup.py, add linting, formatting, type checking, tests, branch coverage, pre-commit/pre-push hooks, a version-locked CI pipeline, or PyPI publishing on tag; when a lint, type, test, coverage or packaging job is failing; or when several repositories should share one toolchain standard — for example 'set up this project properly', 'add linting and type checking', 'our CI is red', 'raise coverage above 80%', 'add pre-commit hooks', 'publish to PyPI', 'why does uv sync fail'. Ships a complete runnable template project, a scaffolder and a validator."
compatibility: "Requires uv, git, and network access for the first dependency resolve. Python 3.11+ is the default floor the template targets. Every check runs through nox inside the project's own locked environment, so no other tool needs to be installed globally. Optional: GitHub CLI for inspecting workflow runs, and a PyPI Trusted Publisher registration for releases."
license: MIT
---

# Python Project Engineering

One toolchain for the whole lifetime of a Python project: `uv` owns environments,
dependencies and builds; `nox` owns the tasks; `ruff`, `ty`, `pytest` and `coverage.py` do the
checking; `prek` moves the fast checks to the commit; GitHub Actions runs the same sessions.

The rule that shapes everything: **a gate you did not run is a gate you do not have.** Every stage
below ends with a command whose exit status is the evidence. Never report a project as configured
because the files look right — run the sessions and quote the output.

## Operating rules (non-negotiable)

1. **The lockfile is the contract.** `uv.lock` is committed, generated only by `uv`, and installed
   with `--frozen` in CI and in every session. A stale lock must fail loudly, not silently
   re-resolve into a different dependency tree than the one that was reviewed.
2. **One home per concern.** Project metadata, dependencies and *all* tool configuration live in
   `pyproject.toml`. Command lines live in `noxfile.py` and nowhere else. Workflows call sessions,
   not tools. Two copies of a flag is one copy that is wrong.
3. **Never weaken a gate to make code pass.** Do not lower `fail_under`, do not add an `ignore`
   that hides a real finding, do not exclude a directory from lint to silence it, do not widen an
   exception type to swallow a failure. Fix the code, or record a documented, narrow exception and
   name the boundary it protects.
4. **Run it, do not assert it.** A configuration change is finished when `uv run nox` is green and
   you have the output to show. If a check cannot run in this environment, say which one and why;
   an unrun check is a limit on the claim, never a pass.
5. **Do not rewrite a working project to match the template.** The template is a target, not a
   mandate. On an existing project, adopt the standard incrementally, keep the choices that are
   load-bearing (a `setuptools` build with C extensions, a `tox` matrix someone depends on), and
   list the deviations rather than breaking the build for symmetry.
6. **Ask before irreversible or outward-facing steps.** Changing the global coverage floor,
   rewriting a build backend, deleting a workflow, and anything that publishes a release are
   decisions for the project owner.
7. **No secrets in configuration, ever.** Tokens come from the environment or from OIDC. A hook
   that detects private keys runs on every commit, and release publication uses Trusted Publishing
   rather than a long-lived API token.

## Workflow

| # | Stage | Produces | Reference |
| - | - | - | - |
| 0 | Inspect | An inventory of what already exists: manifests, lockfiles, CI, hooks, test layout, current failures | `references/manifests.md` |
| 1 | Classify | The project type (library, application, CLI, async service, web API, framework, native extension) and the adaptations it forces | `references/project-types.md` |
| 2 | Baseline | A project that installs and runs today, before anything is changed | `references/tooling.md` |
| 3 | Configure | `pyproject.toml` with metadata, the `dev` group, ruff, ty, pytest and coverage | `references/manifests.md` |
| 4 | Environment | `uv.lock`, `.python-version`, and `UV_CACHE_DIR` where the home directory is not durable | `references/tooling.md` |
| 5 | Tests and coverage | `tests/{unit,integration}`, markers, branch coverage, the 81% floor | `references/coverage.md` |
| 6 | Quality gates | `noxfile.py` with the twelve sessions and the default gate | `references/manifests.md` |
| 7 | Hooks | `.pre-commit-config.yaml` with the fast-commit / slow-push split | `references/manifests.md` |
| 8 | CI | `.github/workflows/{tests,lint,release}.yml` | `references/project-types.md` |
| 9 | Discovery | The eight artefacts that let the next agent find the rules: `LICENSE`, `CHANGELOG.md`, `AGENTS.md`, `CLAUDE.md`, `llms.txt`, `llms-full.txt`, `skills/README.md`, `skills/<project-name>/SKILL.md` | `skills/README.md` |
| 10 | Verify | Real output from the real sessions, plus the deviations you accepted | `references/tooling.md` |

Stages 0–2 are always done in that order. Stages 3–9 may be applied selectively on an existing
project, but stage 10 is never skipped, and stage 9 is what makes the work survive the session that
did it.

### Stage 0 — Inspect before writing

Read, do not guess: `pyproject.toml` (or `setup.py`, `setup.cfg`, `requirements*.txt`,
`Pipfile`, `poetry.lock`), `uv.lock`, `.python-version`, `noxfile.py`/`tox.ini`, `.pre-commit-config.yaml`,
`.gitignore`, `MANIFEST.in`, `README.md`, `CONTRIBUTING.md`, every file under `.github/workflows/`,
and the test tree. Then run the project's own commands to see where it actually stands:

```bash
git status --short && git log --oneline -5     # is this a clean tree?
ls -a                                           # what tooling is already here?
uv run pytest -q                                # does the suite pass today?
uv run ruff check .                             # how much lint debt exists?
```

Record four things before changing anything: the build backend, the Python floor, how dependencies
are pinned, and which checks currently fail. That inventory is what stage 9 is measured against, and
on an existing project it is the difference between a targeted change and a rewrite.

### Stage 1 — Classify the project

The type decides which parts of the standard apply. Decide from evidence — entry points, declared
dependencies, `__main__` modules, framework imports, build requirements — and write the answer down
before configuring:

| Type | Signal | What changes |
| - | - | - |
| Library | published, imported by others | public `__all__`, semantic versioning, sdist + wheel |
| Application / service | `__main__`, deployment config | container build, config object at the entry point, no packaging guarantees |
| CLI | `[project.scripts]` | `--help` and non-zero exits are part of the test suite |
| Web API | framework dependency | TestClient-based tests, no live network in unit tests |
| Async | `async def` entry points, async client deps | async test runner, `asyncio.timeout`, no blocking I/O in coroutines |
| Framework / plugin host | publishes extension points | extras per integration, import-time cost budget |
| Native extension | `ext_modules`, C/C++/Rust sources | per-OS wheels, `cibuildwheel`, cross-OS CI |

`references/project-types.md` has the per-type configuration deltas, including the native-extension
and per-OS CI notes and how to add a `docs` session when the project actually has documentation.

### Stage 2 — Baseline, then change

Make the project install and its suite run **before** adding gates, so a later failure is
attributable to the change you just made:

```bash
uv sync --group dev        # or `uv sync` if there is no dev group yet
uv run pytest -q
```

`--frozen` is the default everywhere else in this skill — in the sessions, in the hooks and in CI —
because it refuses to re-resolve and so reproduces the committed lock exactly. Stage 2 is the one
place it is omitted: an existing project may have no `uv.lock` yet, and `uv sync --frozen` fails
without one. Add `--frozen` the moment the lockfile is committed, which for a scaffolded project is
immediately after `uv lock`.

On a project with no `pyproject.toml`, scaffold the template instead of hand-writing files — see
the script index. On a project that already has one, edit it in place.

### Stage 3 — Configure `pyproject.toml`

Everything in one file: metadata, runtime dependencies, the `dev` dependency group (PEP 735 — not a
`dev` extra, which users read as a runtime feature), the build backend, and the tool sections for
ruff, ty, pytest and coverage. Do not restate the Python version in ruff's `target-version` or in a
ty analysis version: both derive it from `requires-python`, and a second copy is a drift bug.

The documented defaults, and why they are the defaults:

| Setting | Value | Why |
| - | - | - |
| build backend | Hatchling, `src/` layout | wheel contents declared in one place; imports resolve only against the installed package, so a forgotten sync fails loudly instead of importing the working tree |
| `requires-python` | `>=3.11` | oldest version in security-only support with broad wheel coverage; pick the floor per project, not lower by habit |
| ruff | `line-length = 100`, `select = [E4, E7, E9, F, W, I, UP, B, SIM, RUF]` | safe core plus bug and modernisation rules; `ALL` buys stylistic churn, not correctness |
| ruff and ty excludes | `.cache` | the workspace-local uv cache holds thousands of third-party files (see stage 4) |
| ty | `[tool.ty.src] include = [src, scripts, tests]` | the package, its utility scripts and its tests are all type-checked |
| pytest | `--strict-markers`, `--strict-config`, `filterwarnings = ["error"]` | a typo in a marker or a config key is a failure, and warnings are defects |
| coverage | `branch = true`, `fail_under = 81`, `precision = 1` | see stage 5 |

Tests are linted and formatted like everything else. A directory excluded from ruff is a directory
whose imports, unused names and formatting nobody checks.

### Stage 4 — Environment, lockfile and the uv cache

```bash
uv lock                     # write uv.lock and commit it
uv sync --frozen --group dev
```

`--frozen` is what makes "works on my machine" falsifiable: it refuses to re-resolve, so an edited
`pyproject.toml` without a matching lock fails immediately. Locally that is occasionally
inconvenient, which is why the sessions install with `--frozen` while the bare `uv run nox` command
is not frozen — the lock is still the source of truth for every check.

In a disposable workspace (container, CI step, sandbox with a read-only or shared home), point the
cache at the checkout so it survives across the subprocesses of one run:

```bash
export UV_CACHE_DIR="$PWD/.cache/uv"
mkdir -p "$UV_CACHE_DIR"
```

Two consequences, both mandatory: `.cache/` goes in `.gitignore`, and `.cache` is added to ruff's
`extend-exclude` and ty's `exclude`. Ruff skips only `.venv` by default, so without those excludes a
lint run reports thousands of findings from unpacked third-party wheels. The sdist must not pick the
cache up either — declare its contents explicitly rather than trusting a VCS file listing.

If the ambient shell exports another project's `VIRTUAL_ENV`, `uv` warns and ignores it; either
`unset VIRTUAL_ENV` or use `uv run --active` deliberately. The warning is harmless, the confusion it
signals is not.

### Stage 5 — Tests and coverage

The floor is **81%** because the requirement is *strictly greater than 80*, and the report prints one
decimal place: a floor of 80 lets a project land on exactly 80.0 and pass. Enforce it twice —
`fail_under = 81` in `[tool.coverage.report]` and `--cov-fail-under=81` on the session command — so
that a bare `pytest --cov`, the session, and CI all refuse the same numbers.

Structure the suite so failures localise: `tests/unit` for fast isolated behaviour,
`tests/integration` for components wired together, plus `e2e`/`perf` only when the project needs
them. Register every marker: with `--strict-markers`, an unregistered one is an error rather than an
ignored typo. Keep `tests_unit` and `tests_integration` out of the default gate and uncovered, so the
inner loop stays seconds; the default gate runs the full suite with the floor.

Coverage is a diagnostic, not a target. The skill's quality bar is behavioural: public API, error
paths, boundaries, invalid input, regression tests for fixed bugs, async paths, concurrency, and
security-sensitive branches. Assertion-free tests, duplicated assertions written to move the number,
and mocking the thing under test are the three ways a suite reaches 90% while proving nothing.

Exclusions are limited to code that cannot execute: `if TYPE_CHECKING:` blocks, `raise
NotImplementedError` stubs, a bare `...` body, and `@abstractmethod` declarations. Anything else
counts, including `__main__` blocks and render helpers — restructure or test it. Changing the global
floor is a policy decision for the project owner. `references/coverage.md` covers interpreting
partial-branch gaps and the exclusion catalogue.

### Stage 6 — Quality gates as nox sessions

`noxfile.py` is the only place a check's command line exists; hooks and workflows call the sessions.
Sessions install into their own environment with the uv backend — never with `external=True` for a
Python tool, which collapses the session venv onto the project `.venv` and silently defeats a
multi-interpreter run. `uv` itself is the one external command. Pass `*session.posargs` last, before
any keyword argument, so `nox -s tests -- -k foo` works and ruff's `B026` stays quiet.

The default gate is `lint`, `typecheck`, `tests`, `build_check`, `prek`: `uv run nox` must be the
command that proves the project is shippable, so it includes the coverage-enforcing suite and the
packaging check. It stays in the range where running it before every push is normal.

### Stage 7 — Hooks: fast on commit, slow on push

`prek` installs both hook types from one config. On commit: whitespace, end-of-file, YAML/TOML/JSON
syntax, merge conflicts, large files, private keys, `ruff check --fix`, `ruff format`. On push: `ty
check` and the unit tests. A commit hook that takes seconds trains people to use `--no-verify`,
which disables every hook at once.

Hooks call the project's own tools through `uv run` rather than a mirrored hook repository: a mirror
pins its own ruff and ty versions and drifts from `uv.lock` and from what CI runs. The `prek` session
in the default gate means a bypassed hook is still caught before the push leaves the machine.

### Stage 8 — CI: workflows orchestrate, nox defines

Three workflows, and no tool flags anywhere in YAML:

* `tests.yml` — checkout, set up uv with caching keyed on `uv.lock`, `uv run --frozen nox -s tests`,
  upload `coverage.xml`. The `tests` session runs on every supported interpreter and `uv` downloads
  the missing ones, so one job covers the matrix.
* `lint.yml` — three independent jobs: `lint`, `typecheck`, `prek`.
* `release.yml` — on a `v*` tag: assert the tag equals `project.version`, re-run `tests.yml` and
  `lint.yml` as reusable workflows, `build_check`, upload the artefacts, publish with OIDC Trusted
  Publishing in an `environment`, then create the GitHub Release from the same artefacts.

Security defaults, all mandatory: top-level `permissions: contents: read`; `id-token: write` only on
the publish job; `contents: write` only where a Release is created; every action pinned to a full
commit SHA with the version in a comment; `concurrency` with `cancel-in-progress`; `timeout-minutes`
on every job; no secrets reachable from a `pull_request` run. `--frozen` in the workflow is what makes
the runner prove the lock is current.

### Stage 9 — Discovery artefacts: make the project legible to the next agent

A project is not finished when its gates pass; it is finished when the next agent to open it can
find the rules without being told. Every project carries **eight** discovery artefacts, and the
scaffolder renders all of them from `template/`:

| Artefact | Answers |
| - | - |
| `LICENSE` | what a recipient may do with the code |
| `CHANGELOG.md` | what changed, and whether it breaks an API |
| `AGENTS.md` | the invariants for anyone changing this repository — the authority |
| `CLAUDE.md` | the Claude-specific companion; it points at `AGENTS.md` rather than restating it |
| `llms.txt` | the short, link-first map from the llmstxt.org convention |
| `llms-full.txt` | the whole project in one file, for a model with no file access |
| `skills/README.md` | the contract for the project's own `skills/` directory |
| `skills/<project-name>/SKILL.md` | the project's own skill: the domain rules a generic guide cannot know |

When you configure an existing project by hand rather than scaffolding it, **create the `skills/`
directory yourself** and keep all eight files in step. A skill is a directory whose `SKILL.md`
carries frontmatter: `name` equal to the directory name, lowercase and hyphenated, and a
`description` under 1024 characters that states what the skill does and then *when* to use it —
"Use when asked to …". That sentence is the only thing an agent reads before deciding to load the
file, so a description with no trigger phrase is a skill nobody invokes.

The one thing the scaffolder cannot write is the part that matters most: `skills/<project-name>/SKILL.md`
ships with a "Domain notes to fill in" section. Fill it — what the package is for, which public names
are contract, which invariants a plausible change could break, where the expensive paths are. The
generic toolchain is already documented twice; duplicating it a third time is how three files start
disagreeing.

Keep them in step: a command renamed in `noxfile.py` and not in `AGENTS.md` and `llms-full.txt` sends
the next reader confidently in the wrong direction. The validator's `[discovery]` check enforces
presence, the `## [Unreleased]` section, the `AGENTS.md` → `CLAUDE.md` relationship, the `llms.txt`
shape, and the project skill's frontmatter; it cannot enforce that the content is still true, which is
why they are updated in the same commit as the behaviour they describe.

### Stage 10 — Verify, and report what you checked

```bash
uv sync --frozen --group dev
uv run --frozen nox                 # the default gate
uv run --frozen nox -s coverage     # the reports CI publishes
```

Quote the session names and their outcomes, plus the resolved versions from `uv.lock` if the point
was reproducibility. Then state the deviations you accepted and the checks you could not run in this
environment (`prek` needs a git repository; a publish job needs credentials and an owner decision;
a native build needs a compiler). A verification section that lists only passes is not a
verification section.

## Manifest responsibilities

One concern, one file. If two files can disagree, they eventually will.

| File | Owns | Never contains |
| - | - | - |
| `pyproject.toml` | metadata, dependencies, build config, ruff/ty/pytest/coverage config | task definitions, CI logic |
| `uv.lock` | exact resolved versions (generated) | hand edits |
| `noxfile.py` | every check's command line, the session vocabulary | project metadata |
| `.pre-commit-config.yaml` | which checks run at which hook stage | version pins of project tools (they come from `uv run`) |
| `.python-version` | the primary interpreter | anything else — some tools parse it verbatim |
| `.gitignore` | generated and local-only paths, including `.cache/` | correctness-relevant files |
| `MANIFEST.in` | sdist contents — **setuptools only** | anything, when the backend is Hatchling |
| `.github/workflows/` | orchestration, permissions, artefacts | tool flags or command lines |
| `README.md` | what it is, install, quick start, the session table | internal design notes |
| `CONTRIBUTING.md` | setup, the same session table, coverage and release policy | duplicated tool config |
| `AGENTS.md` | the invariants and the one gate command — the authority for agents | tool configuration |
| `CLAUDE.md` | Claude-specific workflow notes; points at `AGENTS.md` | rules that `AGENTS.md` already states |
| `CHANGELOG.md` | what changed and what breaks, under `## [Unreleased]` | commit-by-commit history |
| `LICENSE` | the licence text the `license` metadata names | per-file headers |
| `llms.txt` / `llms-full.txt` | the project for a model: short map, then whole text | secrets, hosts, absolute paths |
| `skills/README.md` | the contract for the project's own skills | the skill itself |
| `skills/<project-name>/SKILL.md` | the domain rules a generic guide cannot know | the generic toolchain, restated |

`references/manifests.md` is the full field-by-field reference for each file.

## Nox session vocabulary

Twelve names, spelled exactly like this everywhere — hooks, workflows, README and CONTRIBUTING. A
session that is not in this table does not exist; if the project needs a thirteenth, add it to the
table and to this list in the same change.

| Session | Does | Default gate | Python |
| - | - | - | - |
| `lint` | `ruff check` + `ruff format --check`, never fixing | yes | primary |
| `format` | `ruff format` + `ruff check --fix`, mutating | no | primary |
| `format_check` | `ruff format --check` alone, for hooks | no | primary |
| `typecheck` | `ty check` | yes | primary |
| `tests` | full suite with the coverage floor | yes | all supported |
| `tests_unit` | `tests/unit` only, no coverage | no | all supported |
| `tests_integration` | `tests/integration` only, no coverage | no | all supported |
| `coverage` | full suite, floor, terminal + XML + HTML reports | no | primary |
| `build` | `uv build` into a clean `dist/` | no | primary |
| `build_check` | clean, build, `twine check --strict`, archive-content assertions | yes | primary |
| `prek` | `prek run --all-files` | yes | primary |
| `clean` | remove build, coverage and cache artefacts | no | none |

## Engineering standards

* **Public API** — explicit `__all__`, semantic versioning, deprecations via
  `warnings.warn(..., DeprecationWarning, stacklevel=2)` plus a changelog entry.
* **Errors** — never `except Exception: pass`; catch the narrowest type; re-raise with `raise ...
  from exc`; define a package-level base exception so callers can catch one name.
* **Logging** — module-level `logger = logging.getLogger(__name__)`; no `print` in library code;
  structured `extra=` fields over string interpolation.
* **Configuration** — one typed settings object built at the entry point; environment reads happen
  there and nowhere else, so library internals stay testable without monkeypatching `os.environ`.
* **Async** — no blocking I/O inside a coroutine; `asyncio.timeout` rather than a bare
  `wait_for`; always keep a reference to a created task (`RUF006`).
* **Security** — typed, pinned runtime dependencies; no secrets in code or config; a private-key
  hook on every commit; OIDC for publishing.
* **Reproducibility** — committed lockfile, `--frozen` in CI, static version asserted against the
  tag, sdist contents declared explicitly.

## Anti-patterns this skill exists to prevent

Each one has been observed in real projects, and each one makes a green build mean less than it
appears to:

* a `dev` extra instead of a dependency group, so users install ruff by accident;
* `uv.lock` missing from version control, or CI resolving fresh on every run;
* a coverage floor of 80 with `fail_under = 80`, which passes at exactly 80.0;
* the floor in `pyproject.toml` *or* on the command line, but not both, so one entry point is laxer;
* `exclude = ["tests"]` in ruff, which switches off lint **and** format for the suite;
* `target-version`/analysis version hard-coded separately from `requires-python`;
* the same command line in `noxfile.py`, a hook and a workflow, drifting three ways;
* `external = True` on a Python tool, collapsing the interpreter matrix;
* a `pre-commit` hook that runs the whole suite, and a team that has learned `--no-verify`;
* workflows that pass with `permissions: write-all`, or actions pinned to a mutable tag;
* a `MANIFEST.in` shipped next to a Hatchling build, where it does nothing;
* a cache directory inside the project that the linters then walk.

## Script index

```
template/          a complete, runnable project: pyproject.toml, noxfile.py, hooks,
                   .gitignore, .python-version, MANIFEST.in, README, CONTRIBUTING,
                   three workflows, src/ package and unit + integration tests, plus
                   the eight discovery artefacts (LICENSE, CHANGELOG.md, AGENTS.md,
                   CLAUDE.md, llms.txt, llms-full.txt, skills/README.md and
                   skills/{{project_name}}/SKILL.md).
                   Substitution tokens: {{project_name}}, {{package_name}},
                   {{description}}, {{author_name}}, {{author_email}},
                   {{license_id}}, {{python_floor}}, {{primary_python}},
                   {{python_matrix}}.
scripts/scaffold.py          copy template/ into a target directory and substitute the
                             nine tokens; refuses to overwrite without --force, reports
                             every file it wrote, initialises a Git repository and stages
                             the result (the prek session needs a repository and reads the
                             index), and skips that with --no-git
scripts/validate_template.py check the template itself: TOML/YAML/Python syntax after
                             rendering, session-name agreement across noxfile, README,
                             CONTRIBUTING, workflows and hooks, fail_under > 80, ty wired
                             into the dev group + session + hook + CI, the presence and
                             shape of the eight discovery artefacts, and no leaked
                             reference-project names
references/                  operational depth, loaded only when the stage needs it:
                             tooling.md (why each tool, core vs optional, fallbacks),
                             project-types.md (per-type and per-OS deltas, CI matrix),
                             coverage.md (branch coverage, the 81% floor, gaps),
                             manifests.md (field-by-field ownership of every config file)
tests/                       the validator's and scaffolder's own suite: one broken rule
                             per test, so a green validator run is evidence
```

Run the validator after any template change, and the scaffolder instead of hand-copying files: a
hand copy is how a project ends up with a `README` session table that no longer matches its
`noxfile.py`.

```bash
python3 scripts/validate_template.py            # the skill itself: 19 checks
python3 scripts/validate_template.py --project . # a rendered project
python3 scripts/scaffold.py ../new-project --project-name new-project
uv run --no-project --with pytest --with pyyaml pytest tests -q   # the validator's own suite
```

The skill directory deliberately has no `pyproject.toml` of its own — it is not a project. Lint its
scripts at the standard 100-column width, or bare `ruff` falls back to its 88-column default and
reports reformats that are not real: `ruff check --line-length 100 scripts tests` and
`ruff format --check --line-length 100 scripts tests`.

The validator and the scaffolder have their own tests: each one breaks a single rule in a throwaway
copy and asserts the matching check fails, so a green validator run is evidence rather than a
formality.

## When not to use this skill

* The user wants application code written or debugged — this skill configures and verifies the
  project around the code.
* The task is a one-line dependency bump in an existing, working pipeline: do the bump.
* The project is intentionally pinned to a legacy toolchain (an old `setuptools`/`tox` matrix kept
  alive for a platform reason) and nobody asked to migrate it; propose, do not rewrite.
* The request is a security audit of the code itself — that is a different skill with a different
  evidence standard.
