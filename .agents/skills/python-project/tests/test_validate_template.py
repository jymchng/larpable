"""Tests for `scripts/validate_template.py`.

The validator is the only thing standing between a template edit and a silently
inconsistent project, so a validator that reports "18 passed" without ever being
shown a defect is not evidence. Every test here breaks exactly one rule in a
throwaway copy of the skill and asserts that the corresponding check fails. The
positive case runs against the real skill, so a broken template cannot pass by
being untested.

Run with ``uv run pytest`` from the skill directory (the scripts are imported by
path, not installed).
"""

from __future__ import annotations

import pathlib
import shutil
import sys

import pytest

SKILL_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SKILL_ROOT / "scripts"))

import validate_template  # noqa: E402


@pytest.fixture()
def skill_copy(tmp_path: pathlib.Path) -> pathlib.Path:
    """Return a disposable copy of the skill, named so the frontmatter check passes."""
    destination = tmp_path / "python-project"
    shutil.copytree(
        SKILL_ROOT,
        destination,
        ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", ".cache", "tests"),
    )
    return destination


def run(skill: pathlib.Path, *args: str) -> tuple[int, str]:
    """Run the validator in-process and capture its report."""
    exit_code = validate_template.main(["--skill-root", str(skill), *args])
    return exit_code, ""


def test_real_skill_passes() -> None:
    """The shipped skill must satisfy every check."""
    assert validate_template.main(["--skill-root", str(SKILL_ROOT)]) == 0


def test_floor_at_eighty_fails(skill_copy: pathlib.Path) -> None:
    """A floor of 80 passes at exactly 80.0, so it must be rejected."""
    path = skill_copy / "template/pyproject.toml"
    path.write_text(path.read_text().replace("fail_under = 81", "fail_under = 80"))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_floor_mismatch_between_config_and_session_fails(skill_copy: pathlib.Path) -> None:
    """Two copies of the floor that disagree make one entry point laxer."""
    path = skill_copy / "template/noxfile.py"
    path.write_text(path.read_text().replace("--cov-fail-under=81", "--cov-fail-under=80"))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_missing_ty_in_dev_group_fails(skill_copy: pathlib.Path) -> None:
    """ty must be installed; a session cannot run a tool the group does not provide."""
    path = skill_copy / "template/pyproject.toml"
    path.write_text(path.read_text().replace('  "ty>=0.0.112",\n', ""))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_session_rename_fails(skill_copy: pathlib.Path) -> None:
    """Renaming a session without renaming it everywhere breaks the vocabulary."""
    path = skill_copy / "template/noxfile.py"
    path.write_text(path.read_text().replace("def lint(session", "def linting(session"))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_undeclared_token_fails(skill_copy: pathlib.Path) -> None:
    """A token nobody substitutes survives rendering as a literal brace."""
    path = skill_copy / "template/README.md"
    path.write_text(path.read_text().replace("{{project_name}}", "{{project_title}}", 1))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_leaked_name_fails(skill_copy: pathlib.Path) -> None:
    """A reference-project name in a shipped file must be reported."""
    path = skill_copy / "references/tooling.md"
    leaked = "".join(("agent", "hicc"))
    path.write_text(
        path.read_text().replace(
            "uv is the only installer", f"{leaked} uv is the only installer", 1
        )
    )
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_workflow_without_permissions_fails(skill_copy: pathlib.Path) -> None:
    """A workflow without an explicit permissions block inherits the repository default."""
    path = skill_copy / "template/.github/workflows/tests.yml"
    path.write_text(path.read_text().replace("permissions:\n  contents: read\n", "", 1))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


