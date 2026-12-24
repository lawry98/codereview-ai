from flask import Blueprint, abort, current_app, jsonify

from .store import CourseStore

bp = Blueprint("courses", __name__)


def _store() -> CourseStore:
    return current_app.extensions["course_store"]


@bp.get("/health")
def health():
    return {"status": "ok"}


@bp.get("/courses")
def list_courses():
    courses = _store().all()
    return jsonify(courses=[course.to_dict() for course in courses], total=len(courses))


@bp.get("/categories/<category>/courses")
def list_category_courses(category: str):
    courses = _store().in_category(category)
    return jsonify(courses=[course.to_dict() for course in courses], total=len(courses))


@bp.get("/courses/<course_id>")
def get_course(course_id: str):
    course = _store().get(course_id)
    if course is None:
        abort(404, description="Course not found")
    return jsonify(course.to_dict())
