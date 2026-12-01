#!/usr/bin/env python3
"""Validate the shipped template, and any project rendered from it.

The template is configuration, and configuration fails silently: a TOML file that
no longer parses, a session renamed in `noxfile.py` but not in the README table, a
coverage floor that drifted from 81 to 80, a type checker that is installed but
never invoked by CI. None of those make a green build go red, so none of them get
found by running the project's own gates. They get found here.

What is checked
---------------
* **Syntax after rendering.** `tomllib`, `ast` and (when PyYAML is installed) the
  YAML parser run over *rendered* files, because the raw template cannot be parsed:
  the import name is a `{{package_name}}` token.
* **Token discipline.** Every token used is declared, every declared token is used,
  and no `{{` survives rendering.
* **Session vocabulary.** The `@nox.session` functions are the authority; the
  session tables in `README.md`, `CONTRIBUTING.md` and `SKILL.md`, the `nox -s`
  references in workflows, and the hook entries must all name exactly those
  sessions.
* **The coverage floor.** `fail_under` must be greater than 80, and the session's
  `--cov-fail-under` must carry the same number.
* **Type-checker wiring.** `ty` must be in the dev group, in a `typecheck` session,
  in a hook, and in a workflow.
* **Workflow safety.** Full-SHA action pins, least-privilege `permissions`,
  `concurrency`, `timeout-minutes`, and `--frozen` on every `uv run nox`.
* **Frontmatter.** `SKILL.md` must have a valid Agent Skills header whose `name`
  matches its directory and whose `description` fits the 1024-character limit.
* **Leakage.** No reference-project name, author or absolute path may appear in a
  shipped file. The blocklist is stored split, so this script does not itself
  contain the strings it forbids.

Read-only apart from an optional `--json` report path. Standard library only;
PyYAML is used when present and the limitation is reported when it is not.

Usage
-----
    python3 scripts/validate_template.py
    python3 scripts/validate_template.py --project /tmp/rendered-project
    python3 scripts/validate_template.py --json report.json --verbose
"""

from __future__ import annotations

import argparse
import ast
import json
import pathlib
import re
import sys
import tomllib
from typing import Any, Iterable, Sequence

try:  # optional: YAML syntax checking is the only thing that needs it
    import yaml
except ImportError:  # pragma: no cover - exercised on machines without PyYAML
    yaml = None  # type: ignore[assignment]

#: YAML's own parse error, or ``ValueError`` when PyYAML is absent so the tuple
#: below stays valid either way.
YAML_ERROR: type[Exception] = yaml.YAMLError if yaml is not None else ValueError

# --------------------------------------------------------------------------- #
# Substitution tokens
# --------------------------------------------------------------------------- #

#: Sample values used to render the template for parsing. They are deliberately
#: dull: a value with a space or a quote in it would test the renderer rather than
#: the file it lands in.
SAMPLE_VALUES: dict[str, str] = {
    "project_name": "example-project",
    "package_name": "example_project",
    "description": "An example Python project on the standard toolchain.",
    "author_name": "Example Author",
    "author_email": "author@example.com",
    "license_id": "MIT",
    "python_floor": "3.11",
    "primary_python": "3.12",
    "python_matrix": '["3.11", "3.12", "3.13"]',
}

TOKEN_RE = re.compile(r"\{\{\s*([a-z_]+)\s*\}\}")

REQUIRED_TEMPLATE_FILES = (
    "pyproject.toml",
    "noxfile.py",
    ".pre-commit-config.yaml",
    ".gitignore",
    ".python-version",
    "MANIFEST.in",
    "README.md",
    "CONTRIBUTING.md",
    ".github/workflows/tests.yml",
    ".github/workflows/lint.yml",
    ".github/workflows/release.yml",
    "scripts/check_dist.py",
    "LICENSE",
    "CHANGELOG.md",
    "CLAUDE.md",
    "AGENTS.md",
    "llms.txt",
    "llms-full.txt",
    "skills/README.md",
    "skills/{{project_name}}/SKILL.md",
)

