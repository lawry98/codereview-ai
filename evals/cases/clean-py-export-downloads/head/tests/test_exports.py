import pytest

from exports import create_app


@pytest.fixture
def client(tmp_path):
    for account_id, name, content in (
        (1, "orders.csv", "id,total\n1,9.50\n"),
        (2, "orders.csv", "id,total\n7,120.00\n"),
        (2, "refunds.csv", "id,amount\n3,4.00\n"),
    ):
        (tmp_path / str(account_id)).mkdir(exist_ok=True)
        (tmp_path / str(account_id) / name).write_text(content, encoding="utf-8")
    app = create_app({"TESTING": True, "SECRET_KEY": "test", "EXPORT_ROOT": str(tmp_path)})
    client = app.test_client()
    with client.session_transaction() as session:
        session["account_id"] = 1
    return client


def test_lists_the_exports_of_the_signed_in_account(client):
    response = client.get("/exports")
    assert response.status_code == 200
    assert response.get_json() == {"exports": [{"name": "orders.csv", "size": 16}]}


def test_downloads_an_export_of_the_signed_in_account(client):
    response = client.get("/exports/orders.csv")
    assert response.status_code == 200
    assert response.headers["Content-Disposition"].startswith("attachment")
    assert response.get_data(as_text=True) == "id,total\n1,9.50\n"


@pytest.mark.parametrize("path", ["/exports/refunds.csv", "/exports/..%2F2%2Frefunds.csv", "/exports/missing.csv"])
def test_other_accounts_and_missing_files_are_not_found(client, path):
    assert client.get(path).status_code == 404


def test_requires_sign_in(tmp_path):
    app = create_app({"TESTING": True, "SECRET_KEY": "test", "EXPORT_ROOT": str(tmp_path)})
    client = app.test_client()
    assert client.get("/exports").status_code == 401
    assert client.get("/exports/orders.csv").status_code == 401
