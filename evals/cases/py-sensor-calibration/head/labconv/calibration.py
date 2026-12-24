import json
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Calibration:
    """Linear calibration of one logger channel: value = raw * gain + offset, expressed in `unit`."""

    gain: float
    offset: float
    unit: str
    decimals: int = 3


def load_calibrations(path: Path) -> dict[str, Calibration]:
    """Reads {"<channel>": {"gain": ..., "offset": ..., "unit": ..., "decimals": ...}, ...} from a JSON file."""
    with path.open(encoding="utf-8") as fh:
        entries = json.load(fh)
    try:
        return {
            channel: Calibration(
                gain=float(entry["gain"]),
                offset=float(entry["offset"]),
                unit=str(entry["unit"]),
                decimals=int(entry.get("decimals", 3)),
            )
            for channel, entry in entries.items()
        }
    except (AttributeError, KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"{path}: invalid calibration entry ({exc!r})") from None


def make_converters(calibrations: dict[str, Calibration]) -> dict[str, Callable[[str], str]]:
    """One function per channel, turning a raw reading into its calibrated value formatted to `decimals`."""
    converters = {}
    for channel, cal in calibrations.items():
        converters[channel] = lambda raw: f"{float(raw) * cal.gain + cal.offset:.{cal.decimals}f}"
    return converters


def convert_rows(
    rows: Iterable[dict[str, str]], calibrations: dict[str, Calibration]
) -> Iterator[dict[str, str]]:
    """Yields every row with its calibrated channels converted; other columns and empty readings are kept as is."""
    converters = make_converters(calibrations)
    for number, row in enumerate(rows, start=1):
        converted = dict(row)
        for channel, convert in converters.items():
            raw = converted.get(channel)
            if not raw:
                continue
            try:
                converted[channel] = convert(raw)
            except ValueError:
                raise ValueError(f"row {number}: {channel} reading {raw!r} is not a number") from None
        yield converted
