from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path


@dataclass(frozen=True)
class Course:
    id: str
    title: str
    category: str
    level: str
    language: str
    duration_hours: float
    instructor: str

    def to_dict(self) -> dict:
        return asdict(self)


class CourseStore:
    def __init__(self, courses: list[Course]):
        self._courses = sorted(courses, key=lambda course: course.title.lower())
        self._by_id = {course.id: course for course in self._courses}

    @classmethod
    def from_file(cls, path: str | Path) -> CourseStore:
        with open(path, encoding="utf-8") as handle:
            records = json.load(handle)
        return cls([Course(**record) for record in records])

    def all(self) -> list[Course]:
        return list(self._courses)

    def get(self, course_id: str) -> Course | None:
        return self._by_id.get(course_id)

    def in_category(self, category: str) -> list[Course]:
        return [course for course in self._courses if course.category == category]
