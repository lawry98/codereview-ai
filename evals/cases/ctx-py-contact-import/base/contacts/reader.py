"""Reading contact exports from the CRM."""

import csv
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Contact:
    email: str
    name: str


def read_contacts(path: Path) -> list[Contact]:
    """Return the contacts in a CRM export (CSV with a header row)."""
    with path.open(newline="", encoding="utf-8") as handle:
        return [Contact(email=row["email"], name=row["name"]) for row in csv.DictReader(handle)]
