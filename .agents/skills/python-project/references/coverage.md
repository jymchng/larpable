# Coverage

Coverage is the measurement of which lines and branches your tests actually executed, and this
project turns it into a gate: the suite runs under `pytest-cov` with a floor of 81%, enforced by
the config in `pyproject.toml` and by the flags on the nox session command. Open this file when
wiring coverage into a project, when a build fails on the floor, or before adding an exclusion.

## What is measured

Two numbers, not one:

* **Statement coverage** — did this line run at all.
* **Branch coverage** — for every decision point, did both outcomes happen. A line inside an
  `if` that only ever runs when the condition is true is fully covered by statement coverage and
  only half covered by branch coverage.

`branch = true` is on because the second number is the one that catches real gaps: the `else` of an
early return, the fallback arm of a `dict.get`, the `except` that has never fired. A project at 95%
statement coverage and 70% branch coverage has tests that walk the happy path and nothing else.

`source` is set to the import name of the package, so only the package you ship is measured — not
`tests/`, not `scripts/`, not the virtualenv, not third-party code that happens to be imported.

## Configuration

All four tools read `pyproject.toml`; there is no `.coveragerc`. The coverage tables are:

```toml
[tool.coverage.run]
branch = true
# Import name, not "src/{{package_name}}": coverage maps measured files back to module
# names, and a path here would make every source lookup miss.
source = ["{{package_name}}"]
relative_files = true

[tool.coverage.report]
# The requirement is strictly more than 80 percent at precision = 1, so 80.1 passes but
# 80.0 does not; 81 is the roundest floor that states that intent unambiguously.
fail_under = 81
precision = 1
show_missing = true
skip_covered = true
exclude_also = [
  "if TYPE_CHECKING:",
  "raise NotImplementedError",
  "\\.\\.\\.",
  "@(abc\\.)?abstractmethod",
]
```

What each setting buys you:

| Setting | Value | Why |
|---|---|---|
| `branch` | `true` | Measures untaken decision edges, not just untouched lines. |
| `source` | the import name | Measures the shippable package and nothing else; a filesystem path here silently matches nothing. |
| `relative_files` | `true` | The data file records paths relative to the project root, so a report produced in one directory stays meaningful in another. |
| `fail_under` | `81` | The floor. See below for why it is not 80. |
| `precision` | `1` | One decimal place in every report, so the number in the terminal, the XML and the HTML agree. |
| `show_missing` | `true` | Prints the uncovered line numbers next to each file — the report becomes a to-do list. |
| `skip_covered` | `true` | Hides files already at 100%, so a 200-file project does not bury the three files that need work. |
| `exclude_also` | four patterns | Adds to coverage's built-in defaults instead of replacing them. See [Exclusions](#exclusions). |

`exclude_also` rather than `exclude_lines` on purpose: `exclude_lines` *replaces* coverage's
built-in defaults, which would start counting dunder boilerplate and
`if __name__ == "__main__":` blocks again. `exclude_also` extends them.

## Why the floor is 81

The requirement is *strictly more than 80 percent*, and the report prints one decimal place. A floor
of `80` cannot express that: with `fail_under = 80` a project sitting on exactly 80.0 passes, and
80.0 is not strictly more than 80. The comparison happens at the precision the report prints, so the
floor has to be the next reachable number.

`81` is that number. `80.1` would also be technically correct, but it reads as a magic constant and
invites someone to "clean it up" to 80; `81` states the intent without arithmetic. Keep the same
number in both places it appears — changing one and not the other is how a project ends up with a
gate that passes locally and fails in CI.

## Enforced twice

The floor is written in two places, deliberately:

| Entry point | Where the number comes from | What it catches |
|---|---|---|
| `pytest --cov=...` typed by hand | `fail_under` in `[tool.coverage.report]` | Local runs, IDE runners, one-off debugging |
| `nox -s tests`, `nox -s coverage`, `uv run nox` | `--cov-fail-under=81` in `COVERAGE_ARGS`, plus the same config | Every gate and CI job |
| CI (`uv run --frozen nox -s tests`) | Inherits the session | The merge decision |

pytest-cov honours `fail_under` from the config file, so the flag looks redundant. It is not: the
flag travels with the command, so the session enforces the number even when the config file being
read is not the one you assume — a nested project, an edited `pyproject.toml`, a different rootdir.
Where the two disagree the stricter one wins, which is the only safe direction for it to fail.

