# Project types, per-OS behaviour and CI topology

Open this file after `SKILL.md` stage 1 has told you which of the seven project types you have, and
again whenever a decision depends on the operating system CI runs on. It holds the deltas only: the
skeleton — `src/` layout, one `pyproject.toml`, the twelve nox sessions, the 81% floor — is
identical for every type and is described in `SKILL.md` and `tooling.md`.

## Classify from evidence, not from ambition

The type decides which parts of the standard bite. Decide from artefacts that already exist, never
from what the project might become:

| Type | Signal to decide from | What changes |
| - | - | - |
| Library | published, imported by others | public `__all__`, semantic versioning, sdist + wheel |
| Application / service | `__main__`, deployment config | container build, config object at the entry point, no packaging guarantees |
| CLI | `[project.scripts]` | `--help` and non-zero exits are part of the test suite |
| Web API | framework dependency | TestClient-based tests, no live network in unit tests |
| Async | `async def` entry points, async client deps | async test runner, `asyncio.timeout`, no blocking I/O in coroutines |
| Framework / plugin host | publishes extension points | extras per integration, import-time cost budget |
| Native extension | `ext_modules`, C/C++/Rust sources | per-OS wheels, `cibuildwheel`, cross-OS CI |

Most real projects are two of these at once — a library that also ships a CLI, a web API that also
exposes a plugin interface. Apply both deltas; where they conflict, the stricter one wins. Write the
classification down in your final report, because it explains every deviation a later reader will
find.

If the evidence is ambiguous, classify as a library. It is the type that keeps the most gates —
build, `build_check`, the release workflow — so guessing "library" costs coverage work at worst,
while guessing "application" quietly deletes the packaging checks a published project needs.

## What every type keeps

These are not negotiable per type. If an adaptation below appears to remove one, it does not: it
changes how the rule is satisfied.

| Element | Rule that holds for all seven types |
| - | - |
| Metadata | one `pyproject.toml`; `requires-python` is the single source of the floor |
| Dependencies | PEP 735 `[dependency-groups] dev`, never a `dev` extra |
| Layout | `src/{{package_name}}`, `tests/unit`, `tests/integration` |
| Gates | `lint`, `format_check`, `typecheck`, `tests`, `coverage`, `build_check` stay green |
| Coverage | floor 81, branch coverage, reports as `coverage` produces them |
| Session names | the twelve names in `SKILL.md`, spelled identically everywhere |
| Hooks | fast on commit, slow on push; tools reached through `uv run` |
| Workflows | pinned actions, `permissions: contents: read`, `timeout-minutes`, concurrency |
| Python versions | `tests`, `tests_unit`, `tests_integration` run on every supported interpreter |

An application that is never published still runs `build_check`, because a project that cannot be
built is a project whose import graph nobody has verified. An internal service still declares
`requires-python`, because the interpreter its deployment target provides is a constraint like any
other.

## Type deltas

### Library

The template as shipped is a library, so this type is the one that needs no delta. Two things are
worth confirming rather than changing:

* `__all__` in the package `__init__` matches what the documentation promises, because coverage of
  an exported name is not coverage of the contract behind it.
* `version` stays static in `[project]`. The release workflow asserts that `v<tag>` equals that
  string; a dynamic version makes the assertion impossible.

For a library that should *not* be publishable yet — an internal helper package — keep everything
and remove only the `publish` job from `release.yml`. Do not delete `build_check`; the archives are
still the cheapest proof that the wheel contains the package and nothing else.

### Application / service

The distribution is an artefact of convenience, not a product. Keep `build` and `build_check` so the
import graph is validated, but stop treating the wheel as the deliverable.

```toml
[project]
dependencies = ["…runtime deps…"]
# No [project.scripts] unless there is a real command.
# No [project.optional-dependencies] for code that ships with the service.
```

Two deltas matter:

* **Configuration at the entry point.** One function reads the environment once, validates it, and
  returns a config object. Nothing below that function calls `os.environ` — otherwise the suite
  needs the environment of the machine it runs on, and the `filterwarnings = ["error"]` setting will
  not save you from tests that only pass on the author's laptop.
