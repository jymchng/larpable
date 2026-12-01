"""Unit tests for the pure helpers in the ``{{package_name}}.core`` module."""

from __future__ import annotations

import dataclasses

import pytest

from {{package_name}}.core import Bucket, EmptyInputError, group_balanced, normalise

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        pytest.param(["  alpha  ", "beta"], ["alpha", "beta"], id="trims-surrounding-space"),
        pytest.param(["\tgamma\n"], ["gamma"], id="trims-tabs-and-newlines"),
        pytest.param(["  two  words  "], ["two  words"], id="keeps-inner-whitespace"),
        pytest.param(["alpha", ""], ["alpha", ""], id="keeps-blanks-by-default"),
        pytest.param(["", "  "], [""], id="blanks-collapse-to-one"),
        pytest.param([], [], id="empty-input"),
    ],
)
def test_normalise_trims_each_value(values: list[str], expected: list[str]) -> None:
    assert normalise(values) == expected


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        pytest.param([" alpha ", "   ", ""], ["alpha"], id="drops-values-trimming-to-blank"),
        pytest.param(["alpha", "beta"], ["alpha", "beta"], id="keeps-non-blank-values"),
        pytest.param(["   ", "\t"], [], id="all-blank-yields-nothing"),
        pytest.param([], [], id="empty-input"),
    ],
)
def test_normalise_drop_empty_removes_blank_values(values: list[str], expected: list[str]) -> None:
    assert normalise(values, drop_empty=True) == expected


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        pytest.param(["Alpha", "alpha", "ALPHA"], ["Alpha"], id="case-insensitive-duplicates"),
        pytest.param(["b", "a", "B", "c", "A"], ["b", "a", "c"], id="first-seen-order"),
        pytest.param([" beta ", "BETA"], ["beta"], id="dedupe-runs-after-trimming"),
        pytest.param(["STRASSE", "straße"], ["STRASSE"], id="casefold-not-plain-lower"),
    ],
)
def test_normalise_deduplicates_case_insensitively(values: list[str], expected: list[str]) -> None:
    assert normalise(values) == expected


@pytest.mark.parametrize(
    ("values", "size", "expected_names", "expected_sizes"),
    [
        pytest.param(["a", "b", "c", "d"], 2, ["batch-1", "batch-2"], [2, 2], id="exact-split"),
        pytest.param(["a", "b", "c"], 2, ["batch-1", "batch-2"], [2, 1], id="short-remainder"),
        pytest.param(
            ["a", "b", "c"], 1, ["batch-1", "batch-2", "batch-3"], [1, 1, 1], id="nested-size-one"
        ),
        pytest.param(["a", "b", "c"], 4, ["batch-1"], [3], id="size-above-input-length"),
        pytest.param(["a", "b", "c", "d"], 4, ["batch-1"], [4], id="one-full-bucket"),
        pytest.param([], 3, [], [], id="empty-input"),
    ],
)
def test_group_balanced_splits_consecutively(
    values: list[str], size: int, expected_names: list[str], expected_sizes: list[int]
) -> None:
    buckets = group_balanced(values, size)

    assert [bucket.name for bucket in buckets] == expected_names
    assert [bucket.size for bucket in buckets] == expected_sizes


@pytest.mark.parametrize("size", [1, 2, 3, 7])
def test_group_balanced_keeps_every_item_in_order(size: int) -> None:
    values = ["a", "b", "c", "d", "e"]

    buckets = group_balanced(values, size)

    assert [item for bucket in buckets for item in bucket.items] == values
    assert all(bucket.size <= size for bucket in buckets)


@pytest.mark.parametrize("size", [0, -1, -9])
def test_group_balanced_rejects_non_positive_size(size: int) -> None:
    with pytest.raises(ValueError, match="size must be at least 1"):
        group_balanced(["a", "b"], size)


@pytest.mark.parametrize(
    ("items", "expected"),
    [
        pytest.param(["a"], 1, id="single-item"),
        pytest.param([], 0, id="empty-bucket"),
        pytest.param(["a", "b", "c"], 3, id="several-items"),
    ],
)
def test_bucket_size_counts_items(items: list[str], expected: int) -> None:
    assert Bucket(name="group", items=items).size == expected


@pytest.mark.parametrize("name", ["", "   ", "\t\n"])
def test_bucket_rejects_blank_name(name: str) -> None:
    with pytest.raises(EmptyInputError, match="bucket name must not be blank"):
        Bucket(name=name, items=[])


def test_bucket_keeps_name_verbatim() -> None:
    assert Bucket(name="  padded  ", items=[]).name == "  padded  "


def test_empty_input_error_is_a_value_error() -> None:
    assert issubclass(EmptyInputError, ValueError)


@pytest.mark.parametrize(
    ("attribute", "replacement"),
    [
        pytest.param("name", "replaced", id="name-field"),
        pytest.param("items", ["replaced"], id="items-field"),
    ],
)
def test_bucket_fields_cannot_be_reassigned(attribute: str, replacement: object) -> None:
    bucket = Bucket(name="kept", items=["a"])

    with pytest.raises(dataclasses.FrozenInstanceError):
        setattr(bucket, attribute, replacement)

    assert (bucket.name, bucket.items) == ("kept", ["a"])
