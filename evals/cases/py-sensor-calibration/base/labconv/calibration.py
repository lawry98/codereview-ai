import json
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
