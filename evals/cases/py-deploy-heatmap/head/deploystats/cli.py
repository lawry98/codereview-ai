import argparse
import os
import sys
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests

from .api import DeployApi
from .heatmap import count_by_hour, render


def positive_days(value: str) -> int:
    days = int(value)
    if days < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return days


def time_zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise argparse.ArgumentTypeError(f"unknown time zone {name!r}") from None


def list_services(api: DeployApi, args: argparse.Namespace) -> None:
    for service in api.services():
        print(f"{service['name']:<30} {service['team']}")


def heatmap(api: DeployApi, args: argparse.Namespace) -> None:
    since = datetime.now(UTC) - timedelta(days=args.days)
    started = (datetime.fromisoformat(d["started_at"]) for d in api.deployments(args.service, since))
    print(render(count_by_hour(started, args.tz)))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="deploystats")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("services", help="list the tracked services").set_defaults(run=list_services)
    heatmap_parser = commands.add_parser("heatmap", help="deployments per weekday and hour of the day")
    heatmap_parser.add_argument("service")
    heatmap_parser.add_argument("--days", type=positive_days, default=28, help="how far back to look (default 28)")
    heatmap_parser.add_argument("--tz", type=time_zone, default="UTC", help="time zone of the table (default UTC)")
    heatmap_parser.set_defaults(run=heatmap)
    args = parser.parse_args(argv)

    base_url = os.environ.get("DEPLOY_API_URL")
    if not base_url:
        parser.error("set DEPLOY_API_URL to the deploy tracker's address")
    try:
        args.run(DeployApi(base_url), args)
    except requests.RequestException as exc:
        print(f"deploystats: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
