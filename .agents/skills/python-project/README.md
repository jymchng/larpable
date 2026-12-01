# python-project

A Claude Code skill for Python project scaffolding: it inspects a repository, classifies what kind
of project it is, and leaves behind a runnable, internally consistent toolchain — `pyproject.toml`,
`noxfile.py`, `uv.lock` discipline, ruff, ty, pytest with branch coverage, git hooks, three GitHub
workflows and a release path — with every check reachable through one command.

Three properties define it, and they are the reason to prefer it over a checklist of files to copy:

- **One source of truth per fact.** The Python floor is in `requires-python` and nowhere else; the
  session list is in `noxfile.py` and nowhere else; the coverage floor is stated once. Where a value
  legitimately appears twice (a hook entry and a session command), the reason is written down next
  to it.
- **Checks, not claims.** Two scripts make the standard testable: a validator that fails when the
  template drifts, and a test suite that breaks one rule per test to prove the validator can fail.
- **The gates run the same way locally and in CI.** Workflows call `uv run --frozen nox -s <session>`
  and nothing else, so the command a developer types and the command CI runs are byte-identical.

Runs on the standard library, with PyYAML used when it is importable — without it the YAML files are
reported as unchecked rather than silently passing. Reads only the tree it is pointed at, and refuses
to overwrite a non-empty target.

---

## 1. Requirements

**Required**

| Requirement | Why |
|---|---|
| Claude Code | The skill is invoked as `/python-project` or discovered from its description |
| Python 3.11+ | `scripts/` uses `tomllib`, and the template targets `>=3.11` by default |
| `uv` | Resolves the lockfile and runs every session; the scripts themselves do not need it |
| `git` | The `prek` session runs `prek run --all-files`, which requires a repository |
| Network access | The first `uv lock` resolves dependencies; CI needs it to fetch actions |

Nothing else is installed globally: nox, ruff, ty, pytest and prek all live in the project's `dev`
dependency group and run through `uv run` inside the project's own environment.

**Optional**

| Tool | Needed for |
|---|---|
| Multiple CPython versions | The `tests` session runs on every version in the matrix; `uv` downloads any that are missing |
| Docker | Reproducing a minimal-interpreter bug without touching the host |
| GitHub CLI | Reading workflow runs after a push |
| A PyPI Trusted Publisher | Publishing on tag; the `release` workflow is useless without one registered |

**Tested on.** Python 3.12.13 driving the scripts, with `uv` 0.11.8, CPython 3.11.15 and 3.12.13
installed, and network access to PyPI. The template's rendered project was executed end to end: `uv
lock`, `uv sync --frozen`, and every session (`lint`, `format_check`, `typecheck`, `tests`,
`coverage`, `build_check`) plus the default `nox` run, with `twine check --strict` passing on both the
wheel and the sdist.

---

## 2. Install

A skill is a directory whose `SKILL.md` carries YAML frontmatter; the directory name (or the
frontmatter `name`) becomes the command, so this directory is already named correctly
(`name: python-project` must match its parent directory).

### Personal install (every project on this machine)

```bash
mkdir -p ~/.claude/skills
cp -R python-project ~/.claude/skills/python-project
```

or symlink it, so edits and `git pull` are picked up without re-copying:

```bash
mkdir -p ~/.claude/skills
ln -s "$PWD/python-project" ~/.claude/skills/python-project
```

### Project install (checked in with the repository)

```bash
mkdir -p .claude/skills
ln -s "$PWD/python-project" .claude/skills/python-project   # or cp -R
```

### Verify before you trust it

```bash
cd python-project
python3 scripts/validate_template.py            # 19 checks over the skill itself
python3 -m pytest tests -q                      # 37 tests, offline, a few seconds
```

Two install traps: do **not** name the folder `synced` (reserved for skills downloaded from
claude.ai), and if the folder disappears later check `~/.claude/skills/.trash/`.

---

## 3. Invocation

Explicit:

```
/python-project                            # inspect and configure the project in this directory
/python-project path/to/other/project      # work on another checkout
```

Discovered automatically when the request matches its description, for example:

- "set up this project properly", "scaffold a new Python project"
- "add linting and type checking", "add pre-commit hooks", "raise coverage above 80%"
- "our CI is red", "why does `uv sync` fail", "migrate off poetry / pip-tools / setup.py"
- "add PyPI publishing on tag", "make our repositories share one toolchain"

On a project with no `pyproject.toml` the skill scaffolds the template rather than hand-writing
files; on a project that already has one it edits in place and leaves working behaviour intact until
the new gates are proven.

---

## 4. Quick start (what the agent runs, and what you get)

```bash
cd python-project
python3 scripts/validate_template.py                 # the skill is consistent before you trust it
python3 scripts/scaffold.py ../my-project --project-name my-project \
        --description "Typed helpers for X" --python-floor 3.11 \
        --python-matrix 3.11,3.12 --primary-python 3.11
