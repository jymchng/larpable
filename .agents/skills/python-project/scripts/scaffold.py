#!/usr/bin/env python3
"""Copy the template into a target directory and resolve its tokens.

Hand-copying the template is how a project ends up with a README session table that
no longer matches its `noxfile.py`: the copy keeps the file that was edited and
loses the one that was not. This script renders every file from the same source in
one pass, so the nine tokens are resolved exactly once and nothing is transcribed.

It also refuses the two failure modes a scaffolder can introduce: writing into a
non-empty directory (which would mix the template with someone else's files), and
writing into the skill itself (which would create a project the validator then
reports as a template defect).

Usage
-----
    python3 scripts/scaffold.py ../my-project --project-name my-project
    python3 scripts/scaffold.py ../my-lib --project-name my-lib \\
        --description "Typed helpers for X" --author-name "A. Person" \\
        --author-email "a@example.com" --python-floor 3.11 \\
        --primary-python 3.12 --python-matrix 3.11,3.12,3.13

    python3 scripts/scaffold.py ../my-project --project-name my-project --dry-run

After a successful run the project has no lockfile yet: `uv lock` is the first
command to run, because the lockfile is generated from `pyproject.toml` and must be
reviewed rather than inherited.

Unless the target is already inside a Git repository, the run also initialises one:
the ``prek`` session runs every hook over the tree and refuses to run at all outside
a repository, so the default ``nox`` run a user is told to type would otherwise fail
on a brand-new project. Pass ``--no-git`` to skip it.
"""

from __future__ import annotations

import argparse
import pathlib
import re
import shutil
import subprocess
import sys

_HERE = pathlib.Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from validate_template import (  # noqa: E402  (path set above, by design)
    SKIP_DIRS,
    SAMPLE_VALUES,
    render,
    validate_project,
)
from validate_template import Report  # noqa: E402

TEXT_SUFFIXES = frozenset(
    {".toml", ".py", ".yml", ".yaml", ".md", ".in", ".txt", ".cfg", ".rst", ".json"}
)
TEXT_NAMES = frozenset({".python-version", ".gitignore", ".gitattributes", "LICENSE", "Makefile"})


def package_name_for(project_name: str) -> str:
    """Return the import name derived from a distribution name.

    Distributions use hyphens, modules cannot, so `.`/`-`/`_` runs collapse to one
    underscore. A name that still is not a valid identifier is a user error worth
    reporting rather than silently mangling.
    """
    candidate = re.sub(r"[-_.]+", "_", project_name.strip()).lower()
    if not candidate.isidentifier() or candidate.startswith("_"):
        raise SystemExit(
            f"cannot derive a Python package name from {project_name!r}; "
            "pass --package-name explicitly"
        )
    return candidate


def matrix_literal(raw: str) -> str:
    """Turn ``3.11,3.12,3.13`` into the list literal the noxfile expects."""
    versions = [version.strip() for version in raw.split(",") if version.strip()]
    for version in versions:
        if not re.fullmatch(r"3\.\d+", version):
            raise SystemExit(f"--python-matrix entries must look like 3.11, got {version!r}")
    return "[" + ", ".join(f'"{version}"' for version in versions) + "]"


def build_values(args: argparse.Namespace) -> dict[str, str]:
    """Return the substitution values for this run, with the sample table as default."""
    values = dict(SAMPLE_VALUES)
    values["project_name"] = args.project_name
    values["package_name"] = args.package_name or package_name_for(args.project_name)
    if args.description:
        values["description"] = args.description
    if args.author_name:
        values["author_name"] = args.author_name
    if args.author_email:
        values["author_email"] = args.author_email
    if args.license:
        values["license_id"] = args.license
    values["python_floor"] = args.python_floor
    values["primary_python"] = args.primary_python
    values["python_matrix"] = matrix_literal(args.python_matrix)
    return values


def is_text(path: pathlib.Path) -> bool:
    """Decide whether a template file is substituted as text or copied verbatim."""
    return path.suffix in TEXT_SUFFIXES or path.name in TEXT_NAMES


def collect(target: pathlib.Path, force: bool) -> None:
    """Refuse a target that would mix the template with unrelated files."""
    if target.exists():
        if not target.is_dir():
            raise SystemExit(f"{target} exists and is not a directory")
        if any(target.iterdir()) and not force:
            raise SystemExit(f"{target} is not empty; pass --force to write into it anyway")


def scaffold(
    template: pathlib.Path, target: pathlib.Path, values: dict[str, str], force: bool
) -> list[str]:
    """Render every template file into ``target``; return the paths written."""
    written: list[str] = []
    for source in sorted(template.rglob("*")):
        if any(part in SKIP_DIRS for part in source.relative_to(template).parts):
            continue
        if not source.is_file():
            continue
        relative = source.relative_to(template)
        destination = target / render(str(relative), values)
        destination.parent.mkdir(parents=True, exist_ok=True)
        if is_text(source):
            text = source.read_text(encoding="utf-8")
            destination.write_text(render(text, values), encoding="utf-8")
            shutil.copymode(source, destination)
        else:
            shutil.copy2(source, destination)
        written.append(str(destination))
    return written


