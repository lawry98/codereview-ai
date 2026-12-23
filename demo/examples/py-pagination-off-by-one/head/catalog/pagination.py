from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Generic, TypeVar

from werkzeug.exceptions import BadRequest

T = TypeVar("T")

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100


@dataclass(frozen=True)
class Page(Generic[T]):
    items: list[T]
    number: int
    size: int
    total: int
    first: int
    last: int

    @property
    def pages(self) -> int:
        return max(1, math.ceil(self.total / self.size))

    def meta(self) -> dict[str, int]:
        return {
            "page": self.number,
            "per_page": self.size,
            "total": self.total,
            "pages": self.pages,
            "from": self.first,
            "to": self.last,
        }


def paginate(items: Sequence[T], number: int, size: int) -> Page[T]:
    total = len(items)
    first = (number - 1) * size + 1
    if first > total:
        return Page(items=[], number=number, size=size, total=total, first=0, last=0)
    last = min(first + size - 1, total)
    return Page(items=list(items[first:last]), number=number, size=size, total=total, first=first, last=last)


def parse_page_args(args: Mapping[str, str]) -> tuple[int, int]:
    number = _positive_int(args, "page", default=1)
    size = _positive_int(args, "per_page", default=DEFAULT_PAGE_SIZE)
    return number, min(size, MAX_PAGE_SIZE)


def _positive_int(args: Mapping[str, str], name: str, default: int) -> int:
    raw = args.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError:
        raise BadRequest(f"{name} must be a positive integer") from None
    if value < 1:
        raise BadRequest(f"{name} must be a positive integer")
    return value
