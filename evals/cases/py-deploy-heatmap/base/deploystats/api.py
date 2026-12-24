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
