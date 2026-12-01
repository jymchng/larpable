"""Integration test for the normalise -> group_balanced -> Bucket.size flow."""

from __future__ import annotations

import pytest

from {{package_name}} import Bucket, group_balanced, normalise

pytestmark = pytest.mark.integration


def test_clean_then_group_flow() -> None:
    raw = ["  alpha  ", "BETA", "alpha", "", " gamma "]

    cleaned = normalise(raw, drop_empty=True)
    buckets = group_balanced(cleaned, 2)

    assert all(isinstance(bucket, Bucket) for bucket in buckets)
    assert [(bucket.name, bucket.items, bucket.size) for bucket in buckets] == [
        ("batch-1", ["alpha", "BETA"], 2),
        ("batch-2", ["gamma"], 1),
    ]
    assert sum(bucket.size for bucket in buckets) == len(cleaned)


def test_blank_only_input_produces_no_buckets() -> None:
    cleaned = normalise(["  ", "", "\t"], drop_empty=True)

    assert group_balanced(cleaned, 3) == []
