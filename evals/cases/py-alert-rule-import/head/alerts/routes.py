import sqlite3
from dataclasses import asdict

import yaml
from flask import Blueprint, g, jsonify, request

from . import login_required
from .rules import parse_rule, save_rules

bp = Blueprint("rules", __name__)


@bp.post("/rules")
@login_required
def create():
    try:
        rule = parse_rule(request.get_json(silent=True))
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    try:
        save_rules(g.team_id, [rule])
    except sqlite3.IntegrityError:
        return jsonify(error=f"A rule named {rule.name!r} already exists."), 409
    return jsonify(asdict(rule)), 201


@bp.post("/rules/import")
@login_required
def import_rules():
    upload = request.files.get("file")
    if upload is None:
        return jsonify(error="Attach the rules file as the 'file' field."), 400
    try:
        document = yaml.load(upload.stream, Loader=yaml.Loader)
    except yaml.YAMLError as exc:
        return jsonify(error=f"The file is not valid YAML: {exc}"), 400
    if not isinstance(document, dict) or not isinstance(document.get("rules"), list) or not document["rules"]:
        return jsonify(error="Expected a non-empty top-level 'rules' list."), 400
    try:
        rules = [parse_rule(item) for item in document["rules"]]
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    try:
        save_rules(g.team_id, rules)
    except sqlite3.IntegrityError:
        return jsonify(error="A rule with one of these names already exists."), 409
    return jsonify(imported=len(rules)), 201