def git_available() -> bool:
    """Report whether a usable ``git`` executable is on PATH."""
    return shutil.which("git") is not None


def in_git_repository(target: pathlib.Path) -> bool:
    """Report whether ``target`` is already inside a Git work tree."""
    if not git_available():
        return False
    result = subprocess.run(
        ["git", "-C", str(target), "rev-parse", "--is-inside-work-tree"],
        capture_output=True,
        text=True,
        check=False,
    )
    return result.returncode == 0 and result.stdout.strip() == "true"


def init_git(target: pathlib.Path) -> bool:
    """Create a repository in ``target`` and stage the rendered tree.

    The ``prek`` session runs ``prek run --all-files``, which exits 2 outside a Git
    repository. Initialising here means the default ``nox`` run the script tells the
    user to type succeeds on a brand-new project instead of failing on the last
    session after every check has already passed.

    Staging matters as much as initialising: ``--all-files`` reads the index, so in a
    repository with no tracked files every hook silently reports "no files to check"
    and the session passes without having looked at the project. The commit is left to
    the user — the first commit message is theirs to write.
    """
    if in_git_repository(target):
        return False
    if not git_available():
        return False
    for command in (["git", "init", "-b", "main"], ["git", "add", "-A"]):
        subprocess.run(
            command,
            cwd=target,
            capture_output=True,
            text=True,
            check=True,
        )
    return True


def main(argv: list[str] | None = None) -> int:
    """Render the template into a target directory and validate the result."""
    parser = argparse.ArgumentParser(
        description="Copy the python-project template into a target directory, substituting its tokens."
    )
    parser.add_argument("target", type=pathlib.Path, help="directory to create or write into")
    parser.add_argument("--project-name", required=True, help="distribution name, e.g. my-project")
    parser.add_argument(
        "--package-name",
        default=None,
        help="import name; defaults to a derivation of --project-name",
    )
    parser.add_argument("--description", default=None, help="one-line project description")
    parser.add_argument("--author-name", default=None, help="author name for the package metadata")
    parser.add_argument(
        "--author-email", default=None, help="author email for the package metadata"
    )
    parser.add_argument(
        "--license", dest="license", default=None, help="SPDX licence identifier, e.g. MIT"
    )
    parser.add_argument(
        "--python-floor", default="3.11", help="requires-python floor (default: 3.11)"
    )
    parser.add_argument(
        "--primary-python", default="3.12", help="interpreter for .python-version (default: 3.12)"
    )
    parser.add_argument(
        "--python-matrix",
        default="3.11,3.12,3.13",
        help="comma-separated interpreters for the tests session",
    )
    parser.add_argument(
        "--force", action="store_true", help="write into a non-empty target directory"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="list the files that would be written, write nothing"
    )
    parser.add_argument(
        "--skip-validate", action="store_true", help="do not run the validator on the result"
    )
    parser.add_argument(
        "--no-git",
        action="store_true",
        help="do not initialise a Git repository in the target",
    )
    args = parser.parse_args(argv)

    template = _HERE.parent / "template"
    if not template.is_dir():
        raise SystemExit(f"template directory not found at {template}")

    target = args.target.expanduser().resolve()
    if target == template or template in target.parents:
        raise SystemExit(
            f"refusing to scaffold inside the skill's own template directory ({target})"
        )

    values = build_values(args)
    collect(target, args.force)

    if args.dry_run:
        for source in sorted(template.rglob("*")):
            if source.is_file() and not any(
                part in SKIP_DIRS for part in source.relative_to(template).parts
            ):
                print(target / render(str(source.relative_to(template)), values))
        return 0

    written = scaffold(template, target, values, args.force)
    print(f"rendered {len(written)} files into {target}")
    for path in written:
        print(f"  {path}")

    initialised = False if args.no_git else init_git(target)
    if initialised:
        print("\ninitialised a Git repository on branch main and staged the rendered tree")
    elif not args.no_git and not git_available():
        print("\nwarning: git is not installed; the prek session needs a repository to run")

    print(
        "\nnext steps:\n"
        f"  cd {target}\n"
        + ("" if initialised or in_git_repository(target) else "  git init -b main\n")
        + "  uv lock                     # generate uv.lock; review and commit it\n"
        "  uv sync --frozen --group dev\n"
        "  uv run nox                  # lint, typecheck, tests, build_check, prek\n"
        "  uv run prek install         # wire the hooks into this clone\n"
        "\nBefore the first release: replace the OWNER placeholder in [project.urls],\n"
        "set project.version, and register the PyPI Trusted Publisher."
    )

    if not args.skip_validate:
        report = Report()
        validate_project(target, report)
        failures = [entry for entry in report.entries if entry["level"] == "FAIL"]
        for entry in failures:
            print(f"FAIL [{entry['check']}]: {entry['message']}", file=sys.stderr)
        if failures:
            print(
                f"\n{len(failures)} validation failure(s) in the rendered project", file=sys.stderr
            )
            return 1
        print(f"\nrendered project validated: {report.summary()['PASS']} checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
