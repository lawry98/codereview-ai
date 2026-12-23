from __future__ import annotations

import os

from flask import Flask, jsonify
from werkzeug.exceptions import HTTPException

from .routes import bp
from .store import CourseStore


def create_app(config: dict | None = None) -> Flask:
    app = Flask(__name__)
    app.config["CATALOG_PATH"] = os.environ.get("CATALOG_PATH", "data/courses.json")
    if config:
        app.config.update(config)

    app.extensions["course_store"] = CourseStore.from_file(app.config["CATALOG_PATH"])
    app.register_blueprint(bp)

    @app.errorhandler(HTTPException)
    def handle_http_error(error: HTTPException):
        return jsonify(error=error.description), error.code

    return app
