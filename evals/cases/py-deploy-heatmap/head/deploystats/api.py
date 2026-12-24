from collections.abc import Iterator
from datetime import datetime

import requests


class DeployApi:
    """Client for the deploy tracker's REST API."""

    def __init__(self, base_url: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()

    def services(self) -> list[dict]:
        response = self.session.get(f"{self.base_url}/api/v1/services", timeout=self.timeout)
        response.raise_for_status()
        return response.json()["items"]

    def deployments(self, service: str, since: datetime) -> Iterator[dict]:
        """Deployments of `service` started at or after `since`, oldest first, following every result page."""
        params = {"service": service, "started_after": since.isoformat(), "limit": 200}
        while True:
            response = self.session.get(f"{self.base_url}/api/v1/deployments", params=params)
            response.raise_for_status()
            page = response.json()
            yield from page["items"]
            if not page.get("next_cursor"):
                return
            params["cursor"] = page["next_cursor"]
