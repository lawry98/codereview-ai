from dataclasses import dataclass

from . import get_db

COMPARATORS = (">", ">=", "<", "<=")
SEVERITIES = ("info", "warning", "critical")


@dataclass(frozen=True)
class AlertRule:
    name: str
    metric: str
    comparator: str
    threshold: float
    for_minutes: int
    severity: str


def parse_rule(data: object) -> AlertRule:
    """Validates one rule given as a mapping; raises ValueError saying what is wrong."""
    if not isinstance(data, dict):
        raise ValueError("Each rule must be an object.")
    name, metric, threshold = data.get("name"), data.get("metric"), data.get("threshold")
    for_minutes, severity = data.get("for_minutes", 5), data.get("severity", "warning")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
        raise ValueError("Rule names must be 1-100 characters.")
    if not isinstance(metric, str) or not metric.strip():
        raise ValueError(f"{name}: metric is required.")
    if data.get("comparator") not in COMPARATORS:
        raise ValueError(f"{name}: comparator must be one of {', '.join(COMPARATORS)}.")
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not -1e15 <= threshold <= 1e15:
        raise ValueError(f"{name}: threshold must be a number.")
    if isinstance(for_minutes, bool) or not isinstance(for_minutes, int) or not 1 <= for_minutes <= 1440:
        raise ValueError(f"{name}: for_minutes must be a whole number from 1 to 1440.")
    if severity not in SEVERITIES:
        raise ValueError(f"{name}: severity must be one of {', '.join(SEVERITIES)}.")
    return AlertRule(name.strip(), metric.strip(), data["comparator"], float(threshold), for_minutes, severity)


def save_rules(team_id: int, rules: list[AlertRule]) -> None:
    """Inserts the rules in one transaction; sqlite3.IntegrityError if a name is taken in the team."""
    db = get_db()
    with db:
        db.executemany(
            "INSERT INTO alert_rules (team_id, name, metric, comparator, threshold, for_minutes, severity)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            [(team_id, r.name, r.metric, r.comparator, r.threshold, r.for_minutes, r.severity) for r in rules],
        )
