from collections.abc import Iterable
from datetime import datetime
from zoneinfo import ZoneInfo

WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def count_by_hour(timestamps: Iterable[datetime], tz: ZoneInfo) -> list[list[int]]:
    """Counts aware timestamps per weekday (rows, Monday first) and hour of the day (columns), both in `tz`."""
    grid = [[0] * 24] * 7
    for timestamp in timestamps:
        local = timestamp.astimezone(tz)
        grid[local.weekday()][local.hour] += 1
    return grid


def render(grid: list[list[int]]) -> str:
    """Formats the counts with one row per weekday and one column per hour; hours without any show a dot."""
    lines = ["   " + "".join(f"{hour:>4}" for hour in range(24))]
    for day, counts in zip(WEEKDAYS, grid):
        lines.append(day + "".join(f"{count or '.':>4}" for count in counts))
    return "\n".join(lines)