* **Coverage measures the service, not the bootstrap.** Extract the bootstrap into a `main()`
  function with the environment reads at the top, test the parts that accept their inputs as
  arguments, and leave at most a one-line `# pragma: no cover` on the call that starts the server.
  Never exclude the module wholesale: the handlers behind it must stay counted.

Add the container build as its own job, not a session: a session that shells out to a container
runtime makes `uv run --frozen nox` unusable on a machine without one, and the default gate must
stay runnable everywhere.

### CLI

`[project.scripts]` is the only signal that separates a CLI from a library, and it adds a contract
the suite has to test:

```toml
[project.scripts]
{{project_name}} = "{{package_name}}.cli:main"
```

* Test `--help` and the exit codes, not just the happy path. A CLI whose failure mode is exit 0 on
  error is worse than one that crashes loudly, because scripts wrap it and move on.
* Call `main(argv)` in unit tests and run one subprocess end-to-end test in `tests/integration`.
  Subprocess tests are slow and platform-sensitive; one is enough to prove the entry point resolves.
* Keep `main` thin and return an `int`. Raising `SystemExit` deep inside library code makes the
  function untestable in-process.

Everything else — `build_check`, the release workflow, the classifiers — is unchanged, because a CLI
is published like a library.

### Web API

A framework dependency changes what a test costs, not what the standard is:

* Unit tests use the framework's in-process test client. No live network, no real socket, no fixed
  port in `tests/unit`; a test that binds a port fails on a CI runner with an occupied port and
  passes on your machine.
* Mark tests that need a database, a broker or a real HTTP peer `integration`, so `tests_unit` stays
  the fast gate that the pre-push hook can afford to run.
* A framework that emits its own deprecation warnings interacts with `filterwarnings = ["error"]`.
  Fix the call site; do not add a global ignore, which would also hide the same warning in your own
  code.
* Route handlers are thin. Business logic in the handler is logic that the coverage report cannot
  distinguish from HTTP plumbing, and the 81% floor then depends on request fan-out rather than on
  behaviour you meant to test.

### Async

The async delta is mechanical, and getting it wrong is invisible until a coroutine blocks the loop:

* Add the project's async test plugin to the existing `[dependency-groups] dev` alongside `ruff` and
  `ty`, at whatever minimum the project actually resolves. Never a `dev` extra — the distinction is
  the same one `SKILL.md` makes for every other tool.
* Set the plugin's loop scope and defaults in `[tool.pytest.ini_options]`, next to `testpaths` and
  `addopts`. A test that silently runs without a loop looks green and asserts nothing.
* Every network or subprocess call gets a timeout. `asyncio.timeout` deadlines belong at the call
  site that owns the retry policy, not sprinkled inside helpers.
* Keep the sync entry point (`main`) and the async core (`main_async`) separate; the sync wrapper is
  the only place that calls `asyncio.run`, which keeps the interesting code testable without a loop.

### Framework / plugin host

The deltas here protect import time and the install surface:

* One extra per integration under `[project.optional-dependencies]`. The core install must import
  and run with none of them installed; the plugins are what the extras are for.
* Add a test leg that installs the core only and imports the package. Without it, the day a helper
  imports an optional dependency at module scope, every user pays for a dependency they did not ask
  for — and nothing fails.
* Budget import time rather than measuring it once. A host that pulls a plugin graph into the
  top-level import is slow for every consumer, and the regression is gradual enough that no review
  catches it.
* Keep extras as runtime dependencies only. A test-only helper in an extra means users install your
  test harness.

### Native extension

This is the only type that legitimately changes the build backend and the CI topology.

```toml
[build-system]
# Same reasoning as the hatchling floor: the pin must be a setuptools release new
# enough to accept the SPDX `license` string that [project] already uses.
requires = ["setuptools"]
build-backend = "setuptools.build_meta"

[tool.setuptools.packages.find]
where = ["src"]
```

