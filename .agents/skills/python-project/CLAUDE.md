# CLAUDE.md

Claude-specific notes for this repository. The rules themselves live in
[`AGENTS.md`](AGENTS.md) — read that first, and treat it as authoritative if the two
files ever disagree. This file only says what a Claude Code session does differently.

## Before you edit

Load only what the task needs. `SKILL.md` is the manual; `references/tooling.md`,
`references/project-types.md`, `references/coverage.md` and `references/manifests.md` are
each 300-odd lines and relevant to one stage at a time. Reading all five to change a hook
wastes the context that the change itself needs.

## Commands Claude should prefer

```bash
python3 scripts/validate_template.py --verbose      # what passed, and what was skipped
python3 scripts/validate_template.py --json out.json   # when you need to diff two reports
python3 -m pytest tests -q -x                        # stop at the first broken rule
python3 scripts/scaffold.py /tmp/demo --project-name demo --dry-run
```

`--verbose` matters here more than usual: the report distinguishes *checked and passed*
from *not checked because PyYAML is absent*, and only the verbose output shows which is
which. Do not read "18 passed" as "everything was looked at".

## What to check before you answer

1. The three commands run and exit 0.
2. If you touched `template/`, a rendered project still passes
   `uv run nox` — scaffold into `/tmp`, never over an existing directory.
3. If you touched `SKILL.md`, the frontmatter still has `name: python-project` (matching
   the directory) and a `description` under 1024 characters that still says *when* to use
   the skill.
4. If you added a file under `template/`, it is listed in the discovery/required sets in
   `scripts/validate_template.py`, so its absence is caught rather than assumed.

## Traps that have already cost time

- The `prek` session runs `prek run --all-files`, which needs a Git repository and a
  staged index. A fresh target therefore needs `git init` **and** `git add -A`; the
  scaffolder does both, and `--no-git` opts out.
- Ruff at its default 88 columns reformats files this repository keeps at 100. Pass
  `--line-length 100` when invoking it directly.
- Blocked strings in `check_leakage` are stored as fragments. Writing them out in full
  "for clarity" reintroduces exactly the leak the check exists to prevent.
