from pathlib import Path

from flask import Blueprint, abort, current_app, g, jsonify, send_from_directory

from . import login_required

bp = Blueprint("exports", __name__)


def account_export_dir(account_id: int) -> Path:
    """Directory the nightly export job writes an account's CSV files to."""
    return Path(current_app.config["EXPORT_ROOT"]) / str(account_id)


@bp.get("/exports")
@login_required
def list_exports():
    directory = account_export_dir(g.account_id)
    files = sorted(directory.glob("*.csv")) if directory.is_dir() else []
    return jsonify(exports=[{"name": path.name, "size": path.stat().st_size} for path in files])


@bp.get("/exports/<name>")
@login_required
def download_export(name: str):
    if not name.endswith(".csv"):
        abort(404)
    return send_from_directory(account_export_dir(g.account_id), name, as_attachment=True)
