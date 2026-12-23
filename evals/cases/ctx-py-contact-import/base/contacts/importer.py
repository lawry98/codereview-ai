"""Nightly import of the CRM contact export into the mailing database."""

import logging
import sqlite3
import sys
from pathlib import Path

from contacts.reader import Contact, read_contacts

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS contacts (
    email TEXT PRIMARY KEY,
    name TEXT NOT NULL
)
"""

UPSERT = """
INSERT INTO contacts (email, name) VALUES (?, ?)
ON CONFLICT (email) DO UPDATE SET name = excluded.name
"""


def problems(contact: Contact) -> list[str]:
    found = []
    if not contact.email or "@" not in contact.email:
        found.append(f"invalid email {contact.email!r}")
    if not contact.name:
        found.append("missing name")
    return found


def import_contacts(path: Path, db: sqlite3.Connection) -> int:
    """Upsert every contact of the export, or none of them if any row is invalid."""
    contacts = read_contacts(path)
    errors = [
        (row, problem)
        for row, contact in enumerate(contacts, start=2)
        for problem in problems(contact)
    ]
    if errors:
        for row, problem in errors:
            log.error("row %d: %s", row, problem)
        raise ValueError(f"{path} has {len(errors)} invalid values; nothing was imported")

    with db:
        cursor = db.executemany(UPSERT, ((contact.email, contact.name) for contact in contacts))
    return cursor.rowcount


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if len(argv) != 3:
        print("usage: python -m contacts.importer EXPORT.csv DATABASE", file=sys.stderr)
        return 2
    db = sqlite3.connect(argv[2])
    try:
        db.execute(SCHEMA)
        count = import_contacts(Path(argv[1]), db)
    except ValueError as error:
        log.error("%s", error)
        return 1
    finally:
        db.close()
    log.info("imported %d contacts", count)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
