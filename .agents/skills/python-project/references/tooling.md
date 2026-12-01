# Tooling: what each tool is for, and what you may drop

This page explains why the template configures each tool the way it does, and which tools the
standard depends on versus which you can swap or remove without breaking a contract. Read it when
you disagree with a choice, when a project cannot use one of these tools, or when you must justify
a deviation. `SKILL.md` gives the order to apply them in; this page gives the reasoning.

## The shape of the stack

Every tool has exactly one job, and there is exactly one place where each kind of decision is
written down. Duplicating a decision is what makes an old project impossible to repair: two
formatters, three linters, the same flag copied into a hook and a workflow and a `Makefile`, each
copy drifting.

| Layer | Question it answers | Owner | Written in |
| - | - | - | - |
| Resolution | Which exact versions does the project get? | uv | `pyproject.toml`, `uv.lock`, `.python-version` |
| Build | How are the wheel and the sdist produced? | Hatchling | `[build-system]`, `[tool.hatch.build.targets.*]` |
| Strictness | How strict is each check? | Each check | `[tool.ruff]`, `[tool.ty]`, `[tool.pytest.ini_options]`, `[tool.coverage.*]` |
| Definitions | What is the command line for "lint"? | nox | `noxfile.py` |
| Triggers | When does a check run? | prek locally, Actions remotely | `.pre-commit-config.yaml`, `.github/workflows/*.yml` |

The rule that follows from the table: a **setting** belongs in `pyproject.toml`, a **command**
belongs in `noxfile.py`, and a **trigger** belongs in a hook or a workflow. Nothing else may
contain a tool flag. When a project fails this test, collapse the copies before adding anything.

## Core versus optional

*Core* means a stage in `SKILL.md` cannot be completed without it — removing it is a rewrite of
that stage, not a swap. *Optional* means it is interchangeable behind a stable name: the session
name, the config file or the workflow stays, and the implementation behind it changes.

| Tool | Role | Tier | Configured in | Why it is in the template |
| - | - | - | - | - |
| uv | resolver, installer, interpreter provider, cache | Core | `pyproject.toml`, `uv.lock`, `.python-version` | One tool owns versions and environments; `--frozen` makes the lock authoritative |
| Hatchling | build backend | Core | `[build-system]`, `[tool.hatch.build.targets.*]` | Explicit sdist contents, `src/` packaging, no VCS dependency |
| ruff, linting | `ruff check` | Core | `[tool.ruff.lint]` | Fast, one binary, rule families you can curate |
| ruff, formatting | `ruff format` | Core | `[tool.ruff]` | Same parser and file as linting, so nothing drifts apart |
| ty | type checking | Core, swappable | `[tool.ty.src]` | Catches the interface bugs a test suite misses |
| pytest | test runner | Core | `[tool.pytest.ini_options]` | Plain functions, no boilerplate, strict configuration |
| pytest-cov, coverage | coverage and floor | Core | `[tool.coverage.run]`, `[tool.coverage.report]` | Branch coverage, one floor enforced twice |
| nox | session definitions | Core | `noxfile.py` | The only place a command line exists, on the uv backend |
| prek | hook runner | Core, swappable | `.pre-commit-config.yaml` | Runs the standard hook config as a single binary |
| GitHub Actions | remote enforcement | Core layer, vendor not | `.github/workflows/*.yml` | Independent verification no local hook can give |
| twine | metadata check | Core, inside `build_check` | none | `twine check --strict` rejects broken descriptions |
| `scripts/check_dist.py` | archive contents check | Core | none | Proves the wheel and sdist carry the files they claim |
| `MANIFEST.in` | setuptools file selection | Optional by design | `MANIFEST.in` | Shipped for setuptools builds; Hatchling ignores it |

A core tool has a stage that depends on it. An optional tool must still leave the surrounding
names intact: if you replace the type checker the session is still called `typecheck`, and if you
drop `prek` the file `.pre-commit-config.yaml` still describes the hooks.

## uv: resolution, installation and the cache

