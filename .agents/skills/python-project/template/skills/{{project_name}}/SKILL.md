---
name: {{project_name}}
description: "Work inside the {{project_name}} repository — its toolchain, its session vocabulary, its coverage floor and its release path — using the project's own conventions rather than a generic Python checklist. Use when asked to add a feature, fix a bug, add or change a test, bump a dependency, raise coverage, explain why a session or CI job is failing, prepare a release, or change pyproject.toml, noxfile.py, a hook or a workflow in this project."
---

# {{project_name}}

The project-specific half of working in this repository. The generic toolchain — uv, nox,
ruff, ty, pytest, coverage, prek, Hatchling, GitHub Actions — is documented in `AGENTS.md`
and `CONTRIBUTING.md`; this file holds what is true *here* and cannot be derived from a
standard.

## Activate this skill when

- The task touches `src/{{package_name}}/`, `tests/`, `noxfile.py`, `pyproject.toml`, the
  hooks or a workflow.
- A gate is red and someone wants to know why.
- A release is being prepared.

Skip it for questions that have nothing to do with this repository's code or toolchain.

## The invariant that decides most arguments

`uv run nox` is the definition of green. The five default sessions — `lint`, `typecheck`,
`tests`, `build_check`, `prek` — run the same way locally and in CI, through `--frozen`
installs, so there is no "works on my machine" left to appeal to. If it does not pass, the
change is not finished.

## Domain notes to fill in

This section is the reason the skill exists, and it is the one part the scaffolder cannot
write. Replace these placeholders with what a new contributor could not infer:

- **What the package is for**, in one paragraph, and the one thing it must never get wrong.
- **The public surface** — which names in `{{package_name}}.__init__` are contract, and
  which are internal despite being importable.
- **The invariants** that a plausible-looking change could break: ordering, idempotence,
  thread-safety, encoding, a schema that must not drift.
- **The expensive paths** — where a careless test would be slow or flaky, and the fixture
  that exists to prevent it.
- **The known gaps**, written down rather than discovered again.

## Working here

```bash
uv run nox                      # every default gate
uv run nox -s tests             # just the suite, with the coverage floor
uv run nox -s coverage          # the same suite with the HTML report
```

- A new dependency goes in `[project].dependencies`, then `uv lock`, then both files are
  committed together. A new *tool* goes in the `dev` group, never in a published extra.
- A behaviour change arrives with a test that fails without it, and a `CHANGELOG.md` entry.
- Coverage failing means a missing branch, not a threshold to lower — the floor is 81 and it
  only moves up.

## Definition of done

1. `uv run nox` is green, and the output was actually seen.
2. `CHANGELOG.md` has an entry under `## [Unreleased]` if user-visible behaviour changed.
3. `git status --short` shows no `.cache/`, no stray `dist/`, and no unexpected `uv.lock`.
4. Anything that could not be checked — no network, a missing interpreter — is stated, with
   the error, rather than reported as a pass.
