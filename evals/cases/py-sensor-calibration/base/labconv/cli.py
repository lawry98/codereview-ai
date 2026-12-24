import argparse
import sys
from pathlib import Path

from .calibration import load_calibrations


def show(args: argparse.Namespace) -> None:
    for channel, cal in sorted(load_calibrations(args.calibration).items()):
        print(f"{channel}\t{cal.unit}\traw * {cal.gain:g} {cal.offset:+g}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="labconv")
    parser.add_argument("--calibration", type=Path, default=Path("calibration.json"))
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("show", help="print the channel calibrations").set_defaults(run=show)
    args = parser.parse_args(argv)
    try:
        args.run(args)
    except (OSError, ValueError) as exc:
        print(f"labconv: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