#: The discovery set: what an agent needs in order to find the rules without being told
#: where they are. Seven of the eight live at fixed paths; the eighth is the project's own
#: skill, whose directory is named after the project and is therefore matched rather than
#: listed. The skill package itself carries the same seven and no ``skills/<name>/`` of its
#: own, because the Agent Skills layout puts its ``SKILL.md`` at the package root.
DISCOVERY_FILES = (
    "LICENSE",
    "CHANGELOG.md",
    "CLAUDE.md",
    "AGENTS.md",
    "llms.txt",
    "llms-full.txt",
    "skills/README.md",
)

#: The twelve session names the standard fixes. A thirteenth may be added, but
#: only by changing this list and every table that quotes it in the same commit.
EXPECTED_SESSIONS = frozenset(
    {
        "lint",
        "format",
        "format_check",
        "typecheck",
        "tests",
        "tests_unit",
        "tests_integration",
        "coverage",
        "build",
        "build_check",
        "prek",
        "clean",
    }
)

#: Names that must never appear in a shipped file, stored as fragments so that
#: grepping this script for the leaked names does not match the blocklist itself.
BLOCKED_FRAGMENTS: tuple[tuple[str, ...], ...] = (
    ("agent", "hicc"),
    ("all-llm-", "providers-", "proxy"),
    ("fastapi-", "shield"),
    ("attribut", "dict"),
    ("conditional-", "method"),
    ("asyncmove-", "auth"),
    ("modal-", "projects"),
    ("jym", "chng"),
    ("vulnerabilities-", "scan"),
    ("/ro", "ot/"),
    ("tmp", "work"),
)

_SKILL_ROOT = pathlib.Path(__file__).resolve().parent.parent

#: Directories that never contain a shipped file: VCS metadata, tool caches and build
#: output. They are skipped when walking for the leakage check and when copying the
#: template into a target, so a cache cannot be audited as if it were source — and,
#: just as importantly, cannot be copied into someone's new project.
SKIP_DIRS = frozenset(
    {
        "__pycache__",
        ".git",
        ".venv",
        ".nox",
        ".cache",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        ".tox",
        "htmlcov",
        "dist",
        "build",
    }
)


class Report:
    """Collect check results and decide the exit status."""

    def __init__(self) -> None:
        self.entries: list[dict[str, str]] = []

    def add(self, level: str, check: str, message: str) -> None:
        self.entries.append({"level": level, "check": check, "message": message})

    def ok(self, check: str, message: str = "") -> None:
        self.add("PASS", check, message)

    def warn(self, check: str, message: str) -> None:
        self.add("WARN", check, message)

    def error(self, check: str, message: str) -> None:
        self.add("FAIL", check, message)

    @property
    def failed(self) -> bool:
        return any(entry["level"] == "FAIL" for entry in self.entries)

    def summary(self) -> dict[str, int]:
        counts = {"PASS": 0, "WARN": 0, "FAIL": 0}
        for entry in self.entries:
            counts[entry["level"]] += 1
        return counts


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def render(text: str, values: dict[str, str]) -> str:
    """Replace every ``{{token}}`` in ``text``; unknown tokens are left alone."""
    return TOKEN_RE.sub(lambda match: values.get(match.group(1), match.group(0)), text)


def token_values(overrides: dict[str, str] | None = None) -> dict[str, str]:
    """Return the sample substitution values, with any overrides applied."""
    values = dict(SAMPLE_VALUES)
    if overrides:
        values.update(overrides)
    return values


def walk_files(root: pathlib.Path) -> Iterable[pathlib.Path]:
    """Yield every regular file under ``root``, skipping generated directories."""
    for path in sorted(root.rglob("*")):
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        if path.is_file():
            yield path


def read_text(path: pathlib.Path) -> str:
    """Read a file as UTF-8, returning an empty string on a decode error."""
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return ""


