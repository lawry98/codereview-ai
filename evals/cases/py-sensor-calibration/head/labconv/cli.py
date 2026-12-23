import argparse
import csv
import sys
from pathlib import Path

from .calibration import convert_rows, load_calibrations


def show(args: argparse.Namespace) -> None:
    for channel, cal in sorted(load_calibrations(args.calibration).items()):
        print(f"{channel}\t{cal.unit}\traw * {cal.gain:g} {cal.offset:+g}")


def convert(args: argparse.Namespace) -> None:
    calibrations = load_calibrations(args.calibration)
    with args.export.open(newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        columns = reader.fieldnames
        if not columns:
            raise ValueError(f"{args.export}: the file is empty")
        missing = sorted(set(calibrations) - set(columns))
        if missing:
            raise ValueError(f"{args.export}: no column for {', '.join(missing)}")
        writer = csv.DictWriter(sys.stdout, fieldnames=columns, lineterminator="\n")
        writer.writeheader()
        writer.writerows(convert_rows(reader, calibrations))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="labconv")
    parser.add_argument("--calibration", type=Path, default=Path("calibration.json"))
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("show", help="print the channel calibrations").set_defaults(run=show)
    convert_parser = commands.add_parser("convert", help="write a calibrated copy of a logger export to stdout")
    convert_parser.add_argument("export", type=Path, help="CSV export from the data logger")
    convert_parser.set_defaults(run=convert)
    args = parser.parse_args(argv)
    try:
        args.run(args)
    except (OSError, ValueError) as exc:
        print(f"labconv: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
