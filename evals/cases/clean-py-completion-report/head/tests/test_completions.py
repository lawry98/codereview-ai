from datetime import date

from reports.completions import Completion, completion_rate, recent_completions


def test_completion_rate_counts_each_learner_once():
    completions = [
        Completion(1, "Ana", "py101", date(2026, 3, 1), 80),
        Completion(1, "Ana", "py101", date(2026, 3, 9), 95),
        Completion(2, "Bo", "py101", date(2026, 3, 4), 70),
        Completion(3, "Cy", "sql201", date(2026, 3, 5), 88),
    ]
    assert completion_rate(completions, "py101", enrolled=4) == 0.5


def test_completion_rate_without_enrolments_is_zero():
    assert completion_rate([], "py101", enrolled=0) == 0.0


def test_recent_completions_newest_day_first_then_by_name():
    completions = [
        Completion(1, "dana", "py101", date(2026, 3, 2), 64),
        Completion(2, "Bo", "py101", date(2026, 3, 4), 91),
        Completion(3, "alex", "py101", date(2026, 3, 2), 78),
        Completion(4, "Cy", "sql201", date(2026, 3, 5), 88),
        Completion(5, "Ana", "py101", date(2026, 3, 4), 85),
    ]
    names = [c.learner_name for c in recent_completions(completions, "py101")]
    assert names == ["Ana", "Bo", "alex", "dana"]


def test_recent_completions_keeps_the_latest_up_to_the_limit():
    completions = [Completion(n, f"Learner {n}", "py101", date(2026, 3, n)) for n in range(1, 6)]
    assert [c.learner_id for c in recent_completions(completions, "py101", limit=2)] == [5, 4]
    assert recent_completions(completions, "sql201") == []