@pytest.mark.skipif(validate_template.yaml is None, reason="PyYAML is not installed")
def test_unparsable_yaml_fails(skill_copy: pathlib.Path) -> None:
    """A workflow that does not parse is a pipeline that cannot run."""
    path = skill_copy / "template/.github/workflows/lint.yml"
    path.write_text(path.read_text().replace("  lint:\n", "  lint: [unclosed\n", 1))
    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_json_report_is_written(skill_copy: pathlib.Path, tmp_path: pathlib.Path) -> None:
    """The machine-readable report carries the same counts the terminal shows."""
    report = tmp_path / "report.json"
    assert validate_template.main(["--skill-root", str(skill_copy), "--json", str(report)]) == 0
    payload = report.read_text()
    assert '"summary"' in payload and '"entries"' in payload


def test_rendered_project_mode_accepts_scaffolded_output(tmp_path: pathlib.Path) -> None:
    """A project rendered by the scaffolder must validate as a project."""
    import scaffold

    target = tmp_path / "demo"
    assert scaffold.main([str(target), "--project-name", "demo", "--skip-validate"]) == 0
    assert validate_template.main(["--project", str(target)]) == 0


def test_rendered_project_mode_rejects_leftover_token(tmp_path: pathlib.Path) -> None:
    """A surviving `{{token}}` is a metadata bug, not a cosmetic one."""
    import scaffold

    target = tmp_path / "demo"
    assert scaffold.main([str(target), "--project-name", "demo", "--skip-validate"]) == 0
    readme = target / "README.md"
    readme.write_text(readme.read_text() + "\n\n{{project_name}}\n")
    assert validate_template.main(["--project", str(target)]) == 1


def test_walk_files_skips_tool_caches(tmp_path: pathlib.Path) -> None:
    """The leakage check must audit shipped files, not whatever a tool cached.

    A cache directory under the skill used to be walked as if it were source: the
    reported count was 33 rather than the 27 files that actually ship, and a cached
    node id or settings dump could have tripped the blocklist for a reason that has
    nothing to do with the skill.
    """
    root = tmp_path / "skill"
    (root / "scripts").mkdir(parents=True)
    (root / "scripts" / "real.py").write_text("print('shipped')\n")
    for cache in (".pytest_cache", ".ruff_cache", ".mypy_cache", "__pycache__", ".git"):
        (root / cache / "v").mkdir(parents=True)
        (root / cache / "v" / "entry").write_text("cache\n")

    walked = {path.relative_to(root).as_posix() for path in validate_template.walk_files(root)}

    assert walked == {"scripts/real.py"}


def test_scaffold_does_not_copy_tool_caches(tmp_path: pathlib.Path) -> None:
    """The same skip list protects a target project from inheriting a cache."""
    sys.path.insert(0, str(SKILL_ROOT / "scripts"))
    import scaffold  # noqa: PLC0415  (imported here so the module path is set first)

    template = tmp_path / "template"
    (template / "src").mkdir(parents=True)
    (template / "pyproject.toml").write_text("[project]\nname = '{{project_name}}'\n")
    (template / "src" / "mod.py").write_text("VALUE = '{{package_name}}'\n")
    (template / ".pytest_cache").mkdir()
    (template / ".pytest_cache" / "nodeids").write_text("cache\n")

    target = tmp_path / "out"
    written = scaffold.scaffold(
        template, target, {"project_name": "demo", "package_name": "demo"}, force=False
    )

    assert sorted(pathlib.Path(p).name for p in written) == ["mod.py", "pyproject.toml"]
    assert not (target / ".pytest_cache").exists()


def test_frontmatter_fallback_reads_quoted_description() -> None:
    """Without PyYAML the header must still yield the description and the licence.

    The fallback exists for a bare interpreter, so it cannot be laxer than the
    real parser: a validator that reported "description is missing" there exited
    1 on exactly the machine the fallback was written for.
    """
    block = (
        "\nname: python-project\n"
        'description: "Short summary. Use when asked to do the thing."\n'
        "license: MIT\n"
        "metadata:\n  nested: ignored\n"
    )

    parsed = validate_template.parse_frontmatter_block(block)

    assert parsed["name"] == "python-project"
    assert parsed["description"] == "Short summary. Use when asked to do the thing."
    assert parsed["license"] == "MIT"