```

That writes 25 files, renders the nine tokens, initialises a Git repository on `main` with the tree
staged, validates the result (15 project-mode checks) and prints the real next steps:

```bash
cd ../my-project
uv lock                       # generate uv.lock; review and commit it
uv sync --frozen --group dev
uv run nox                    # lint, typecheck, tests, build_check, prek
uv run prek install           # wire the hooks into this clone
```

`python3 scripts/scaffold.py --help` lists the token flags; `--dry-run` prints the file map and
writes nothing; `--no-git` skips repository initialisation.

Existing project, no scaffolding:

```bash
uv sync --group dev           # add --frozen once uv.lock is committed
uv run pytest -q              # establish a baseline before changing anything
```

---

## 5. What it produces

| Artefact | Contents |
|---|---|
| `pyproject.toml` | Metadata, runtime deps, PEP 735 `dev` group, Hatchling backend, `[tool.ruff]`, `[tool.ty]`, `[tool.pytest.ini_options]`, `[tool.coverage.*]` |
| `noxfile.py` | The 12 sessions below, on the `uv` backend, each installing `--frozen --group dev` |
| `.pre-commit-config.yaml` | Fast hooks on commit (whitespace, yaml/toml/json, ruff via `uv run`), slow ones on push (ty, unit tests) |
| `.github/workflows/` | `tests.yml`, `lint.yml`, `release.yml` — SHA-pinned, least-privilege `permissions`, `concurrency`, `timeout-minutes` |
| `src/<package>/` | A working package with typed code and tests that actually cover it |
| `tests/` | `unit/` and `integration/`, strict pytest configuration, `filterwarnings = ["error"]` |
| `README.md`, `CONTRIBUTING.md` | Real documentation whose session tables the validator cross-checks |
| `MANIFEST.in`, `.python-version`, `.gitignore` | The remaining manifests, each with its ownership stated |
| `AGENTS.md`, `CLAUDE.md` | The invariants for anyone changing the project, and the Claude-specific companion that points at them |
| `LICENSE`, `CHANGELOG.md` | The licence the metadata names, and the change history under `## [Unreleased]` |
| `llms.txt`, `llms-full.txt` | The project as a short link map, then as one self-contained text |
| `skills/README.md`, `skills/<project-name>/SKILL.md` | The contract for the project's own `skills/` directory, and the project's own skill |

Sessions, in the vocabulary the validator enforces:

| Session | Does | Default gate |
|---|---|---|
| `lint` | `ruff check` + `ruff format --check`, never fixing | yes |
| `format` | `ruff format` + `ruff check --fix`, mutating | no |
| `format_check` | `ruff format --check` alone, for hooks | no |
| `typecheck` | `ty check` | yes |
| `tests` | full suite with the coverage floor, every supported Python | yes |
| `tests_unit` / `tests_integration` | one directory only, no coverage | no |
| `coverage` | full suite, floor, terminal + XML + HTML reports | no |
| `build` / `build_check` | build into a clean `dist/`; then `twine check --strict` and archive-content assertions | `build_check` yes |
| `prek` | `prek run --all-files` | yes |
| `clean` | remove build, coverage and cache artefacts | no |

---

## 6. Capabilities

