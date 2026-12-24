import argparse
import os
import sys

import requests

from .api import DeployApi


def list_services(api: DeployApi, args: argparse.Namespace) -> None:
    for service in api.services():
        print(f"{service['name']:<30} {service['team']}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="deploystats")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("services", help="list the tracked services").set_defaults(run=list_services)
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