def parse_frontmatter_block(block: str) -> dict[str, str]:
    """Parse a YAML frontmatter block without PyYAML.

    The validator runs on a bare interpreter, so this small reader has to see the
    same `description`/`license` fields the real parser does. Without it the
    fallback reported "description is missing" and exited 1 on every machine
    that has no PyYAML, which is exactly the machine the fallback exists for.

    Only the top-level scalar forms a skill header may use are handled: plain
    scalars, single- and double-quoted scalars, and `>`/`|` block scalars joined
    over their indented continuation lines. Anything nested is ignored, because
    nothing in the header is checked below the top level.
    """
    data: dict[str, str] = {}
    lines = block.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        index += 1
        match = re.match(r"^([A-Za-z0-9_-]+):[ \t]*(.*)$", line)
        if match is None:
            continue
        key, rest = match.group(1), match.group(2).strip()
        if rest[:1] in {">", "|"}:
            parts: list[str] = []
            while index < len(lines) and (not lines[index].strip() or lines[index][:1] in " \t"):
                parts.append(lines[index].strip())
                index += 1
            joiner = "\n" if rest.startswith("|") else " "
            data[key] = joiner.join(part for part in parts if part).strip()
            continue
        if rest[:1] in {'"', "'"}:
            quote = rest[0]
            text = rest[1:]
            while not (text.endswith(quote) and len(text) > 1) and index < len(lines):
                text += " " + lines[index].strip()
                index += 1
            data[key] = text[:-1] if text.endswith(quote) else text
            continue
        data[key] = rest
    return data


def section_table(text: str, heading_pattern: str) -> list[list[str]]:
    """Return the first Markdown table found under a heading matching the pattern.

    Tables are the only place the session vocabulary is published, and a parser
    that grabbed every table in the file would compare the vocabulary against the
    manifest-responsibility table too.
    """
    rows: list[list[str]] = []
    in_section = False
    for line in text.splitlines():
        if line.startswith("#"):
            in_section = bool(re.search(heading_pattern, line, re.IGNORECASE))
            continue
        if not in_section or not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in re.split(r"(?<!\\)\|", line)[1:-1]]
        rows.append(cells)
    return rows


def first_column_backticks(rows: Sequence[Sequence[str]]) -> set[str]:
    """Return the backticked identifiers in the first column of a table."""
    names: set[str] = set()
    for row in rows:
        match = re.fullmatch(r"`([A-Za-z_][\w-]*)`", row[0]) if row else None
        if match:
            names.add(match.group(1))
    return names


def nox_session_names(noxfile_source: str) -> set[str]:
    """Return the names of every ``@nox.session``-decorated function."""
    tree = ast.parse(noxfile_source)
    names: set[str] = set()
    for node in tree.body:
        if not isinstance(node, ast.FunctionDef):
            continue
        for decorator in node.decorator_list:
            target = decorator.func if isinstance(decorator, ast.Call) else decorator
            text = ast.unparse(target)
            if text in {"nox.session", "session"}:
                names.add(node.name)
    return names


# --------------------------------------------------------------------------- #
# Checks
# --------------------------------------------------------------------------- #


def check_files_exist(root: pathlib.Path, template: pathlib.Path, report: Report) -> None:
    """Every file the standard names must be present in the template."""
    missing = [name for name in REQUIRED_TEMPLATE_FILES if not (template / name).is_file()]
    if missing:
        report.error("files", f"missing from template/: {', '.join(missing)}")
    else:
        report.ok("files", f"{len(REQUIRED_TEMPLATE_FILES)} required template files present")
    if not (root / "SKILL.md").is_file():
        report.error("files", "SKILL.md missing at the skill root")


def check_tokens(raw: dict[str, str], report: Report) -> dict[str, str]:
    """Token discipline, then rendering of every template file."""
    used: set[str] = set()
    for name, text in raw.items():
        for match in TOKEN_RE.finditer(text):
            used.add(match.group(1))

    unknown = sorted(used - set(SAMPLE_VALUES))
    if unknown:
        report.error("tokens", f"undeclared tokens used in template: {unknown}")
    unused = sorted(set(SAMPLE_VALUES) - used)
    if unused:
        report.warn("tokens", f"declared but unused tokens: {unused}")
    if not unknown:
        report.ok("tokens", f"{len(used)} tokens declared and used")

    values = token_values()
    rendered = {name: render(text, values) for name, text in raw.items()}
    leftovers = sorted(name for name, text in rendered.items() if re.search(r"(?<!\$)\{\{", text))
    if leftovers:
        report.error("tokens", f"unrendered braces remain in: {leftovers}")
    else:
        report.ok("tokens", "rendering leaves no {{ }} residue")
    return rendered