- **Classification from evidence.** A package with `[project.scripts]` is a CLI, a server framework
  in the dependencies is a web API, `src/` plus a public `__init__` is a library. Ambiguity resolves
  to the least-presumptuous type (library), and `references/project-types.md` carries the deltas for
  each type, including native extensions, per-OS CI matrices and the conditional `docs` session.
- **Coverage that means something.** Branch coverage on, a floor of 81 (strictly above the usual 80),
  enforced twice — `fail_under` in the config and `--cov-fail-under` on the session command — so a
  bare `pytest` run cannot be laxer than the gate.
- **Typing that fails the build.** `ty` is wired into the dev group, a session, a pre-push hook, CI
  and its own config; the validator fails if any one of those is missing.
- **Hooks that are not theatre.** Fast checks on commit, slow ones on push, every hook calling
  `uv run` so it uses the locked environment rather than a separately pinned copy of ruff.
- **Release on tag.** Build once, publish to PyPI through OIDC Trusted Publishing, attach the
  artefacts to a GitHub release, with the same `build_check` gate before anything is uploaded.
- **A validator with its own tests.** 19 skill-mode checks and 15 project-mode checks, and 37 tests
  that each break one rule so a green run is evidence rather than a formality.

---

## 7. Configuration

Nine substitution tokens, all rendered by the scaffolder from its flags:

| Token | Flag | Default | Appears in |
|---|---|---|---|
| `{{project_name}}` | `--project-name` | required | `pyproject.toml`, README, workflows |
| `{{package_name}}` | `--package-name` | derived from the project name | `src/…`, coverage args, `check_dist.py` |
| `{{description}}` | `--description` | a placeholder sentence | `pyproject.toml` |
| `{{author_name}}` | `--author-name` | `A. Person` | `pyproject.toml` |
| `{{author_email}}` | `--author-email` | `author@example.com` | `pyproject.toml` |
| `{{license_id}}` | `--license` | `MIT` | `pyproject.toml` (PEP 639 SPDX string) |
| `{{python_floor}}` | `--python-floor` | `3.11` | `requires-python` |
| `{{primary_python}}` | `--primary-python` | `3.12` | `.python-version`, session interpreters |
| `{{python_matrix}}` | `--python-matrix` | `3.11,3.12,3.13` | the `tests` session's interpreter list |

One placeholder is deliberately left un-rendered: `OWNER` in `[project.urls]`, because the hosting
account is not knowable from the project name. The scaffolder, `pyproject.toml` and
`references/manifests.md` each say so, and the release workflow will not publish without it.

---

## 8. Limitations

- **CI is written, not run.** The workflows are validated structurally (pins, permissions,
  concurrency, timeouts, session names) and their actions resolve on GitHub, but nothing here has
  executed them in Actions. A first push is still the first real run.
- **Releases need setup outside the repository.** PyPI Trusted Publishing is registered per project
  on PyPI; the skill documents the step and cannot perform it.
- **Interpreter availability is the host's.** `nox -s tests` needs each version in the matrix;
  `uv` will download them, which costs a first-run delay and disk.
- **The template targets libraries and applications**, not monorepos, plugin ecosystems that demand a
  specific build backend, or C/C++ extensions out of the box — those are documented deltas in
  `references/project-types.md`, not shipped files.
- **No opinion about deployment.** No Dockerfile, no infrastructure, no `docker-compose`: this is the
  project's engineering scaffolding, not its runtime topology.
