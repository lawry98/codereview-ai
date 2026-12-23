from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Completion:
    learner_id: int
    learner_name: str
    course_id: str
    completed_on: date
    score: int | None = None


def completion_rate(completions: Iterable[Completion], course_id: str, enrolled: int) -> float:
    """Share of the `enrolled` learners of a course who completed it at least once, from 0.0 to 1.0."""
    if enrolled <= 0:
        return 0.0
    finished = {c.learner_id for c in completions if c.course_id == course_id}
    return min(len(finished) / enrolled, 1.0)