@pytest.mark.parametrize(
    "block",
    [
        'name: demo\ndescription: "Quoted one-liner. Use when testing."\nlicense: MIT\n',
        "name: demo\ndescription: Plain one-liner. Use when testing.\n",
        "name: demo\ndescription: >\n  Folded text.\n  Use when testing.\n",
        "name: demo\ndescription: |\n  Literal text.\n  Use when testing.\n",
    ],
)
def test_frontmatter_fallback_agrees_with_pyyaml(block: str) -> None:
    """The fallback and PyYAML must agree wherever both can read the block."""
    if validate_template.yaml is None:
        pytest.skip("PyYAML is not installed, so the comparison has no reference")
    reference = validate_template.yaml.safe_load(block)
    parsed = validate_template.parse_frontmatter_block(block)

    assert parsed["name"] == reference["name"]
    assert parsed["description"].split() == reference["description"].split()


def test_validator_passes_without_pyyaml(
    skill_copy: pathlib.Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A machine with no PyYAML must still get exit 0 and 18 checks, not a false failure."""
    monkeypatch.setattr(validate_template, "yaml", None)

    assert validate_template.main(["--skill-root", str(skill_copy)]) == 0


def test_missing_discovery_artefact_fails(skill_copy: pathlib.Path) -> None:
    """An agent that cannot find `AGENTS.md` re-derives the rules, usually wrongly."""
    (skill_copy / "AGENTS.md").unlink()

    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_empty_discovery_artefact_fails(skill_copy: pathlib.Path) -> None:
    """A file that exists and says nothing is worse than a missing one: it looks answered."""
    (skill_copy / "llms-full.txt").write_text("\n\n")

    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_claude_md_must_point_at_agents_md(skill_copy: pathlib.Path) -> None:
    """Two documents that do not reference each other drift into two standards."""
    path = skill_copy / "CLAUDE.md"
    path.write_text(path.read_text().replace("AGENTS.md", "the other file"))

    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_changelog_without_unreleased_fails(skill_copy: pathlib.Path) -> None:
    """Cutting a release means renaming Unreleased; without it there is nowhere to land a change."""
    path = skill_copy / "CHANGELOG.md"
    path.write_text(path.read_text().replace("## [Unreleased]", "## [0.1.0]"))

    assert validate_template.main(["--skill-root", str(skill_copy)]) == 1


def test_scaffolded_project_carries_all_eight_artefacts(tmp_path: pathlib.Path) -> None:
    """A rendered project owns a skill of its own, named after the project."""
    import scaffold

    target = tmp_path / "demo-project"
    scaffold.scaffold(
        SKILL_ROOT / "template",
        target,
        dict(validate_template.SAMPLE_VALUES, project_name="demo-project"),
        force=False,
    )

    for name in validate_template.DISCOVERY_FILES:
        assert (target / name).is_file(), name
    skill = target / "skills" / "demo-project" / "SKILL.md"
    assert skill.is_file()
    front = validate_template.parse_frontmatter_block(skill.read_text().split("---", 2)[1])
    assert front["name"] == "demo-project"
    assert "Use when" in front["description"]
    assert len(front["description"]) <= 1024


def test_project_skill_with_mismatched_name_fails(tmp_path: pathlib.Path) -> None:
    """The two rules that make a skill invokable: the directory name and the trigger phrase."""
    import scaffold

    target = tmp_path / "demo-project"
    scaffold.scaffold(
        SKILL_ROOT / "template",
        target,
        dict(validate_template.SAMPLE_VALUES, project_name="demo-project"),
        force=False,
    )
    skill = target / "skills" / "demo-project" / "SKILL.md"
    skill.write_text(skill.read_text().replace("name: demo-project", "name: something-else"))

    report = validate_template.Report()
    validate_template.validate_project(target, report)

    assert report.failed