def check_syntax(rendered: dict[str, str], report: Report) -> dict[str, Any] | None:
    """Parse every rendered file with the parser its format requires."""
    parsed_toml: dict[str, Any] | None = None
    for name, text in sorted(rendered.items()):
        try:
            if name.endswith(".toml"):
                parsed_toml = tomllib.loads(text)
            elif name.endswith(".py"):
                ast.parse(text, filename=name)
            elif name.endswith((".yml", ".yaml")):
                if yaml is None:
                    report.warn("yaml", f"{name}: PyYAML absent, YAML not parsed")
                    continue
                yaml.safe_load(text)
        except (tomllib.TOMLDecodeError, SyntaxError, ValueError, YAML_ERROR) as exc:
            report.error("syntax", f"{name}: {exc}")
    if parsed_toml is None:
        report.error("syntax", "no rendered TOML parsed; pyproject.toml missing?")
    else:
        report.ok("syntax", "rendered TOML, Python and YAML parse")
    return parsed_toml


def check_sessions(
    rendered: dict[str, str], template: pathlib.Path, skill_root: pathlib.Path, report: Report
) -> None:
    """The noxfile is the authority; every published table must agree with it."""
    noxfile = rendered.get("noxfile.py")
    if noxfile is None:
        report.error("sessions", "noxfile.py did not render")
        return
    try:
        actual = nox_session_names(noxfile)
    except SyntaxError as exc:
        report.error("sessions", f"noxfile.py does not parse: {exc}")
        return

    if actual != set(EXPECTED_SESSIONS):
        missing = sorted(EXPECTED_SESSIONS - actual)
        extra = sorted(actual - EXPECTED_SESSIONS)
        report.warn(
            "sessions", f"vocabulary differs from the standard: missing={missing} extra={extra}"
        )
    else:
        report.ok("sessions", f"{len(actual)} sessions match the standard vocabulary")

    for name in ("README.md", "CONTRIBUTING.md"):
        rows = section_table(rendered.get(name, ""), r"session")
        published = first_column_backticks(rows)
        if published != actual:
            report.error(
                "sessions",
                f"{name} table disagrees with noxfile.py: "
                f"missing={sorted(actual - published)} extra={sorted(published - actual)}",
            )
        else:
            report.ok("sessions", f"{name} table lists exactly the nox sessions")

    skill_text = read_text(skill_root / "SKILL.md")
    published = first_column_backticks(section_table(skill_text, r"vocabular|session"))
    if published and published != actual:
        report.error(
            "sessions",
            f"SKILL.md vocabulary table disagrees: "
            f"missing={sorted(actual - published)} extra={sorted(published - actual)}",
        )
    elif not published:
        report.error("sessions", "SKILL.md has no session vocabulary table")
    else:
        report.ok("sessions", "SKILL.md vocabulary table lists exactly the nox sessions")

    referenced: set[str] = set()
    for name, text in rendered.items():
        if name.startswith(".github/workflows/"):
            referenced |= set(re.findall(r"nox -s ([\w-]+)", text))
    unknown = sorted(referenced - actual)
    if unknown:
        report.error("sessions", f"workflows call sessions that do not exist: {unknown}")
    else:
        report.ok("sessions", f"workflows reference only real sessions: {sorted(referenced)}")
    for required in ("tests", "lint", "typecheck"):
        if required not in referenced:
            report.error("sessions", f"no workflow runs `nox -s {required}`")

    hooks = rendered.get(".pre-commit-config.yaml", "")
    hook_targets = set(re.findall(r"id:\s*([\w-]+)", hooks))
    for expected in ("ruff-check", "ruff-format", "ty", "unit-tests"):
        if expected not in hook_targets:
            report.error("hooks", f"hook `{expected}` missing from .pre-commit-config.yaml")
    if {"ruff-check", "ruff-format", "ty", "unit-tests"} <= hook_targets:
        report.ok("hooks", "fast and slow hook stages both configured")