uv is the only installer the template trusts. It resolves once into `uv.lock`, installs with
`uv sync --frozen --group dev`, provides the interpreters that nox and CI do not otherwise have,
and runs project entry points with `uv run`. Because `--frozen` fails instead of re-resolving, a
stale lockfile is a loud error rather than a silent difference between your machine and CI.

Two environment variables carry that model into nox and into constrained environments:

| Variable | Value | Why |
| - | - | - |
| `UV_PROJECT_ENVIRONMENT` | the session's virtualenv | A nox session owns its environment but still uses uv's resolver |
| `UV_CACHE_DIR` | `.cache/uv` | Keeps a multi-thousand-file cache in the workspace when home is not durable |

A workspace-local cache has three mandatory consequences, and missing any one of them shows up as
a slow, confusing failure:

* `.cache/` is in `.gitignore`, because it is disposable state, not source.
* `.cache` is added to ruff's `extend-exclude`: ruff skips only `.venv` by default and would
  otherwise lint vendored third-party code.
* `.cache` is added to ty's `exclude`, for exactly the same reason.

Prefer a workspace-local cache to `$HOME/.cache/uv` for portability. In CI images, sandboxes and
shared accounts the home directory is either wiped between runs or shared with unrelated projects,
so a cache there is worth less than the confusion it causes. On a workstation where the home
directory *is* durable, keeping `UV_CACHE_DIR` costs a little disk and keeps environments alike.

When to deviate: a project that already commits a lockfile from another resolver is migrated once,
in a single change that alters no behaviour — two resolvers in one repository guarantee that one of
them is stale. A project behind an internal index keeps uv and configures the index; replacing uv
with raw `pip` gives up `--frozen`, and with it the lockfile contract.

## Hatchling

Hatchling builds the sdist and the wheel. Three properties matter here more than popularity:

* `requires = ["hatchling>=1.27"]`, the first release that accepts an SPDX license expression in
  `license`, which the template's metadata uses.
* sdist contents are declared explicitly under `[tool.hatch.build.targets.sdist]`, so a build from
  a clone and a build from an export without `.git` produce identical archives.
* `[tool.hatch.build.targets.wheel]` packages `src/{{package_name}}`, matching the `src/` layout
  that keeps the importable package out of the project root.

`MANIFEST.in` ships in the template marked setuptools-only, precisely because Hatchling ignores it:
a file that looks meaningful and is silently ignored is worse than no file, so it is labelled
instead of left ambiguous.

When to deviate: a project that must build with setuptools — because a build step, a compiled
extension or an existing release pipeline depends on it — keeps the same session names and the
same lockfile, swaps `[build-system]` and the `[tool.hatch...]` tables for their setuptools
equivalents, and from then on `MANIFEST.in` is live and has to be maintained.

## ruff: one tool, two jobs

Linting and formatting are one tool because they share a parser, a version and a configuration
file. The alternative — a separate formatter, a separate import sorter and a separate linter —
means three configs that disagree about line length, three dependencies to bump, and three chances
for a hook and a workflow to run different versions.

| Setting | Value | Why |
| - | - | - |
| `line-length` | `100` | Long enough for real signatures, short enough for side-by-side diffs |
| `extend-exclude` | `[".cache"]` | Ruff skips only `.venv` by default; the workspace cache must not be linted |
| `lint.select` | `E4`, `E7`, `E9`, `F`, `W`, `I`, `UP`, `B`, `SIM`, `RUF` | Safe error families plus bug and modernisation rules, no opinionated style families |
| `lint.per-file-ignores` | keyed by path | Keeps a per-file exemption scoped to the file that needs it |
| target version | not set | Derived from `requires-python`; a second copy is a drift source |

The `select` list is curated rather than `ALL`: enabling every family turns a first run into
hundreds of style findings that have nothing to do with correctness, and the usual response is to
switch linting off instead of reading it. Add a family when the project has an argument for it.