## The flags live in one place

Every coverage flag in the project is in `COVERAGE_ARGS` in `noxfile.py`. Nothing is added to
`pytest`'s `addopts`, so a session that is *not* about coverage never pays for it:

```python
COVERAGE_ARGS = [
    "--cov={{package_name}}",
    "--cov-branch",
    # Duplicated from [tool.coverage.report] fail_under on purpose: a bare `pytest`
    # run has to enforce the same floor as the sessions, not a laxer default.
    "--cov-fail-under=81",
    "--cov-report=term-missing:skip-covered",
    "--cov-report=xml",
    "--cov-report=html",
]
```

Four of the six flags restate a setting from `pyproject.toml`; two have no config equivalent:

| Flag | Restates | Note |
|---|---|---|
| `--cov={{package_name}}` | `[tool.coverage.run] source` | Measuring the wrong package produces a clean, meaningless report. |
| `--cov-branch` | `[tool.coverage.run] branch` | |
| `--cov-fail-under=81` | `[tool.coverage.report] fail_under` | The second enforcement point. |
| `--cov-report=term-missing:skip-covered` | `show_missing`, `skip_covered` | Same two settings, expressed as a report format. |
| `--cov-report=xml`, `--cov-report=html` | — | Report formats are command-line only. |

The duplication is the point: the flags make a run's behaviour visible in the command that ran it,
and they still apply if the config file is ignored. Add a flag here, never in `addopts`.

## The sessions

| Session | Interpreters | Coverage | Role |
|---|---|---|---|
| `tests` | every supported Python | yes, with the floor | The gate: the whole suite, the floor, on each version you claim to support |
| `coverage` | primary | yes, with the floor | The same run on one interpreter, for reading the reports locally |
| `tests_unit` | every supported Python | no | Fast feedback in the inner loop |
| `tests_integration` | every supported Python | no | Components wired together, still fast enough to run on demand |

Both coverage sessions call the same helper, which is why there is exactly one definition of the
flags:

```python
def _pytest(session: nox.Session, *args: str) -> None:
    """Run pytest with the coverage configuration the project enforces."""
    session.run("pytest", *args, *COVERAGE_ARGS, *session.posargs)
```

`tests_unit` and `tests_integration` deliberately do not use it — they call `pytest` with a path
only. That keeps the inner loop at seconds and, just as importantly, stops a partial run writing
a `.coverage` file that looks like a result: a suite that ran a quarter of the tests and reports 61%
is worse than no number at all. `tests` runs on every supported interpreter because coverage totals
differ between Python versions, and a floor that only holds on one of them is not a floor.

## Reading the report

The terminal report is the one you read most, so it is configured to be short. Abridged example:

```text
Name                       Stmts   Miss Branch BrPart  Cover   Missing
-----------------------------------------------------------------------
src/pkg/__init__.py            2      0      0      0 100.0%
src/pkg/cli.py                48      3     14      1  93.5%   71-73, 55->58
src/pkg/config.py             36      0     10      1  97.8%   44->49
src/pkg/store.py              94     24     26      1  79.2%   112-135, 140->146
-----------------------------------------------------------------------
TOTAL                        180     27     50      3  87.0%
```

Reading it:

* **Missing** holds line ranges (`71-73`) and partial branches (`55->58`). `55->58` means line 55
  ran but the edge from 55 to 58 never did — the condition on 55 has never been false.
* **BrPart** counts those partial branches separately.
* Files at 100% are absent because of `skip_covered`, and covered lines are omitted because of
  `show_missing`'s `-missing` form: what is left is exactly the work. The `TOTAL` line is what gets
  compared against `fail_under` at `precision = 1`.

Partial branches are the useful half. `140->146` in `store.py` says the guard on line 140 ran and
its body ran, but the path that skips the body never did — the condition has never been false:

```text
140    if key in self._cache:      # always true in the suite
141        return self._cache[key]  # covered
...
146    return self._load(key)       # never reached
```

That gap is asking for one test that requests a missing key. Those are usually the tests that find
bugs, because the branch nobody wrote a test for often has the assumption nobody checked.

## Exclusions

