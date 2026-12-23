"""Reading contact exports from the CRM."""

import csv
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Contact:
    email: str
    name: str


def read_contacts(path: Path) -> Iterator[Contact]:
    """Yield the contacts in a CRM export (CSV with a header row), one row at a time."""
    with path.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            yield Contact(email=row["email"], name=row["name"])