Two entry points, two jobs. The `lint` session runs `ruff check` and proves the rules pass. The
`format` session runs `ruff format` and then `ruff check --fix`, because the two disagree
occasionally — a rewrite can expose an unused import. The `format_check` session runs
`ruff format --check` alone, which is what a read-only pipeline needs: it fails on unformatted
code without rewriting the tree.

When to deviate: a repository with an established style adds rule families to `select` instead of
chaining a second linter. If a team insists on a different formatter, keep exactly one formatter
and make sure `ruff format --check` is not also running; two formatters produce a file neither
accepts.

## ty

Ruff is not a type checker: its rules are local and syntactic, so it cannot follow a value across
modules or infer what a function returns. ty does that inference, which catches the class of bug a
test suite only catches when a test happens to take the wrong-type path.

| Setting | Value | Why |
| - | - | - |
| `[tool.ty.src]` `include` | `["src", "scripts", "tests"]` | `scripts` is included because release and build scripts fail silently when they break |
| `[tool.ty.src]` `exclude` | `[".cache"]` | Same reason as ruff: the workspace cache is not project code |
| analysis version | not set | Derived from `requires-python`, like ruff's target version |

ty is pinned as `ty>=0.0.112` in the `dev` group. A 0.x checker moves its rules between releases,
so treat a bump as a change that may require code edits: pin it, run `nox -s typecheck`, and read
the new diagnostics before accepting them. Do not widen the range so far that a lockfile refresh
silently changes what "type correct" means.

When to deviate: a project that already runs a type checker with a clean baseline keeps that
checker and the session name `typecheck`, because the session name is the interface hooks and CI
use. What must not happen is two checkers over the same tree: the slower one gets disabled, and
the faster one's findings get ignored.

## pytest and coverage

pytest runs unadorned test functions, which keeps test files about the behaviour rather than about
the framework. The configuration is deliberately strict, because a permissive suite hides its rot:

| Setting | Value | Why |
| - | - | - |
| `testpaths` | `["tests"]` | A bare `pytest` means the same thing as the session |
| `pythonpath` | `["src"]` | Tests import the working tree, so a stale install cannot mask a change |
| `addopts` | `-ra --strict-markers --strict-config` | One summary line per non-pass; unknown markers or config keys are errors |
| `xfail_strict` | `true` | An `xfail` that starts passing fails, so the marker is removed with the bug |
| `filterwarnings` | `["error"]` | A deprecation fails the run that introduces it, not the next one |
| `markers` | `unit`, `integration` | Lets a pre-push hook run the fast subset without a second config |

Coverage is measured rather than assumed: `branch = true` counts partially covered branches,
`source` is the import name rather than `src/{{package_name}}` so measured files map back to
modules, and the floor is `fail_under = 81` — strictly greater than 80, because the report prints
one decimal place and a floor of 80 lets a project land on exactly 80.0 and pass. The floor is
enforced twice, in `[tool.coverage.report]` and as `--cov-fail-under=81` on the session, so that a
hand-typed `pytest --cov` refuses the same numbers as CI. The arithmetic lives in `coverage.md`.

When to deviate: a codebase being brought under gates starts by measuring with no floor, then
raises `fail_under` to the current number, and only then ratchets upwards. Lowering the floor to
make a change pass is the one edit that is never a deviation.

## nox: the only place a command line lives

`noxfile.py` is the single definition of every check. Hooks, workflows and humans all invoke
`nox -s <session>`, so a flag can never differ between them. Sessions run on the uv backend
(`default_venv_backend = "uv"`), each one points `UV_PROJECT_ENVIRONMENT` at its own virtualenv
and runs `uv sync --frozen --group dev` into it, and virtualenvs are reused
(`reuse_venv = "yes"`) so a warm run stays fast while the sync still repairs an environment when
`uv.lock` moves.

