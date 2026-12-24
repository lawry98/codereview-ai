from datetime import date

from reports.completions import Completion, completion_rate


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
