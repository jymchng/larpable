# Changelog

Every version of this skill that a project could have been scaffolded from, and every
change that would alter a rendered project, is recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the skill uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Two rules make the file useful rather than decorative:

- A change that alters a rendered file is a **breaking** change for anyone re-scaffolding
  or diffing against the template, even when it looks cosmetic in this repository.
- Every entry names the file it touched. A reader deciding whether to re-render needs to
  know what moved, not just that something moved.

## [Unreleased]

## [1.1.0] — 2026-02-14

### Added

- `README.md` — install, invocation, configuration, troubleshooting and the file map, so
  the skill is discoverable the same way as its siblings.
- The discovery set, rendered into every project: `LICENSE`, `CHANGELOG.md`, `CLAUDE.md`,
  `AGENTS.md`, `llms.txt`, `llms-full.txt`, `skills/README.md` and
  `skills/<project-name>/SKILL.md`. An agent that lands in a project now finds the rules
  and the commands without being told where to look.
- `scripts/validate_template.py`: a `[discovery]` check for each of those artefacts, in
  skill mode and in project mode.
- `scripts/validate_template.py`: `parse_frontmatter_block()`, a standard-library reader
  for `name`/`description`/`license` scalars, so the frontmatter check no longer fails
  with "description is missing" on an interpreter without PyYAML.

### Fixed

- `scripts/scaffold.py`: `git init -b main` plus `git add -A` on a fresh target. The
  `prek` session runs `prek run --all-files`, which exits 2 outside a repository and
  passes vacuously in a repository with nothing staged; both failure modes are gone.
  New `--no-git` flag for targets that must stay outside version control.

## [1.0.0] — 2026-02-10

First complete release: `SKILL.md`, the runnable `template/`, the four `references/`
documents, `scripts/scaffold.py`, `scripts/validate_template.py` and the test suite.

### Added

- `template/` — `pyproject.toml` (uv, Hatchling, ruff, ty, pytest, coverage),
  `noxfile.py` with the twelve sessions, `.pre-commit-config.yaml` with the commit/push
  split, the three GitHub workflows, `MANIFEST.in`, `.python-version`, `.gitignore`,
  `README.md`, `CONTRIBUTING.md`, `scripts/check_dist.py` and a working `src/` + `tests/`
  package.
- `references/tooling.md`, `references/project-types.md`, `references/coverage.md`,
  `references/manifests.md`.
- `scripts/validate_template.py` — eighteen structural checks, split between skill mode
  and project mode.
- `scripts/scaffold.py` — renders the template and validates the result.
- `tests/` — the validator's own suite, one broken rule per test.

[Unreleased]: https://github.com/OWNER/ai-skills/compare/python-project-v1.1.0...HEAD
[1.1.0]: https://github.com/OWNER/ai-skills/compare/python-project-v1.0.0...python-project-v1.1.0
[1.0.0]: https://github.com/OWNER/ai-skills/releases/tag/python-project-v1.0.0
