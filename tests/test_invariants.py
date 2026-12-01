"""Invariant I1 (and parts of I6/I8) enforced from the server side.

I1: the server API has no field that could carry plaintext secrets, master
passwords or derived keys. The vault body is opaque KDBX bytes.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import logging
from pathlib import Path
import re
from typing import Any

from aiohttp.test_utils import TestClient
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
import voluptuous as vol

from custom_components.ha_secure_keypass import http_views
from custom_components.ha_secure_keypass.const import API_BASE, DOMAIN

from .conftest import fixture_bytes, sha256_hex

type ClientFactory = Callable[..., Awaitable[TestClient]]

# Every field name accepted by a ha_secure_keypass/* WebSocket command. Adding a
# field means updating this list, which makes the I1 review explicit.
ALLOWED_WS_FIELDS = {
    "type",
    "id",
    "vault_id",
    "label",
    "color",
    "icon",
    "revision",
    "base_revision",
    "prefs",
    "language",
    "auto_lock_minutes",
    "lock_on_hidden_minutes",
    "clipboard_clear_seconds",
    # M2 device registry: ids and display names only.
    "device_id",
    "name",
}
SECRET_LOOKING = re.compile(
    r"pass|secret|key|plain|master|token|seed|salt|otp|cred|hash", re.IGNORECASE
)
# Request headers the HTTP API reads (besides standard HTTP ones).
ALLOWED_CUSTOM_HEADERS = {
    "X-HASKP-Label",
    "X-HASKP-SHA256",
    "X-HASKP-Client",
    "X-HASKP-Revision",
    "X-HASKP-Device-Name",
    "X-HASKP-Client-Version",
}


def _schema_keys(schema: Any) -> set[str]:
    """Collect every key name of a (possibly nested) voluptuous schema."""
    keys: set[str] = set()
    if isinstance(schema, vol.Schema):
        schema = schema.schema
    if isinstance(schema, vol.All):
        for validator in schema.validators:
            keys |= _schema_keys(validator)
    if isinstance(schema, dict):
        for marker, value in schema.items():
            name = marker.schema if isinstance(marker, vol.Marker) else marker
            if isinstance(name, str):
                keys.add(name)
            keys |= _schema_keys(value)
    return keys


async def test_ws_schemas_have_no_secret_fields(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """I1: WebSocket commands only accept allowlisted, non-secret fields."""
    commands = {
        name: entry
        for name, entry in hass.data["websocket_api"].items()
        if name.startswith(f"{DOMAIN}/")
    }
    assert len(commands) >= 10
    for name, (_handler, schema) in commands.items():
        keys = _schema_keys(schema) if schema else set()
        assert keys <= ALLOWED_WS_FIELDS, (name, keys - ALLOWED_WS_FIELDS)
        for key in keys - {"type", "id"}:
            assert not SECRET_LOOKING.search(key), (name, key)


def test_http_api_reads_only_known_custom_headers() -> None:
    """I1: the HTTP API takes the body as opaque bytes plus metadata headers."""
    source = Path(http_views.__file__).read_text(encoding="utf-8")
    const_source = (Path(http_views.__file__).parent / "const.py").read_text(
        encoding="utf-8"
    )
    used = set(re.findall(r'"(X-HASKP-[A-Za-z0-9-]+)"', source + const_source))
    assert used == ALLOWED_CUSTOM_HEADERS
    # No JSON request bodies anywhere in the HTTP API.
    assert "request.json(" not in source
    assert "request.post(" not in source


async def test_stored_bytes_are_exactly_the_upload(
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    isolated_config_dir: Path,
) -> None:
    """I1: the server stores the ciphertext untouched; the index holds metadata."""
    client = await hass_client()
    data = fixture_bytes()
    response = await client.post(
        f"{API_BASE}/vaults",
        data=data,
        headers={"X-HASKP-Label": "Label", "X-HASKP-SHA256": sha256_hex(data)},
    )
    record = await response.json()
    path = (
        isolated_config_dir
        / "ha_secure_keypass"
        / "vaults"
        / record["vault_id"]
        / "current.kdbx"
    )
    assert path.read_bytes() == data
    stored = setup_entry.runtime_data.manager.index.vaults[record["vault_id"]]
    for key in stored.as_dict():
        assert not SECRET_LOOKING.search(key) or key == "credentials_epoch", key


async def test_nothing_secret_in_logs(
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """I6: labels and bodies do not show up in logs, even at debug level."""
    caplog.set_level(logging.DEBUG)
    client = await hass_client()
    data = fixture_bytes()
    label = "label-should-not-be-logged"
    response = await client.post(
        f"{API_BASE}/vaults", data=data, headers={"X-HASKP-Label": label}
    )
    record = await response.json()
    for revision in range(1, 4):
        await client.put(
            f"{API_BASE}/vaults/{record['vault_id']}/blob",
            data=data,
            headers={"If-Match": str(revision)},
        )
    # The test harness itself logs mock-storage writes; only real loggers count.
    messages = [
        record.getMessage()
        for record in caplog.records
        if not record.name.startswith("pytest_homeassistant_custom_component")
    ]
    assert messages, "expected some log output at debug level"
    for message in messages:
        assert label not in message
        assert data.hex()[:32] not in message