`hatchling` remains the right default for pure Python. When the project compiles C, C++ or Rust, use
a backend that owns compilation — `setuptools` with `ext_modules`, or `scikit-build-core` for CMake
projects. Two consequences follow immediately:

* `MANIFEST.in` becomes live. The template ships it marked setuptools-only precisely for this case;
  the sdist must carry the sources, headers and any bundled CMake files, because a wheel built from
  an sdist without them cannot be rebuilt.
* `scripts/check_dist.py` now sees compiled artefacts inside `src/{{package_name}}`. Extend its
  expectations in the same change. Deleting the assertion to make the session pass removes the only
  check that the wheel contains what the import needs.

Coverage of compiled code is out of scope for the 81% floor. Measure the Python layer; if a module
is a shim over the extension, exclude the specific lines with `exclude_also` rather than lowering
the floor for everything.

## When the project earns a `docs` session

The twelve sessions build, test and package documentation-free code. A project with real
documentation — a reference site, not a `README.md` — needs a thirteenth, and the vocabulary rule
applies to it in full: **adding a session means adding it to the table in `SKILL.md`, to the
`README.md` and `CONTRIBUTING.md` session tables, and to every hook or workflow that should run it,
in the same change.** No existing name is ever renamed to make room.

Sketch, in the shape the template's noxfile already uses:

```python
@nox.session(python=PRIMARY_PYTHON)
def docs(session: nox.Session) -> None:
    """Build the documentation, treating warnings as errors."""
    _sync(session)
    session.run("sphinx-build", "-W", "--keep-going", "-b", "html", "docs", "docs/_build/html")
```

`-W` promotes warnings to errors for the same reason `filterwarnings = ["error"]` exists in pytest:
a broken cross-reference is a documentation bug, and it is cheapest to catch on the commit that
introduces it. `mkdocs build --strict` is the equivalent if the project is MkDocs-shaped. Either way
the builder goes into `[dependency-groups] dev` next to `ruff` and `ty`, at the version the project
resolves — never a second requirements file.

Three rules keep the session honest:

| Decision | Default | Deviate when |
| - | - | - |
| Where it runs | a `docs` job in `lint.yml` | never in `release.yml`'s gate unless publishing the site |
| Whether it is a default gate | no | it is, once broken docs have blocked a release |
| Whether a hook runs it | no | never — a docs build is seconds, and commit hooks must stay milliseconds |

`docs` is not added to `nox.options.sessions`: the default gate is what a contributor runs before
pushing, and a documentation build belongs in CI where it cannot be skipped. Add it to the
`lint.yml` job list instead, and re-run it from `release.yml` before a tag publishes, so a release
cannot ship a site that contradicts the version in `pyproject.toml`.

## Per-OS behaviour

The template's CI is one Linux job on purpose. Everything below is what changes when the project
stops being OS-independent — which is exactly what the `Operating System :: OS Independent`
classifier claims, and the claim should only survive while it is true.

| OS | What differs | What to do |
| - | - | - |
| Linux (`ubuntu-latest`) | case-sensitive filesystem; no display; default runner for every job | keep it as the leg that uploads coverage; it is the one that catches case-only import errors |
| macOS (`macos-latest`) | case-insensitive filesystem by default; Apple silicon on recent labels | pin the label you mean; build one wheel per architecture, do not assume Intel |
| Windows (`windows-latest`) | CRLF endings; no `fork`; DLL loading rules; long-path limits | normalise line endings in the hooks, guard process spawns, keep paths short |

Concretely, the three failure modes worth pre-empting:

* **Case-only mismatches.** `import Package` resolving to `package/` succeeds on a case-insensitive
  volume and fails on Linux. This is why the Linux leg must never be dropped in favour of a single
  macOS runner, however tempting the local reproduction is.
* **Line endings.** A test that compares file bytes, or a data file checked in with CRLF, passes
  locally and fails on the other OS. Let the committed `end-of-file-fixer` and
  `trailing-whitespace` hooks own normalisation; do not add per-OS expectations to tests.