- **Windows is not exercised.** The template's sessions, hooks and workflows are POSIX; per-OS CI is
  documented (`strategy.matrix.os`, unique artifact names) but the local path is Linux/macOS.

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `validator` fails `[sessions]` | A session was renamed in `noxfile.py` but a table still lists the old name | Update the table in `README.md`, `CONTRIBUTING.md` and `SKILL.md`; the check names all three |
| `validator` fails `[coverage]` | `fail_under` and `--cov-fail-under` disagree | Both are intentional duplicates — change them together, and keep the value above 80 |
| `prek` session: "Not in a Git repository" | `prek run --all-files` needs a repo | `git init -b main && git add -A` — the scaffolder does both automatically |
| `prek` passes but checks nothing | `--all-files` reads the index, and nothing is staged | `git add -A`, then re-run; a fresh repo with no tracked files has nothing to check |
| `uv sync --frozen` fails before the first lock | No `uv.lock` yet | `uv lock` first, review it, commit it |
| CI fails on a stale lock | `--frozen` refuses to re-resolve | Run `uv lock` locally and commit the result |
| `ty` reports a version it cannot find | A second Python version pinned outside `requires-python` | Delete the duplicate; ruff's `target-version` and ty's analysis version must both derive from `requires-python` |
| `twine check` rejects the distribution | Wrong glob (`dist/*` swallows `dist/.gitignore`) | Use `dist/*.whl dist/*.tar.gz`, as the template's session does |
| `build_check` fails on archive contents | `tests/` or `.cache/` reached the sdist | Fix `[tool.hatch.build.targets.sdist]`; `scripts/check_dist.py` names the offending entry |
| Coverage drops after a refactor | New branches without tests | `nox -s coverage` for the missing-lines report; do not lower the floor to make it pass |
| A session passes locally but fails in CI | Something is installed outside the lock | Every gate must run through `uv run --frozen`; a globally installed ruff hides a missing pin |

---

## 10. Development and validation

```bash
cd python-project
python3 scripts/validate_template.py                  # 19 checks over the skill
python3 scripts/validate_template.py --verbose        # show the passes as well
python3 scripts/validate_template.py --json           # machine-readable report
python3 scripts/validate_template.py --project DIR    # 15 checks over a rendered project
uv run --no-project --with pytest --with pyyaml pytest tests -q    # 37 tests
```

What the validator checks, in order: the 12 required template files, the nine tokens (declared, used,
and no `{{ }}` residue after rendering), TOML/Python/YAML syntax *after* rendering, the 12-session
vocabulary against `README.md`/`CONTRIBUTING.md`/`SKILL.md` and every `nox -s` in the workflows, the
hook ids and their two stages, `fail_under > 80` and its agreement with the session, ty's five
wiring points, workflow safety (SHA pins, `permissions`, no `write-all`, `concurrency`,
`timeout-minutes`, `--frozen`), manifest agreement with the standard, `SKILL.md` frontmatter, leakage
of reference-project names, and the archive checker.

`tests/` proves the validator can fail: most tests break one rule in a throwaway copy — floor at 80,
floor mismatch, ty removed from the dev group, a renamed session, an undeclared token, a leaked
name, missing workflow `permissions`, unparsable YAML, a cache directory that must not be walked or
copied — and assert the matching check fails. The rest assert the positive contract (token
rendering, import-name derivation, refusals, dry run), so neither direction can rot unnoticed.

Development material that is not shipped with the skill lives outside this directory.

### Repository layout

```
python-project/
├── SKILL.md              the agent-facing workflow (the only file loaded at activation)
├── README.md             this file — install, use, configure, troubleshoot
├── AGENTS.md             the invariants for changing the skill; CLAUDE.md is its Claude companion
├── CHANGELOG.md          what changed, and which rendered file each change touched
├── LICENSE               MIT, matching `license: MIT` in SKILL.md's frontmatter
├── llms.txt              this skill as a short link map, for models
├── llms-full.txt         this skill as one self-contained document
├── references/           operational depth, loaded only when a stage needs it:
│                         tooling.md (why each tool, core vs optional), project-types.md
│                         (per-type and per-OS deltas), coverage.md (branch coverage, the
│                         81% floor, gaps), manifests.md (field-by-field ownership)
├── scripts/              scaffold.py (render the template) and validate_template.py (19 checks)
├── template/             a complete runnable project, nine substitution tokens, 25 files
├── skills/README.md      the contract a rendered project's own skills/ directory follows
└── tests/                the validator's and scaffolder's own suite, one broken rule per test
```

Licence: MIT for this skill. The template it renders is offered under the same terms; a generated
project carries the licence named by `--license`.