| Session | Runs | Rewrites files | Called from |
| - | - | - | - |
| `lint` | `ruff check` | No | `lint.yml`; the same commands run as hooks in `prek` |
| `format` | `ruff format`, then `ruff check --fix` | Yes | locally, before committing |
| `format_check` | `ruff format --check` | No | read-only pipelines |
| `typecheck` | `ty check` | No | `lint.yml`, pre-push hook |
| `tests` | full suite with the coverage arguments, on every supported Python | No | `tests.yml` |
| `tests_unit` | `pytest tests/unit`, no coverage | No | pre-push hook |
| `tests_integration` | `pytest tests/integration` on every supported Python | No | locally, after a change |
| `coverage` | the suite, then the terminal, XML and HTML reports | Writes reports | locally, to see the numbers |
| `build` | wheel and sdist into a clean `dist/` | Writes `dist/` | release |
| `build_check` | clean, `uv build`, `twine check --strict`, `check_dist.py` | Writes `dist/` | `release.yml` |
| `prek` | every hook over the whole tree | Only through the hooks | `lint.yml` |
| `clean` | build output, coverage reports and tool caches; the `.nox/` virtualenvs stay | Deletes | locally |

A bare `nox` runs the default list — `lint`, `typecheck`, `tests`, `build_check`, `prek` — which is
the full gate. The `tests` session is parametrised over the supported interpreters, so one CI job
already covers every Python version the project claims: there is no matrix to keep in step with
`requires-python`, and `nox -s tests` locally downloads whichever interpreters are missing.

When to deviate: a project whose tooling lives in `make` or a task runner keeps the session names
as target names and calls the same commands. What must not happen is a workflow that runs tool
commands directly, because then the hook and CI can disagree about what "lint" means.

## Hooks: prek and the two stages

prek runs the standard `.pre-commit-config.yaml` format as a single binary, so there is no
bootstrap environment to create before the first hook can run. Hooks that need project tools are
`language: system` and invoke them through `uv run`, so a hook uses the locked environment rather
than a private one that drifts away from it.

The stages split by cost, not by importance: a hook that takes milliseconds runs on every commit,
and a hook that takes seconds runs on push, because a slow commit hook is a hook people pass
`--no-verify` to.

| Stage | Hook | What it catches | Cost |
| - | - | - | - |
| pre-commit | `trailing-whitespace`, `end-of-file-fixer` | Noise that pollutes every later diff | negligible |
| pre-commit | `check-yaml`, `check-toml`, `check-json` | A config edit that would otherwise fail in CI | negligible |
| pre-commit | `check-merge-conflict` | Committed conflict markers | negligible |
| pre-commit | `check-added-large-files` (`--maxkb=1000`) | An accidentally committed binary | negligible |
| pre-commit | `detect-private-key` | A pasted key | negligible |
| pre-commit | `ruff-check` (`ruff check --fix --force-exclude`) | Lint findings, fixed in place | under a second |
| pre-commit | `ruff-format` (`ruff format --force-exclude`) | Formatting drift, fixed in place | under a second |
| pre-push | `ty` (`ty check`) | Interface bugs the tests do not reach | seconds |
| pre-push | `unit-tests` (`pytest tests/unit -q`) | A broken fast subset | seconds |

Both ruff hooks run through `uv run`, and `--force-exclude` is not optional there: a hook passes
explicit filenames, and without the flag ruff would process a file its own configuration excludes
— the workspace cache among them. The two pre-push hooks set `pass_filenames: false` because each
checks the whole project; a hook that reacted only to staged filenames would skip a push that
touches no Python file.

Hooks are advisory by construction: `.git/hooks` is not committed, so a fresh clone has no hooks
until someone installs them. That is why CI runs the same sessions instead of trusting that hooks
ran.

When to deviate: `pre-commit` itself is a drop-in replacement for prek — same file, slower
bootstrap — so the choice is operational. A project whose contributors work where git hooks are
forbidden keeps the file, relies on CI, and says so in `CONTRIBUTING.md`.

## CI: GitHub Actions

The workflows orchestrate; they do not define. Every step that runs a check is
`uv run --frozen nox -s <session>`, which is what keeps local and remote definitions identical.