* **Fork and signals.** `os.fork`, Unix-only signals and `multiprocessing` defaults behave
  differently on Windows. Guard process entry points and skip with `pytest.mark.skipif` scoped to
  the specific capability, not to "not Linux".

Interpreter management is not on this list because `uv` removes it: `uv sync` downloads the CPython
build the project asks for on every OS, which is why `uv` is the only tool run `external=True` and
the test sessions need no per-OS install step.

## The cross-OS matrix

Add the OS dimension only when a pure-Linux run can miss a real failure: native extensions, Windows
path handling, macOS-only framework behaviour. A pure-Python library pays runner minutes for a
signal it already gets from the Linux leg.

```yaml
jobs:
  tests:
    runs-on: ${{ matrix.os }}
    timeout-minutes: 20
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
```

Three details make the matrix usable:

* `fail-fast: false`, so one red leg does not hide the failures on the other two. The point of the
  matrix is the comparison, and cancelling siblings destroys it.
* Unique artefact names. `actions/upload-artifact` refuses a second upload under the same name, so
  the coverage upload becomes `coverage-xml-${{ matrix.os }}` — or stays on the Linux leg alone,
  which is usually enough.
* The coverage floor is enforced on one leg, not three. Three near-identical numbers add nothing and
  three uploads make the report ambiguous.

Two things you do **not** need to change. The Python dimension stays inside the `tests` session: it
runs on every supported interpreter and `uv` fetches the ones a runner lacks, so one job per OS is
still the whole grid. And `release.yml` inherits the matrix for free, because it calls `tests.yml`
as a reusable workflow — which is also why the matrix must stay green before the publish job runs.

Leave `lint.yml` and the release job on Linux. Linting, formatting and typing are OS-independent by
construction, and a formatting failure does not become a different failure on Windows.

## Keeping the adaptations in step

Every adaptation below is additive, and each one has a second file that must change with it. A
half-applied delta is how a project ends up with a green badge and a broken wheel.

| Adaptation | Also update, in the same change |
| - | - |
| Thirteenth session (e.g. `docs`) | `SKILL.md` vocabulary table, `README.md`, `CONTRIBUTING.md`, the workflow that runs it |
| New dev tool | `[dependency-groups] dev` in `pyproject.toml`, then re-lock with `uv lock` |
| New extra | `[project.optional-dependencies]` plus a leg or test that installs it |
| Cross-OS matrix | `tests.yml` job, artefact names, `fail-fast: false` |
| Native build | `[build-system]`, `MANIFEST.in` (setuptools) or the sdist include list, `scripts/check_dist.py` |
| Removed release | delete the job, not `build_check`; keep `version` static for the next owner |

## Anti-patterns

Each of these looks like an adaptation and is really the standard being waived:

* a `dev` extra, or a `requirements-docs.txt`, for a type-specific tool;
* `if sys.platform == …` inside a nox session, so the session stops meaning the same thing per OS;
* dropping the Linux leg once a matrix exists, losing the case-sensitivity signal;
* `strategy.matrix.os` on a pure-Python library "for safety", tripling minutes for nothing;
* excluding a module from coverage because it is "only a shim over the extension";
* renaming a session to fit a type, which breaks every hook, workflow and document naming it.

## References

- uv — <https://docs.astral.sh/uv/>
- nox — <https://nox.thea.codes/>
- ruff — <https://docs.astral.sh/ruff/>
- ty — <https://docs.astral.sh/ty/>
- pytest — <https://docs.pytest.org/>
- coverage.py — <https://coverage.readthedocs.io/>
- Python packaging user guide — <https://packaging.python.org/>
- Hatchling — <https://hatch.pypa.io/>
- setuptools — <https://setuptools.pypa.io/>
- scikit-build-core — <https://scikit-build-core.readthedocs.io/>
- cibuildwheel — <https://cibuildwheel.pypa.io/>
- GitHub Actions — <https://docs.github.com/en/actions>
- `asyncio` — <https://docs.python.org/3/library/asyncio.html>