def check_coverage(
    pyproject: dict[str, Any] | None, rendered: dict[str, str], report: Report
) -> None:
    """The floor must be > 80 and identical in config and on the session."""
    if pyproject is None:
        report.error("coverage", "cannot check the floor without a parsed pyproject.toml")
        return
    report_section = pyproject.get("tool", {}).get("coverage", {}).get("report", {})
    run_section = pyproject.get("tool", {}).get("coverage", {}).get("run", {})
    floor = report_section.get("fail_under")
    if not isinstance(floor, int):
        report.error("coverage", "fail_under missing or not an integer")
        return
    if floor <= 80:
        report.error(
            "coverage", f"fail_under is {floor}; the requirement is strictly greater than 80"
        )
    else:
        report.ok("coverage", f"fail_under = {floor} (> 80)")
    if report_section.get("precision") != 1:
        report.warn("coverage", f"precision is {report_section.get('precision')}, expected 1")
    if run_section.get("branch") is not True:
        report.error("coverage", "branch coverage is off; set [tool.coverage.run] branch = true")

    session_floors = {
        int(value)
        for value in re.findall(r"--cov-fail-under=(\d+)", rendered.get("noxfile.py", ""))
    }
    if not session_floors:
        report.error("coverage", "noxfile.py passes no --cov-fail-under")
    elif session_floors != {floor}:
        report.error(
            "coverage", f"session floor {sorted(session_floors)} disagrees with fail_under {floor}"
        )
    else:
        report.ok("coverage", "session enforces the same floor as the config")


def check_typecheck(
    pyproject: dict[str, Any] | None, rendered: dict[str, str], report: Report
) -> None:
    """ty must be installed, run by a session, run by a hook and run by CI."""
    if pyproject is None:
        report.error("typecheck", "cannot check ty wiring without a parsed pyproject.toml")
        return
    problems = 0
    group = pyproject.get("dependency-groups", {}).get("dev", [])
    if not any(str(item).split(">")[0].strip() == "ty" for item in group):
        report.error("typecheck", "ty is not in [dependency-groups].dev")
        problems += 1

    noxfile = rendered.get("noxfile.py", "")
    if not re.search(r"def typecheck\(", noxfile) or '"ty"' not in noxfile:
        report.error("typecheck", "no nox `typecheck` session invoking ty")
        problems += 1

    hooks = rendered.get(".pre-commit-config.yaml", "")
    if "uv run ty check" not in hooks:
        report.error("typecheck", "no pre-push hook runs `uv run ty check`")
        problems += 1

    workflows = "\n".join(
        text for name, text in rendered.items() if name.startswith(".github/workflows/")
    )
    if "nox -s typecheck" not in workflows:
        report.error("typecheck", "no workflow runs the typecheck session")
        problems += 1

    tools = pyproject.get("tool", {}).get("ty", {}).get("src", {})
    include = tools.get("include", [])
    missing = sorted({"src", "tests"} - set(include))
    if missing:
        report.error("typecheck", f"ty does not check {missing}")
        problems += 1
    if ".cache" not in str(tools.get("exclude", [])):
        report.error("typecheck", "ty does not exclude the workspace-local uv cache")
        problems += 1
    if not problems:
        report.ok("typecheck", "ty wired into the dev group, session, hook, CI and config")


def check_workflow_safety(rendered: dict[str, str], report: Report) -> None:
    """Pins, permissions, concurrency, timeouts and --frozen."""
    workflows = {
        name: text for name, text in rendered.items() if name.startswith(".github/workflows/")
    }
    if not workflows:
        report.error("workflows", "no workflows rendered")
        return
    for name, text in sorted(workflows.items()):
        if not re.search(r"^\s*-?\s*uses:\s+\S+@[0-9a-f]{40}\s*(#.*)?$", text, re.MULTILINE):
            report.error("workflows", f"{name}: no full-SHA action pin found")
        mutable = re.findall(r"uses:\s+([\w.-]+/[\w.-]+)@(v[\d.]+)", text)
        if mutable:
            report.error("workflows", f"{name}: actions pinned to mutable tags: {mutable}")
        if "permissions:" not in text:
            report.error("workflows", f"{name}: no permissions block")
        if re.search(r"permissions:\s*write-all", text):
            report.error("workflows", f"{name}: permissions: write-all")
        if "concurrency:" not in text:
            report.error("workflows", f"{name}: no concurrency group")
        if "timeout-minutes:" not in text:
            report.error("workflows", f"{name}: no job timeout")
        for command in re.findall(r"run:\s*(uv run[^\n]*)", text):
            if "nox" in command and "--frozen" not in command:
                report.error("workflows", f"{name}: `{command.strip()}` is not --frozen")
    if not any("--frozen" in text for text in workflows.values()):
        report.error("workflows", "no workflow installs from the lockfile with --frozen")
    report.ok(
        "workflows",
        f"{len(workflows)} workflows: SHA pins, permissions, concurrency, timeouts, --frozen",
    )