Two mechanisms, in order of preference.

**`exclude_also` in `[tool.coverage.report]`** — regexes matched against source lines. The four in
the template are all code that *cannot* execute in a test process, so counting them would only ever
depress the total:

| Pattern | What it removes | Why it is fair |
|---|---|---|
| `if TYPE_CHECKING:` | the import block guarded by `typing.TYPE_CHECKING` | The branch is false at runtime by definition; type checkers never run your tests. |
| `raise NotImplementedError` | protocol and abstract-method bodies | The line exists to fail if called; a test asserts the behaviour of the concrete subclass instead. |
| `\.\.\.` | `...` function bodies | Placeholders in protocols and overloads; same argument. |
| `@(abc\.)?abstractmethod` | the decorator line | Decoration happens at import; there is no statement to execute. |

**`# pragma: no cover`** — an inline comment for a genuine one-off:

```python
if sys.platform == "win32":  # pragma: no cover - needs a Windows runner
    ...
```

Rules for it: same line as the branch it excuses, an explicit reason after the dash, and never on a
whole function, a module, or a block containing logic you would want tested if it broke. Every
`pragma: no cover` is a claim that the code below cannot run in this environment; if that claim is
false, the pragma is hiding the bug you are looking for.

## When the floor fails

```
TOTAL          310     76    118     11   79.7%
FAIL Required test coverage of 81% not reached. Total coverage: 79.7%
```

The message names the deficiency; the `Missing` column says where. Work it in this order:

1. Run `uv run nox -s coverage` to get the full report plus `htmlcov/index.html`, which shows the
   uncovered lines in context rather than as ranges.
2. Start with the file that has the most *missed* lines, not the lowest percentage — a tiny module
   at 40% costs nothing and a large one at 79% costs everything.
3. Write behaviour tests for the gaps: inputs, expected outputs, errors. A test for the guard's
   arm usually earns several lines and one branch at once, then re-run the session.

Then delete the temptation cases:

| Symptom | Wrong fix | Right fix |
|---|---|---|
| Total is 80.0 and the build passes | lower `fail_under` to 80 | keep 81; the number itself is the requirement |
| One big module drags the total down | `exclude_also` for that module | test the module's public behaviour |
| Assertion-free tests raise the number | keep them | delete them; they will pass while the code is broken |
| A `# pragma: no cover` on a whole function | keep it | narrow it to the untestable line or remove it |
| Coverage differs between local and CI | run the suite in CI only | same command both sides: `nox -s tests` |

Coverage is a diagnostic, not a target. The quality bar is behavioural — public API, error paths,
boundaries, invalid input, regression tests for fixed bugs — and a project can be at 84% with those
and at 95% without them.

## In CI

The workflow reuses the session rather than spelling out flags, so there is nothing to drift:

```yaml
      - name: Run the test session
        run: uv run --frozen nox -s tests
      - uses: actions/upload-artifact@...
        if: always()
        with:
          name: coverage-xml
          path: coverage.xml
          if-no-files-found: warn
```

`if: always()` is the important line: the run that failed on the floor is precisely the run whose
`coverage.xml` you want. The XML is the machine-readable form of the same totals, for tools that
read Cobertura-style output, while the terminal report stays the human summary. No service is wired
up in the template — the artefact is there so you can add one later without touching the pipeline.

## Artefacts

All four outputs are generated and git-ignored; commit none of them.

| Path | Produced by | Contents |
|---|---|---|
| `.coverage` | every run with `--cov` | Binary data file; the input to `coverage report`, `coverage html`, `coverage combine` |
| `.coverage.*` | parallel runs | Fragments that `combine` merges into `.coverage` |
| `coverage.xml` | `--cov-report=xml` | Cobertura-style XML, uploaded by CI |
| `htmlcov/` | `--cov-report=html` | `index.html` plus one page per module, the fastest way to see a gap in context |

## Related

* `SKILL.md` — stage 5 of the adoption sequence, and the suite layout the floor is measured over.
* `manifests.md` — the `pyproject.toml` these tables live in, including the `dev` group that
  provides `pytest-cov` and the `[tool.pytest.ini_options]` markers.
* `tooling.md` — the `tests`, `tests_unit` and `tests_integration` sessions in full, the `uv`
  backend, and the workflow that runs them.
