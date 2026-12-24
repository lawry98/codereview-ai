from functools import wraps

from flask import Flask, abort, g, session


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        account_id = session.get("account_id")
        if account_id is None:
            abort(401)
        g.account_id = account_id
        return view(*args, **kwargs)

    return wrapper


def create_app(config: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config["EXPORT_ROOT"] = "/var/lib/exports"
    app.config.from_prefixed_env()
    if config:
        app.config.update(config)

    from .views import bp

    app.register_blueprint(bp)
    return app
