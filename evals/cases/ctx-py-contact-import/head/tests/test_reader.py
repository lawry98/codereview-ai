from pathlib import Path

from contacts.reader import Contact, read_contacts


def write_export(directory: Path, text: str) -> Path:
    export = directory / "export.csv"
    export.write_text(text, encoding="utf-8")
    return export


def test_reads_one_contact_per_row(tmp_path: Path) -> None:
    export = write_export(
        tmp_path,
        "email,name\nada@example.com,Ada Lovelace\ngrace@example.com,\"Hopper, Grace\"\n",
    )

    assert list(read_contacts(export)) == [
        Contact(email="ada@example.com", name="Ada Lovelace"),
        Contact(email="grace@example.com", name="Hopper, Grace"),
    ]


def test_reads_rows_as_they_are_requested(tmp_path: Path) -> None:
    export = write_export(tmp_path, "email,name\nada@example.com,Ada Lovelace\n")

    contacts = read_contacts(export)

    assert next(contacts) == Contact(email="ada@example.com", name="Ada Lovelace")
    assert next(contacts, None) is None
