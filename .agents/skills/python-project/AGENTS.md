# AGENTS.md — working in the `python-project` skill

This file is the entry point for any agent — Claude Code, Codex, Cursor, Copilot, a
hand-rolled loop — that is asked to change this skill. `CLAUDE.md` adds nothing
project-specific on top of it; if the two ever disagree, this file is correct.

## What this repository is

A single Agent Skill. `SKILL.md` is the agent-facing manual, `template/` is the
runnable project it renders, `references/` is the depth a stage loads when it needs it,
`scripts/` is the machinery, and `tests/` proves the machinery can fail.

Nothing here is a normal Python package: there is no `pyproject.toml` at the skill root
and nothing is installed. The scripts run on a bare `python3`.

## The three commands

```bash
python3 scripts/validate_template.py            # 18+ structural checks, exit 0 when consistent
python3 -m pytest tests -q                      # the validator's own suite
python3 scripts/scaffold.py /tmp/demo --project-name demo --dry-run   # what a project would get
```

Run all three before claiming a change works. A template edit that leaves the validator
green but the suite red has usually made the validator unable to fail.

## Invariants — break one and you have broken the skill

1. **One source of truth per fact.** The Python floor lives in
   `template/pyproject.toml:requires-python`; the session list lives in
   `template/noxfile.py`; the coverage floor is `fail_under`, which must stay paired with
   `--cov-fail-under` on the `coverage` session and remain strictly above 80. Where a
   value is duplicated on purpose (a hook entry that runs a session, a table that
   documents a session), the duplication is deliberate and the validator checks it.
2. **The session vocabulary is closed.** Twelve names, listed in `EXPECTED_SESSIONS` and
   quoted in `SKILL.md`, `README.md`, `CONTRIBUTING.md`, the hooks and the workflows. Add
   a session only by changing all of them in one commit — the validator compares the
   tables against `noxfile.py` and names the file that disagrees.
3. **No reference project leaks.** `check_leakage` scans every shipped file for names,
   authors and absolute paths that must not travel with the skill. The blocklist is
   stored split so this repository does not contain the strings it forbids; do not
   "simplify" it into plain literals.
4. **Does the standard library suffice?** Yes, except PyYAML, which is used when
   importable and reported as an unchecked YAML file when it is not. Anything else that
   becomes a hard dependency breaks the skill on a machine that has only `python3`.
5. **Generated projects must stay runnable.** `template/` is not a gallery of snippets:
   every file in it is copied into someone's repository and executed there. A change that
   renders but does not run is a regression, whatever the validator says.

## How to change something

| You want to change | Edit | Then |
|---|---|---|
| A tool version, or a lint/type/test setting | `template/pyproject.toml` | `references/manifests.md` if a field moved |
| A session | `template/noxfile.py` + `SKILL.md` + `README.md` + `CONTRIBUTING.md` | validator `[sessions]` |
| A hook | `template/.pre-commit-config.yaml` | keep commit-fast / push-slow |
| CI | `template/.github/workflows/` | SHA pins, `permissions`, `concurrency`, `timeout-minutes`, `--frozen` |
| A check | `scripts/validate_template.py` | a test in `tests/` that makes it fail |
| The workflow the agent follows | `SKILL.md` | keep it under the 1024-character description limit |

After a template change, render and run a real project, because the validator cannot see
whether `uv run nox` still passes:

```bash
python3 scripts/scaffold.py /tmp/check --project-name check --no-git
cd /tmp/check && uv lock && uv sync --frozen --group dev && uv run nox
```

## Style

English, present tense, no marketing. Comments explain *why* a line is there, never what
it does. A file that needs a caveat states it where the caveat applies, not in a README
nobody reads at the moment of the mistake.
