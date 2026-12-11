"""Onboard a fresh *development* Home Assistant and add the integration.

    python scripts/dev_onboard.py [--url http://localhost:8123] [--creds FILE]

Creates the owner account with a random password, finishes onboarding, adds
HA Secure KeyPass through its config flow and prints the entry state. The
generated credentials are written to FILE (default ~/haskp-dev/dev-credentials.json,
mode 0600) and never printed. Only use this against a throwaway dev instance.
"""

from __future__ import annotations

import argparse
from http import HTTPStatus
import json
from pathlib import Path
import secrets
import sys
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

DOMAIN = "ha_secure_keypass"


def _call(
    method: str,
    url: str,
    *,
    token: str | None = None,
    json_body: Any = None,
    form: dict[str, str] | None = None,
) -> Any:
    headers: dict[str, str] = {}
    data: bytes | None = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if json_body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(json_body).encode()
    elif form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urlencode(form).encode()
    request = Request(url, data=data, method=method, headers=headers)  # noqa: S310
    try:
        with urlopen(request, timeout=30) as response:  # noqa: S310
            body = response.read()
    except HTTPError as err:
        raise SystemExit(
            f"{method} {url} -> HTTP {err.code}: {err.read()[:300]!r}"
        ) from err
    return json.loads(body) if body else None


def _token(base: str, client_id: str, code: str) -> dict[str, Any]:
    return _call(
        "POST",
        f"{base}/auth/token",
        form={"grant_type": "authorization_code", "code": code, "client_id": client_id},
    )


def _onboarded(base: str) -> bool:
    """Whether onboarding is over.

    Once every step is done, Home Assistant 2026.11 no longer serves the
    onboarding API after a restart (HTTP 404), so 404 means "onboarded".
    """
    url = f"{base}/api/onboarding"
    try:
        with urlopen(Request(url), timeout=30) as response:  # noqa: S310
            steps = json.loads(response.read())
    except HTTPError as err:
        if err.code == HTTPStatus.NOT_FOUND:
            return True
        raise SystemExit(f"GET {url} -> HTTP {err.code}: {err.read()[:300]!r}") from err
    return next(s for s in steps if s["step"] == "user")["done"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--url", default="http://localhost:8123")
    parser.add_argument(
        "--creds", type=Path, default=Path.home() / "haskp-dev" / "dev-credentials.json"
    )
    args = parser.parse_args()
    base = args.url.rstrip("/")
    client_id = f"{base}/"

    if not _onboarded(base):
        password = secrets.token_urlsafe(24)
        created = _call(
            "POST",
            f"{base}/api/onboarding/users",
            json_body={
                "client_id": client_id,
                "name": "Dev Owner",
                "username": "dev",
                "password": password,
                "language": "en",
            },
        )
        args.creds.parent.mkdir(parents=True, exist_ok=True)
        args.creds.write_text(
            json.dumps({"url": base, "username": "dev", "password": password})
        )
        args.creds.chmod(0o600)
        tokens = _token(base, client_id, created["auth_code"])
        token = tokens["access_token"]
        _call("POST", f"{base}/api/onboarding/core_config", token=token, json_body={})
        _call("POST", f"{base}/api/onboarding/analytics", token=token, json_body={})
        _call(
            "POST",
            f"{base}/api/onboarding/integration",
            token=token,
            json_body={
                "client_id": client_id,
                "redirect_uri": f"{base}/?auth_callback=1",
            },
        )
        print(f"onboarded; credentials saved to {args.creds}")
    else:
        if not args.creds.is_file():
            raise SystemExit(f"already onboarded, but {args.creds} does not exist")
        print("already onboarded; logging in with saved credentials")
    creds = json.loads(args.creds.read_text())

    flow = _call(
        "POST",
        f"{base}/auth/login_flow",
        json_body={
            "client_id": client_id,
            "handler": ["homeassistant", None],
            "redirect_uri": f"{base}/?auth_callback=1",
        },
    )
    result = _call(
        "POST",
        f"{base}/auth/login_flow/{flow['flow_id']}",
        json_body={
            "client_id": client_id,
            "username": creds["username"],
            "password": creds["password"],
        },
    )
    token = _token(base, client_id, result["result"])["access_token"]

    entries = _call("GET", f"{base}/api/config/config_entries/entry", token=token)
    entry = next((e for e in entries if e["domain"] == DOMAIN), None)
    if entry is None:
        flow = _call(
            "POST",
            f"{base}/api/config/config_entries/flow",
            token=token,
            json_body={"handler": DOMAIN, "show_advanced_options": False},
        )
        print(f"config flow step: {flow['type']} / {flow.get('step_id')}")
        done = _call(
            "POST",
            f"{base}/api/config/config_entries/flow/{flow['flow_id']}",
            token=token,
            json_body={},
        )
        print(f"config flow result: {done['type']} ({done.get('title')})")
        entries = _call("GET", f"{base}/api/config/config_entries/entry", token=token)
        entry = next(e for e in entries if e["domain"] == DOMAIN)

    print(f"{DOMAIN} entry: state={entry['state']} title={entry['title']}")
    second = _call(
        "POST",
        f"{base}/api/config/config_entries/flow",
        token=token,
        json_body={"handler": DOMAIN},
    )
    print(f"second flow: {second['type']} / {second.get('reason')}")
    return 0 if entry["state"] == "loaded" else 1


if __name__ == "__main__":
    sys.exit(main())
