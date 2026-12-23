from collections.abc import Mapping

from flask import Blueprint, abort, current_app, jsonify, request

from .pagination import paginate, parse_page_args
from .store import Course, CourseStore

bp = Blueprint("courses", __name__)

FILTER_FIELDS = ("level", "language")


def _store() -> CourseStore:
    return current_app.extensions["course_store"]


def parse_filters(args: Mapping[str, str], filters: dict[str, str] = {}) -> dict[str, str]:
    for field in FILTER_FIELDS:
        value = args.get(field, "").strip().lower()
        if value:
            filters[field] = value
    return filters


def _matches(course: Course, filters: Mapping[str, str]) -> bool:
    return all(getattr(course, field).lower() == value for field, value in filters.items())


def _course_page(courses: list[Course]):
    number, size = parse_page_args(request.args)
    filters = parse_filters(request.args)
    page = paginate([course for course in courses if _matches(course, filters)], number, size)
    return jsonify({"courses": [course.to_dict() for course in page.items], **page.meta()})


@bp.get("/health")
def health():
    return {"status": "ok"}


@bp.get("/courses")
def list_courses():
    return _course_page(_store().all())


@bp.get("/categories/<category>/courses")
def list_category_courses(category: str):
    return _course_page(_store().in_category(category))


@bp.get("/courses/<course_id>")
def get_course(course_id: str):
    course = _store().get(course_id)
    if course is None:
        abort(404, description="Course not found")
    return jsonify(course.to_dict())
