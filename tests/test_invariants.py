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
from custom_components.ha_secure_keypass.websocket_api import PREFS_SCHEMA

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
    # M3 panel preferences: view options and generator settings, no values
    # from the vault (KeePassXC application settings).
    "table_columns",
    "show_preview",
    "hide_usernames",
    "hide_notes",
    "hide_password_preview",
    "hide_totp_preview",
    "copy_on_double_click",
    "confirm_recycle",
    "clear_search_minutes",
    "expiring_days",
    "autogenerate_password",
    "autocomplete_usernames",
    "generator",
    "length",
    "lower",
    "upper",
    "numbers",
    "special",
    "eascii",
    "advanced",
    "braces",
    "punctuation",
    "quotes",
    "dashes",
    "math",
    "logograms",
    "additional",
    "excluded",
    "exclude_look_alike",
    "every_group",
    "word_count",
    "separator",
    "word_case",
    # M7 panel display preferences.
    "compact",
    "hide_when_inactive",
    # M5 panel quick unlock: an opaque bundle sealed in the browser, its
    # master-key epoch, and public WebAuthn values (see PUBLIC_WEBAUTHN_FIELDS).
    "credential_id",
    "prf_salt",
    "epoch",
    "bundle",
    # M6 statistics: the owner's publishing switch, then counts and the next
    # expiry the panel computed (whole numbers and a time, checked below).
    "publish_stats",
    "entries",
    "weak",
    "reused",
    "expired",
    "next_expiry",
}
SECRET_LOOKING = re.compile(
    r"pass|secret|key|plain|master|token|seed|salt|otp|cred|hash", re.IGNORECASE
)
# Names that look secret but are on/off display preferences; the schema must
# accept nothing but a boolean for them (checked below).
BOOLEAN_FLAGS_WITH_SECRET_WORDS = {
    "hide_password_preview",
    "hide_totp_preview",
    "autogenerate_password",
}
# Names that look secret but carry public WebAuthn values: the credential id
# names a passkey, and the PRF salt is the random input the authenticator
# mixes with its own secret. Neither opens anything without the
# authenticator; the PRF output never leaves the browser. Their schemas
# accept only base64 shapes of fixed size (checked below).
PUBLIC_WEBAUTHN_FIELDS = {"credential_id", "prf_salt"}
# Request headers the HTTP API reads (besides standard HTTP ones).
ALLOWED_CUSTOM_HEADERS = {
    "X-HASKP-Label",
    "X-HASKP-SHA256",
    "X-HASKP-Client",
    "X-HASKP-Revision",
    "X-HASKP-Device-Name",
    "X-HASKP-Client-Version",
    # M3: "1" when the upload carries a new master key (bumps credentials_epoch).
    # A flag only; the key never reaches the server.
    "X-HASKP-Credentials-Changed",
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
        exempt = (
            {"type", "id"} | BOOLEAN_FLAGS_WITH_SECRET_WORDS | PUBLIC_WEBAUTHN_FIELDS
        )
        for key in keys - exempt:
            assert not SECRET_LOOKING.search(key), (name, key)


def test_public_webauthn_fields_are_fixed_shapes() -> None:
    """I1: the WebAuthn fields accept base64 ids and a 32-byte salt only."""
    from custom_components.ha_secure_keypass.websocket_api import (  # noqa: PLC0415
        CREDENTIAL_ID,
        PRF_SALT,
        QUICK_UNLOCK_BUNDLE,
    )

    assert PRF_SALT("A" * 43 + "=")
    for bad in ("A" * 44, "hunter2", "A" * 42 + "==", "correct horse battery staple"):
        with pytest.raises(vol.Invalid):
            PRF_SALT(bad)
    assert CREDENTIAL_ID("Q" * 22)
    for bad in ("short", "has spaces in the id", "x" * 1401):
        with pytest.raises(vol.Invalid):
            CREDENTIAL_ID(bad)
    for bad in ("x" * 3000, "not base64!", ""):
        with pytest.raises(vol.Invalid):
            QUICK_UNLOCK_BUNDLE(bad)


def test_secret_looking_preference_names_are_booleans() -> None:
    """The exempted preference names accept booleans only, never text."""
    for key in BOOLEAN_FLAGS_WITH_SECRET_WORDS:
        assert PREFS_SCHEMA({key: True}) == {key: True}
        for value in ("hunter2", 1, None, ["x"]):
            with pytest.raises(vol.Invalid):
                PREFS_SCHEMA({key: value})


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


def test_entities_and_diagnostics_reviewed_for_i6() -> None:
    """I6: entities and diagnostics carry counts, sizes, times and versions.

    M6 added the sensor platform and diagnostics after an I6 review: no state
    attributes anywhere, sensors only for vaults whose owner publishes them,
    and diagnostics built from counts (``tests/test_m6_server.py`` checks the
    values). Another platform or an attribute needs its own review; this
    test makes that step explicit.
    """
    package = Path(http_views.__file__).parent
    platforms = {
        path.stem
        for path in package.glob("*.py")
        if "async_add_entities" in path.read_text(encoding="utf-8")
    }
    assert platforms == {"sensor"}
    for path in package.glob("*.py"):
        source = path.read_text(encoding="utf-8")
        assert "extra_state_attributes" not in source, path.name
        assert "_attr_extra_state_attributes" not in source, path.name
        if path.name != "diagnostics.py":
            assert "async_get_config_entry_diagnostics" not in source, path.name
    diagnostics = (package / "diagnostics.py").read_text(encoding="utf-8")
    # No record field that holds text a person chose.
    for field in ("label", "name", "color", "icon", "members", "vault_id", "user_id"):
        assert f".{field}" not in diagnostics, field


def test_stats_fields_accept_counts_and_times_only() -> None:
    """I1/I6: the statistics report cannot smuggle text to the server."""
    from custom_components.ha_secure_keypass.websocket_api import (  # noqa: PLC0415
        stat_count,
        utc_time,
    )

    assert stat_count(0) == 0
    assert stat_count(42) == 42
    for bad in (True, -1, 10_000_001, 1.5, "3", None, "hunter2"):
        with pytest.raises(vol.Invalid):
            stat_count(bad)
    assert utc_time("2027-01-02T03:04:05Z") == "2027-01-02T03:04:05+00:00"
    assert utc_time("2027-01-02T12:04:05+09:00") == "2027-01-02T03:04:05+00:00"
    for bad in ("2027-01-02T03:04:05", "tomorrow", "x" * 41, 5, None):
        with pytest.raises(vol.Invalid):
            utc_time(bad)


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