def check_manifests(rendered: dict[str, str], report: Report) -> None:
    """Small, load-bearing details of the individual manifests."""
    pyproject = rendered.get("pyproject.toml", "")
    if "hatchling" not in pyproject or "src/" not in pyproject:
        report.error("manifests", "build backend is not Hatchling with an src/ layout")
    if 'version = "0.1.0"' not in pyproject:
        report.error(
            "manifests", "project.version is not static; the release tag check needs a literal"
        )
    if "target-version" in pyproject:
        report.error("manifests", "ruff target-version is set; it must derive from requires-python")

    manifest = rendered.get("MANIFEST.in", "")
    if "setuptools" not in manifest:
        report.error("manifests", "MANIFEST.in does not declare itself setuptools-only")

    python_version = rendered.get(".python-version", "").strip()
    if not re.fullmatch(r"3\.\d+", python_version):
        report.error("manifests", f".python-version is {python_version!r}, expected one version")

    ignore = rendered.get(".gitignore", "")
    if ".cache/" not in ignore:
        report.error("manifests", ".gitignore does not ignore the workspace-local cache")
    if ".env.example" in ignore and "!.env.example" not in ignore:
        report.error("manifests", ".env.example is ignored but not re-included")

    pytest_section = rendered.get("pyproject.toml", "")
    for key in ("--strict-markers", "--strict-config", 'filterwarnings = ["error"]'):
        if key not in pytest_section:
            report.error("manifests", f"pytest is missing {key}")
    if "readme = " in pyproject and "README.md" not in pyproject:
        report.error("manifests", "[project].readme does not point at README.md")
    report.ok("manifests", "manifests agree with the standard")


def check_skill_frontmatter(skill_root: pathlib.Path, report: Report) -> None:
    """Agent Skills frontmatter: name matches the directory, description fits."""
    text = read_text(skill_root / "SKILL.md")
    if not text.startswith("---\n"):
        report.error("frontmatter", "SKILL.md does not start with a frontmatter block")
        return
    block = text.split("---", 2)[1]
    if yaml is None:
        report.warn("frontmatter", "PyYAML absent; frontmatter checked structurally only")
        data = parse_frontmatter_block(block)
    else:
        try:
            data = yaml.safe_load(block) or {}
        except yaml.YAMLError as exc:
            report.error("frontmatter", f"frontmatter does not parse: {exc}")
            return

    name = str(data.get("name", ""))
    if name != skill_root.name:
        report.error("frontmatter", f"name {name!r} does not match directory {skill_root.name!r}")
    if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name):
        report.error("frontmatter", f"name {name!r} is not lowercase-hyphenated")
    description = str(data.get("description", ""))
    if not description:
        report.error("frontmatter", "description is missing")
    elif len(description) > 1024:
        report.error("frontmatter", f"description is {len(description)} characters, limit is 1024")
    elif "Use when" not in description:
        report.warn("frontmatter", "description does not state when to use the skill")
    if "license" not in data:
        report.warn("frontmatter", "no license field")
    if not report.failed:
        report.ok("frontmatter", f"name and {len(description)}-character description are valid")


