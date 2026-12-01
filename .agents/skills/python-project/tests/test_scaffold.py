"""Tests for `scripts/scaffold.py`.

The scaffolder's contract is narrow: render all nine tokens once, derive a valid
import name, and refuse the two directories whose content would be corrupted by a
copy (a non-empty target and the skill's own template). Each of those is a test,
because each is a mistake that is cheap to make and expensive to notice.
"""

from __future__ import annotations

import pathlib
import sys

import pytest

SKILL_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_ROOT / "scripts"))

import scaffold  # noqa: E402


def test_renders_every_token(tmp_path: pathlib.Path) -> None:
    """No `{{` may survive outside GitHub Actions expressions."""
    target = tmp_path / "demo"
    assert (
        scaffold.main(
            [
                str(target),
                "--project-name",
                "demo-package",
                "--description",
                "A demo.",
                "--author-name",
                "A. Person",
                "--author-email",
                "a@example.com",
                "--license",
                "MIT",
            ]
        )
        == 0
    )
    for path in target.rglob("*"):
        if path.is_file() and path.suffix in {".toml", ".py", ".md", ".yml", ".in", ".yaml"}:
            text = path.read_text()
            assert "{{" not in text.replace("${{", ""), path


def test_derives_the_import_name(tmp_path: pathlib.Path) -> None:
    """Distribution names may contain hyphens; module names may not."""
    target = tmp_path / "demo"
    assert scaffold.main([str(target), "--project-name", "my-cool-lib", "--skip-validate"]) == 0
    pyproject = (target / "pyproject.toml").read_text()
    assert 'source = ["my_cool_lib"]' in pyproject
    assert 'packages = ["src/my_cool_lib"]' in pyproject
    assert (target / "src/my_cool_lib/__init__.py").is_file()


def test_python_versions_are_written_where_they_belong(tmp_path: pathlib.Path) -> None:
    """The floor, the primary interpreter and the matrix are three different facts."""
    target = tmp_path / "demo"
    assert (
        scaffold.main(
            [
                str(target),
                "--project-name",
                "demo",
                "--python-floor",
                "3.12",
                "--primary-python",
                "3.13",
                "--python-matrix",
                "3.12,3.13",
                "--skip-validate",
            ]
        )
        == 0
    )
    assert (target / ".python-version").read_text().strip() == "3.13"
    assert 'requires-python = ">=3.12"' in (target / "pyproject.toml").read_text()
    assert 'SUPPORTED_PYTHONS = ["3.12", "3.13"]' in (target / "noxfile.py").read_text()


def test_refuses_a_non_empty_directory(tmp_path: pathlib.Path) -> None:
    """Writing into a directory with content mixes the template with a project."""
    target = tmp_path / "occupied"
    target.mkdir()
    (target / "notes.txt").write_text("mine")
    with pytest.raises(SystemExit):
        scaffold.main([str(target), "--project-name", "demo", "--skip-validate"])


def test_force_writes_into_a_non_empty_directory(tmp_path: pathlib.Path) -> None:
    """--force is the explicit override, and it must not delete unrelated files."""
    target = tmp_path / "occupied"
    target.mkdir()
    (target / "notes.txt").write_text("mine")
    assert scaffold.main([str(target), "--project-name", "demo", "--skip-validate", "--force"]) == 0
    assert (target / "notes.txt").read_text() == "mine"
    assert (target / "pyproject.toml").is_file()


def test_refuses_to_write_inside_the_template(tmp_path: pathlib.Path) -> None:
    """A rendered project inside template/ would be validated as a template defect."""
    with pytest.raises(SystemExit):
        scaffold.main([str(SKILL_ROOT / "template"), "--project-name", "demo"])


def test_dry_run_writes_nothing(tmp_path: pathlib.Path) -> None:
    """A dry run lists the file map without creating the target."""
    target = tmp_path / "nothing-here"
    assert scaffold.main([str(target), "--project-name", "demo", "--dry-run"]) == 0
    assert not target.exists()


def test_rendered_project_passes_its_own_validator(tmp_path: pathlib.Path) -> None:
    """Scaffolding runs the project-mode validator by default, and it must pass."""
    target = tmp_path / "demo"
    assert scaffold.main([str(target), "--project-name", "demo"]) == 0


def test_invalid_package_name_is_reported(tmp_path: pathlib.Path) -> None:
    """A distribution name that cannot become an identifier is a user error."""
    with pytest.raises(SystemExit):
        scaffold.main([str(tmp_path / "demo"), "--project-name", "123-bad"])


def test_initialises_a_git_repository(tmp_path: pathlib.Path) -> None:
    """The prek session runs `prek run --all-files`, which needs a repository.

    Without this the default `nox` run fails on its last session after every other
    check has already passed — the failure mode this test exists to prevent.
    """
    target = tmp_path / "demo"
    assert scaffold.main([str(target), "--project-name", "demo", "--skip-validate"]) == 0
    assert (target / ".git").is_dir()


def test_no_git_leaves_the_target_without_a_repository(tmp_path: pathlib.Path) -> None:
    """--no-git is the explicit opt-out for callers that manage the repository themselves."""
    target = tmp_path / "demo"
    assert (
        scaffold.main([str(target), "--project-name", "demo", "--skip-validate", "--no-git"]) == 0
    )
    assert not (target / ".git").exists()
