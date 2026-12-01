"""Tests that the package root exposes exactly the documented public interface."""

from __future__ import annotations

import re

import pytest

import {{package_name}} as package
from {{package_name}} import core

pytestmark = pytest.mark.unit

EXPECTED_EXPORTS = ["Bucket", "EmptyInputError", "group_balanced", "normalise"]


def test_all_matches_documented_exports() -> None:
    assert sorted(package.__all__) == sorted(EXPECTED_EXPORTS)


def test_all_has_no_duplicates() -> None:
    assert len(set(package.__all__)) == len(package.__all__)


def test_version_looks_like_a_release() -> None:
    assert re.fullmatch(r"\d+\.\d+\.\d+", package.__version__)


@pytest.mark.parametrize("name", EXPECTED_EXPORTS)
def test_every_export_is_importable_from_package_root(name: str) -> None:
    assert getattr(package, name) is getattr(core, name)