def check_discovery(root: pathlib.Path, report: Report, *, project: bool) -> None:
    """The artefacts that let an agent find the rules without being told where they are.

    Every one of these files is read *before* the code is: a model that lands in a project
    with an `AGENTS.md` knows the invariants, and one that lands in a project without one
    re-derives them — usually wrongly. Their presence is therefore part of the standard,
    not a nicety, and a missing file is reported as a failure rather than a suggestion.

    ``project`` selects the eighth item: a rendered project owns a skill of its own under
    ``skills/<project-name>/SKILL.md``, and that skill's frontmatter is where the project's
    domain rules are supposed to live. The skill package has no such directory, because its
    own ``SKILL.md`` sits at the root.
    """
    missing = [name for name in DISCOVERY_FILES if not (root / name).is_file()]
    empty = [
        name
        for name in DISCOVERY_FILES
        if (root / name).is_file() and not read_text(root / name).strip()
    ]
    for name in missing:
        report.error("discovery", f"{name} is missing")
    for name in empty:
        report.error("discovery", f"{name} is empty; an empty file is not an artefact")
    if missing or empty:
        return

    changelog = read_text(root / "CHANGELOG.md")
    if "## [Unreleased]" not in changelog:
        report.error("discovery", "CHANGELOG.md has no '## [Unreleased]' section")
    if "Keep a Changelog" not in changelog:
        report.warn("discovery", "CHANGELOG.md does not name the format it follows")

    claude = read_text(root / "CLAUDE.md")
    if "AGENTS.md" not in claude:
        report.error("discovery", "CLAUDE.md does not point at AGENTS.md as the authority")

    agents = read_text(root / "AGENTS.md")
    if "uv run nox" not in agents:
        report.error("discovery", "AGENTS.md does not name `uv run nox` as the gate")

    short = read_text(root / "llms.txt")
    full = read_text(root / "llms-full.txt")
    if not short.startswith("# "):
        report.error("discovery", "llms.txt does not open with an H1 project name")
    if "\n> " not in short:
        report.error("discovery", "llms.txt has no '> ' summary line")
    if len(full) <= len(short):
        report.error("discovery", "llms-full.txt is not longer than llms.txt")
    if "[[" in full:
        report.error("discovery", "llms-full.txt contains a template-instruction placeholder")

    contract = read_text(root / "skills/README.md")
    for needed in ("SKILL.md", "1024", "description"):
        if needed not in contract:
            report.error("discovery", f"skills/README.md does not state the {needed} rule")

    if project:
        skill_files = sorted((root / "skills").glob("*/SKILL.md"))
        if not skill_files:
            report.error("discovery", "skills/<project-name>/SKILL.md is missing")
            return
        if len(skill_files) > 1:
            report.error(
                "discovery",
                "several skills found: " + ", ".join(path.parent.name for path in skill_files),
            )
        skill = skill_files[0]
        text = read_text(skill)
        if not text.startswith("---\n"):
            report.error("discovery", f"{skill.name} has no frontmatter block")
            return
        front = parse_frontmatter_block(text.split("---", 2)[1])
        name = front.get("name", "")
        if name != skill.parent.name:
            report.error(
                "discovery",
                f"skill name {name!r} does not match directory {skill.parent.name!r}",
            )
        description = front.get("description", "")
        if not description:
            report.error("discovery", f"{skill.parent.name}/SKILL.md has no description")
        elif len(description) > 1024:
            report.error("discovery", f"skill description is {len(description)} characters")
        elif "Use when" not in description:
            report.error("discovery", "skill description does not say when to use the skill")

    label = "eight" if project else "seven"
    report.ok("discovery", f"{label} discovery artefacts present and coherent")


def check_leakage(root: pathlib.Path, report: Report) -> None:
    """No reference-project name, author or absolute path in a shipped file."""
    blocked = ["".join(parts) for parts in BLOCKED_FRAGMENTS]
    hits: list[str] = []
    scanned = 0
    for path in walk_files(root):
        if path.suffix in {".pyc", ".png", ".jpg", ".pdf"}:
            continue
        text = read_text(path)
        if not text:
            continue
        scanned += 1
        lowered = text.lower()
        for name in blocked:
            if name.lower() in lowered:
                hits.append(f"{path.relative_to(root)}: {name}")
    if hits:
        report.error("leakage", "blocked strings found: " + "; ".join(hits))
    else:
        report.ok(
            "leakage", f"{scanned} shipped files contain none of {len(blocked)} blocked strings"
        )


def check_scripts(template: pathlib.Path, report: Report) -> None:
    """The template ships the archive checker that build_check relies on."""
    checker = template / "scripts/check_dist.py"
    if not checker.is_file():
        report.error("scripts", "template/scripts/check_dist.py is missing")
        return
    source = read_text(checker)
    for needed in ("ALLOWED_SDIST_ENTRIES", "FORBIDDEN_SDIST_DIRS", "def check("):
        if needed not in source:
            report.error("scripts", f"check_dist.py does not define {needed}")
    report.ok("scripts", "check_dist.py asserts sdist contents and stray wheel entries")


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #


def validate_skill(skill_root: pathlib.Path, report: Report) -> pathlib.Path:
    """Validate the skill at ``skill_root``; return the template directory."""
    template = skill_root / "template"
    if not template.is_dir():
        report.error("files", f"{template} does not exist")
        return template

    check_files_exist(skill_root, template, report)
    raw = {
        str(path.relative_to(template)): read_text(path)
        for path in walk_files(template)
        if path.suffix in {".toml", ".py", ".yml", ".yaml", ".md", ".in"}
        or path.name in {".python-version", ".gitignore"}
    }
    rendered = check_tokens(raw, report)
    pyproject = check_syntax(rendered, report)
    check_sessions(rendered, template, skill_root, report)
    check_coverage(pyproject, rendered, report)
    check_typecheck(pyproject, rendered, report)
    check_workflow_safety(rendered, report)
    check_manifests(rendered, report)
    check_skill_frontmatter(skill_root, report)
    check_discovery(skill_root, report, project=False)
    check_leakage(skill_root, report)
    check_scripts(template, report)
    return template


def validate_project(
    project: pathlib.Path, report: Report, skill_root: pathlib.Path | None = None
) -> None:
    """Validate an already-rendered project, with the token checks skipped.

    ``skill_root`` is only used for the parts of the standard that live in the skill
    itself (the `SKILL.md` vocabulary table); it defaults to this script's parent.
    """
    if not (project / "pyproject.toml").is_file():
        report.error("files", f"{project} has no pyproject.toml")
        return
    rendered = {
        str(path.relative_to(project)): read_text(path)
        for path in walk_files(project)
        if path.suffix in {".toml", ".py", ".yml", ".yaml", ".md", ".in"}
        or path.name in {".python-version", ".gitignore"}
    }
    leftovers = sorted(name for name, text in rendered.items() if re.search(r"(?<!\$)\{\{", text))
    if leftovers:
        report.error("tokens", f"unrendered tokens remain in: {leftovers}")
    else:
        report.ok("tokens", "no unrendered tokens")
    pyproject = check_syntax(rendered, report)
    check_sessions(rendered, project, skill_root or _SKILL_ROOT, report)
    check_coverage(pyproject, rendered, report)
    check_typecheck(pyproject, rendered, report)
    check_workflow_safety(rendered, report)
    check_manifests(rendered, report)
    check_discovery(project, report, project=True)
    check_leakage(project, report)


def main(argv: Sequence[str] | None = None) -> int:
    """Run the checks and return a process exit status."""
    parser = argparse.ArgumentParser(
        description="Validate the python-project template or a rendered project."
    )
    parser.add_argument(
        "--skill-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parent.parent,
        help="skill directory containing SKILL.md and template/ (default: parent of scripts/)",
    )
    parser.add_argument(
        "--project",
        type=pathlib.Path,
        default=None,
        help="validate this already-rendered project instead of the template",
    )
    parser.add_argument("--json", type=pathlib.Path, default=None, help="write the report as JSON")
    parser.add_argument(
        "--verbose", action="store_true", help="print passes as well as warnings and failures"
    )
    args = parser.parse_args(argv)

    report = Report()
    if args.project is not None:
        validate_project(args.project.resolve(), report)
    else:
        validate_skill(args.skill_root.resolve(), report)

    for entry in report.entries:
        if entry["level"] == "PASS" and not args.verbose:
            continue
        marker = {"PASS": "pass", "WARN": "warn", "FAIL": "FAIL"}[entry["level"]]
        suffix = f": {entry['message']}" if entry["message"] else ""
        print(f"{marker} [{entry['check']}]{suffix}")

    counts = report.summary()
    print(
        f"\n{counts['PASS']} passed, {counts['WARN']} warned, {counts['FAIL']} failed"
        f" ({len(report.entries)} checks)"
    )
    if args.json is not None:
        args.json.write_text(
            json.dumps({"summary": counts, "entries": report.entries}, indent=2) + "\n",
            encoding="utf-8",
        )
    return 1 if report.failed else 0


if __name__ == "__main__":
    sys.exit(main())
