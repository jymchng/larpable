"""Pure data helpers: text normalisation and deterministic bucketing.

The module is intentionally dependency-free so it can be copied into any project
and so its behaviour is easy to reason about in tests.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass


class EmptyInputError(ValueError):
    """Raised when a value that must carry real text turns out to be blank.

    It subclasses :class:`ValueError` so callers that already handle bad input
    generically keep working without importing this name.
    """


@dataclass(frozen=True)
class Bucket:
    """A named, immutable group of items.

    Frozen so a bucket can be passed between stages without a later stage
    silently rewriting a group that has already been reported or stored.
    """

    name: str
    items: list[str]

    def __post_init__(self) -> None:
        if not self.name.strip():
            raise EmptyInputError("bucket name must not be blank")

    @property
    def size(self) -> int:
        """Item count, computed on read so it can never go stale."""
        return len(self.items)


def normalise(values: Sequence[str], *, drop_empty: bool = False) -> list[str]:
    """Trim and de-duplicate text, keeping the first spelling and first order seen.

    Callers use this to make user-supplied lists comparable: ``" Alpha "`` and
    ``"alpha"`` are the same entry. De-duplication is case-insensitive via
    ``str.casefold`` so Unicode casing variants also collapse, but the surviving
    value keeps its original casing. ``drop_empty`` additionally removes values
    that are blank once trimmed, for inputs where a blank line is noise rather
    than data.
    """
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        trimmed = value.strip()
        if drop_empty and not trimmed:
            continue
        key = trimmed.casefold()
        if key in seen:
            continue
        seen.add(key)
        result.append(trimmed)
    return result


def group_balanced(values: Sequence[str], size: int) -> list[Bucket]:
    """Split values into consecutive buckets of at most ``size`` items.

    Groups keep the input order and only the final bucket may be short, so every
    bucket except the last is exactly ``size`` items. Buckets are numbered from
    one to make reports readable.
    """
    if size < 1:
        raise ValueError(f"size must be at least 1, got {size}")
    return [
        Bucket(name=f"batch-{index}", items=list(values[start : start + size]))
        for index, start in enumerate(range(0, len(values), size), start=1)
    ]