| Workflow | Steps that matter | Why |
| - | - | - |
| `tests.yml` | set up uv with `enable-cache: true`, `nox -s tests`, upload `coverage.xml` | One job covers every supported interpreter; the artefact feeds the report |
| `lint.yml` | `nox -s lint`, `nox -s typecheck`, `nox -s prek` | The hook config is proven in a clean checkout too |
| `release.yml` | assert the tag matches `project.version`, run `tests.yml` and `lint.yml`, `nox -s build_check`, publish | Nothing is published that the passing commit did not build |

Three details are deliberate rather than cosmetic:

* **Actions are pinned by commit SHA** with a trailing version comment. A tag can be moved, a SHA
  cannot, so a compromise upstream cannot silently change what runs in this repository.
* **The uv cache key comes from `uv.lock`** through `setup-uv`'s `enable-cache: true`, so the
  download cache is reused until the resolution changes and never goes stale against another one.
* **Publishing uses Trusted Publishing**: `id-token: write` is granted to the publish job alone,
  under the `pypi` environment, so no long-lived API token exists to leak. The tag-versus-version
  assertion runs first, because a wheel labelled with the wrong version cannot be unpublished.

When to deviate: another CI vendor keeps the command lines and the pinning discipline and drops
the workflow files, not the sessions. A project that cannot use hosted CI runs `nox` before
pushing and records that the gates were only run locally — an unrun check is a limit on the claim,
never a pass.

## Deciding to deviate

Most deviations are legitimate, and each has a price. Name the price when you take one.

| Situation | Keep | Change | The price you accept |
| - | - | - | - |
| An existing lockfile from another resolver | uv and `uv.lock` | Migrate once, behaviour-neutral | One large diff now instead of two resolvers |
| A build step that needs setuptools | Session names, lockfile | Backend tables; `MANIFEST.in` goes live | sdist contents become implicit unless declared |
| A team already on another type checker | Session name `typecheck` | The checker behind it | Its baseline and its speed become yours |
| A repository with an established lint style | ruff as the only linter | Families in `select`, ignores per file | A noisier first run and a one-time cleanup |
| Several distributions in one repository | One lockfile at the root | A manifest and a session per package | The shared floor may be stricter than one package needs |
| Windows-only developers | Everything | Review path and shell assumptions | Sessions that assume POSIX need checking |
| No hosted CI | The sessions | `nox` before pushing, stated in the change | No independent verification |

## Official documentation

The upstream page for each tool, so a claim in this file can be checked against the source rather
than against this summary:

| Tool | Documentation |
| - | - |
| uv | <https://docs.astral.sh/uv/> |
| nox | <https://nox.thea.codes/> |
| ruff | <https://docs.astral.sh/ruff/> |
| ty | <https://docs.astral.sh/ty/> |
| pytest | <https://docs.pytest.org/> |
| pytest-cov | <https://pytest-cov.readthedocs.io/> |
| coverage.py | <https://coverage.readthedocs.io/> |
| prek | <https://prek.j178.dev/> |
| pre-commit (the fallback runner) | <https://pre-commit.com/> |
| Hatchling | <https://hatch.pypa.io/latest/config/build/> |
| setuptools | <https://setuptools.pypa.io/> |
| twine | <https://twine.readthedocs.io/> |
| GitHub Actions | <https://docs.github.com/en/actions> |
| Trusted Publishing | <https://docs.pypi.org/trusted-publishers/> |
| cibuildwheel (native wheels) | <https://cibuildwheel.pypa.io/> |
| Python packaging guide | <https://packaging.python.org/> |
| pyproject.toml specification | <https://packaging.python.org/en/latest/specifications/pyproject-toml/> |
| PEP 735 dependency groups | <https://peps.python.org/pep-0735/> |
| PEP 639 licence expressions | <https://peps.python.org/pep-0639/> |

## Where to read next

`coverage.md` for the coverage numbers and how to raise the floor. `project-types.md` for which of
these tools a given kind of project needs. `manifests.md` for reading what an existing project
already has before changing any of it. `SKILL.md` for the order to apply all of this in.
