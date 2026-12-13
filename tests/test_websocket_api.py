"""WebSocket commands: listing, metadata, backups, preferences and events."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import json
from pathlib import Path
from typing import Any
from urllib.parse import quote

from aiohttp.test_utils import TestClient
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket

from custom_components.ha_secure_keypass.appearance import unreadable_pairs
from custom_components.ha_secure_keypass.const import API_BASE, DOMAIN
from custom_components.ha_secure_keypass.index_store import (
    DEFAULT_GENERATOR_PREFS,
    DEFAULT_PREFS,
)

from .conftest import fixture_bytes, sha256_hex

type WsFactory = Callable[..., Awaitable[MockHAClientWebSocket]]
type ClientFactory = Callable[..., Awaitable[TestClient]]

VAULT_A = fixture_bytes("kdbx4-chacha20-argon2id.kdbx")
VAULT_B = fixture_bytes("kdbx4-aes-argon2d.kdbx")


class Ws:
    """Tiny helper that numbers messages."""

    def __init__(self, socket: MockHAClientWebSocket) -> None:
        self.socket = socket
        self.next_id = 1

    async def call(self, command: str, **payload: Any) -> dict[str, Any]:
        msg_id = self.next_id
        self.next_id += 1
        await self.socket.send_json(
            {"id": msg_id, "type": f"ha_secure_keypass/{command}", **payload}
        )
        response = await self.socket.receive_json()
        assert response["id"] == msg_id
        return response


@pytest.fixture
async def http(setup_entry: MockConfigEntry, hass_client: ClientFactory) -> TestClient:
    """HTTP client of the owner."""
    return await hass_client()


@pytest.fixture
async def ws(setup_entry: MockConfigEntry, hass_ws_client: WsFactory) -> Ws:
    """WebSocket client of the owner."""
    return Ws(await hass_ws_client())


@pytest.fixture
async def other_ws(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WsFactory,
    hass_read_only_access_token: str,
) -> Ws:
    """WebSocket client of a second, non-admin user."""
    return Ws(await hass_ws_client(hass, hass_read_only_access_token))


async def create_vault(http: TestClient, label: str = "Personal") -> str:
    """Create a vault over HTTP and return its id."""
    response = await http.post(
        f"{API_BASE}/vaults",
        data=VAULT_A,
        headers={"X-HASKP-Label": quote(label), "X-HASKP-SHA256": sha256_hex(VAULT_A)},
    )
    assert response.status == 201
    return (await response.json())["vault_id"]


async def put_blob(http: TestClient, vault_id: str, data: bytes, base: int) -> None:
    """Upload a new revision."""
    response = await http.put(
        f"{API_BASE}/vaults/{vault_id}/blob",
        data=data,
        headers={"If-Match": f'"{base}"'},
    )
    assert response.status == 200


async def test_info_and_list(ws: Ws, http: TestClient) -> None:
    """Info and listing work over WebSocket."""
    info = await ws.call("info")
    assert info["success"]
    assert info["result"]["api_version"] == 1

    vault_id = await create_vault(http)
    listing = await ws.call("vaults/list")
    assert [v["vault_id"] for v in listing["result"]["vaults"]] == [vault_id]


async def test_update_metadata(ws: Ws, http: TestClient) -> None:
    """Label, color and icon can be changed and cleared by the owner."""
    vault_id = await create_vault(http)
    result = await ws.call(
        "vaults/update",
        vault_id=vault_id,
        label="  Work   vault ",
        color="#03a9f4",
        icon="mdi:briefcase",
    )
    assert result["success"], result
    assert result["result"]["label"] == "Work vault"
    assert result["result"]["color"] == "#03a9f4"
    assert result["result"]["icon"] == "mdi:briefcase"

    cleared = await ws.call("vaults/update", vault_id=vault_id, color=None)
    assert cleared["result"]["color"] is None
    assert cleared["result"]["icon"] == "mdi:briefcase"

    bad = await ws.call("vaults/update", vault_id=vault_id, color="red; x")
    assert not bad["success"]
    assert bad["error"]["code"] == "invalid_request"


async def test_other_user_cannot_touch_vault(
    ws: Ws, other_ws: Ws, http: TestClient
) -> None:
    """Ownership isolation over WebSocket."""
    vault_id = await create_vault(http)
    assert (await other_ws.call("vaults/list"))["result"]["vaults"] == []
    for command, payload in (
        ("vaults/update", {"label": "mine now"}),
        ("vaults/delete", {}),
        ("vaults/backups", {}),
        ("vaults/restore_backup", {"revision": 1, "base_revision": 1}),
    ):
        response = await other_ws.call(command, vault_id=vault_id, **payload)
        assert not response["success"], command
        assert response["error"]["code"] == "forbidden", command


async def test_backups_and_restore(ws: Ws, http: TestClient) -> None:
    """Backups are listed; restoring one makes it the newest revision."""
    vault_id = await create_vault(http)
    await put_blob(http, vault_id, VAULT_B, 1)

    backups = await ws.call("vaults/backups", vault_id=vault_id)
    assert [b["revision"] for b in backups["result"]["backups"]] == [1]

    stale = await ws.call(
        "vaults/restore_backup", vault_id=vault_id, revision=1, base_revision=1
    )
    assert stale["error"]["code"] == "revision_conflict"

    restored = await ws.call(
        "vaults/restore_backup", vault_id=vault_id, revision=1, base_revision=2
    )
    assert restored["success"], restored
    assert restored["result"]["revision"] == 3
    assert restored["result"]["updated_by"]["client"] == "panel"
    download = await http.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert await download.read() == VAULT_A
    # Revision 2 was backed up before the restore replaced it (I8).
    backup = await http.get(f"{API_BASE}/vaults/{vault_id}/backups/2/blob")
    assert await backup.read() == VAULT_B

    # M10: the command line tool names itself; only known clients are taken.
    by_cli = await ws.call(
        "vaults/restore_backup",
        vault_id=vault_id,
        revision=2,
        base_revision=3,
        client="cli",
    )
    assert by_cli["result"]["updated_by"]["client"] == "cli"
    for odd in ("unknown", "someone"):
        refused = await ws.call(
            "vaults/restore_backup",
            vault_id=vault_id,
            revision=1,
            base_revision=4,
            client=odd,
        )
        assert refused["error"]["code"] == "invalid_format", odd


async def test_delete_moves_to_trash(
    ws: Ws, http: TestClient, isolated_config_dir: Any
) -> None:
    """Deleting keeps the files in the trash folder."""
    vault_id = await create_vault(http)
    response = await ws.call("vaults/delete", vault_id=vault_id)
    assert response["success"]
    assert (await ws.call("vaults/list"))["result"]["vaults"] == []
    trash = isolated_config_dir / "ha_secure_keypass" / "trash"
    [trashed] = list(trash.iterdir())
    assert trashed.name.startswith(vault_id)
    assert (trashed / "current.kdbx").read_bytes() == VAULT_A


async def test_prefs(ws: Ws) -> None:
    """Preferences have defaults, are validated and persist."""
    defaults = (await ws.call("prefs/get"))["result"]["prefs"]
    assert defaults == {**DEFAULT_PREFS, "generator": DEFAULT_GENERATOR_PREFS}
    assert defaults["language"] == "auto"
    assert defaults["auto_lock_minutes"] == 15
    assert defaults["table_columns"] == [
        "created",
        "title",
        "url",
        "userName",
        "password",
    ]
    saved = await ws.call("prefs/set", prefs={"language": "ko", "auto_lock_minutes": 5})
    assert saved["success"], saved
    assert saved["result"]["prefs"]["language"] == "ko"
    assert (await ws.call("prefs/get"))["result"]["prefs"]["auto_lock_minutes"] == 5

    for bad in (
        {"language": "xx"},
        {"auto_lock_minutes": 0},
        {"master_password": "nope"},
        {"show_preview": "yes"},
        {"show_preview": 1},
        {"table_columns": []},
        {"table_columns": ["title", "title"]},
        {"table_columns": ["title", "secret"]},
        {"expiring_days": 400},
        {"generator": {"type": "password"}},
        {"generator": {**DEFAULT_GENERATOR_PREFS, "length": 500}},
        {"generator": {**DEFAULT_GENERATOR_PREFS, "extra": 1}},
    ):
        response = await ws.call("prefs/set", prefs=bad)
        assert not response["success"], bad


async def test_m3_prefs_round_trip(ws: Ws) -> None:
    """Columns, display options and generator settings are kept per user."""
    generator = {
        **DEFAULT_GENERATOR_PREFS,
        "type": "passphrase",
        "word_count": 5,
        "separator": "-",
    }
    saved = await ws.call(
        "prefs/set",
        prefs={
            "table_columns": ["title", "userName", "password", "tags"],
            "show_preview": False,
            "hide_usernames": True,
            "clear_search_minutes": 5,
            "expiring_days": -1,
            "generator": generator,
        },
    )
    assert saved["success"], saved
    prefs = (await ws.call("prefs/get"))["result"]["prefs"]
    assert prefs["table_columns"] == ["title", "userName", "password", "tags"]
    assert prefs["show_preview"] is False
    assert prefs["hide_usernames"] is True
    assert prefs["expiring_days"] == -1
    assert prefs["generator"] == generator
    # Other preferences keep their defaults.
    assert prefs["confirm_recycle"] is True


async def test_m11_appearance_prefs(ws: Ws) -> None:
    """Themes and appearance: allowed values only, the server checks again."""
    appearance = {
        "theme": "auto",
        "theme_light": "sakura",
        "theme_dark": "ha",
        "accent": "#ff6600",
        "radius": "round",
        "density": "comfortable",
        "font_scale": 125,
        "list_style": "cards",
        "animations": False,
    }
    saved = await ws.call("prefs/set", prefs=appearance)
    assert saved["success"], saved
    prefs = (await ws.call("prefs/get"))["result"]["prefs"]
    assert {key: prefs[key] for key in appearance} == appearance
    assert (await ws.call("prefs/set", prefs={"accent": ""}))["success"]

    for bad in (
        {"theme": "Midnight"},
        {"theme": "custom"},
        {"theme": 3},
        {"theme_light": "auto"},
        {"theme_dark": None},
        {"accent": "#FFF"},
        {"accent": "#FF6600"},
        {"accent": "red"},
        {"accent": "url(https://example.com/x)"},
        {"accent": "#ff6600; background: red"},
        {"radius": "pill"},
        {"density": "tiny"},
        {"font_scale": 95},
        {"font_scale": 100.5},
        {"font_scale": "100"},
        {"font_scale": True},
        {"list_style": "grid"},
        {"animations": "false"},
        {"animations": 0},
    ):
        response = await ws.call("prefs/set", prefs=bad)
        assert not response["success"], bad
    # Nothing that failed was stored.
    after = (await ws.call("prefs/get"))["result"]["prefs"]
    assert {key: after[key] for key in appearance} == {**appearance, "accent": ""}


def _contrast_fixture() -> list[dict[str, Any]]:
    path = (
        Path(__file__).parent.parent / "packages/core/test/fixtures/theme-contrast.json"
    )
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", _contrast_fixture(), ids=lambda case: case["name"])
def test_theme_contrast_matches_the_panel(case: dict[str, Any]) -> None:
    """The server's contrast rules match the panel's (shared fixture)."""
    found = [list(pair) for pair in unreadable_pairs(case["tokens"])]
    assert found == case["failures"]
    assert (not found) is case["readable"]


async def test_m11_my_themes_prefs(ws: Ws) -> None:
    """Own themes, band style, glass and sidebar: checked again on the server."""
    fixture = {case["name"]: case["tokens"] for case in _contrast_fixture()}
    theme = {"id": "harbour1", "name": "Harbour", "dark": False}
    theme["tokens"] = fixture["paper"]
    look = {
        "custom_themes": [theme],
        "theme": "custom:harbour1",
        "theme_light": "custom:harbour1",
        "theme_dark": "midnight",
        "hero_style": "none",
        "glass": True,
        "sidebar_sections": ["groups", "quick", "tags"],
    }
    saved = await ws.call("prefs/set", prefs=look)
    assert saved["success"], saved
    prefs = (await ws.call("prefs/get"))["result"]["prefs"]
    assert {key: prefs[key] for key in look} == look

    unreadable = {**theme, "tokens": fixture["paper-muted-too-light"]}
    eleven = [{**theme, "id": f"t{i}"} for i in range(11)]
    for bad in (
        {"custom_themes": [unreadable]},
        {"custom_themes": eleven},
        {"custom_themes": [theme, theme]},
        {"custom_themes": [{**theme, "id": "Bad"}]},
        {"custom_themes": [{**theme, "name": ""}]},
        {"custom_themes": [{**theme, "name": " x"}]},
        {"custom_themes": [{**theme, "name": "x" * 41}]},
        {"custom_themes": [{**theme, "name": "a\u202eb"}]},
        {"custom_themes": [{**theme, "dark": "no"}]},
        {"custom_themes": [{**theme, "extra": 1}]},
        {"custom_themes": [{**theme, "tokens": {**theme["tokens"], "text": "#FFF"}}]},
        {"custom_themes": [{**theme, "tokens": {"bg": "#000000"}}]},
        {"theme": "custom:"},
        {"theme": "custom:UPPER"},
        {"theme_dark": "custom:x/../y"},
        {"hero_style": "neon"},
        {"glass": 1},
        {"sidebar_sections": ["tags"]},
        {"sidebar_sections": ["groups", "groups"]},
        {"sidebar_sections": ["groups", "widgets"]},
        {"sidebar_sections": []},
    ):
        response = await ws.call("prefs/set", prefs=bad)
        assert not response["success"], bad
    after = (await ws.call("prefs/get"))["result"]["prefs"]
    assert {key: after[key] for key in look} == look


async def test_prefs_are_per_user(ws: Ws, other_ws: Ws) -> None:
    """One user's preferences do not leak to another."""
    await ws.call("prefs/set", prefs={"language": "ko"})
    other = await other_ws.call("prefs/get")
    assert other["result"]["prefs"]["language"] == "auto"


async def test_subscribe_receives_own_events_only(
    hass: HomeAssistant, ws: Ws, other_ws: Ws, http: TestClient
) -> None:
    """Subscribers get vault, prefs and lock events for their own vaults."""
    subscribed = await ws.call("subscribe")
    assert subscribed["success"]
    other_subscribed = await other_ws.call("subscribe")
    assert other_subscribed["success"]
    # Every subscription starts with the user's "lock all" count.
    for client in (ws, other_ws):
        first = await client.socket.receive_json()
        assert first["event"] == {"event": "lock_state", "lock_seq": 0}

    vault_id = await create_vault(http)
    event = await ws.socket.receive_json()
    assert event["type"] == "event"
    assert event["event"] == {
        "event": "vault_updated",
        "vault_id": vault_id,
        "revision": 1,
        "client": "unknown",
    }

    lock = await ws.call("lock_all")
    assert lock["success"]
    # lock_all only reaches the caller's own clients.
    event = await ws.socket.receive_json()
    assert event["event"] == {"event": "lock_requested", "lock_seq": 1}

    await put_blob(http, vault_id, VAULT_B, 1)
    event = await ws.socket.receive_json()
    assert event["event"]["revision"] == 2

    # The other user saw nothing: their next message is the reply to a call.
    info = await other_ws.call("info")
    assert info["success"]


async def test_subscription_cleanup(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws
) -> None:
    """Closing the socket removes the listener."""
    await ws.call("subscribe")
    hub = setup_entry.runtime_data.hub
    assert hub.subscriber_count() == 1
    await ws.socket.close()
    await hass.async_block_till_done()
    assert hub.subscriber_count() == 0


async def test_subscription_outlives_a_reload(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """Open panels and browsers keep their live events when the entry
    reloads (an options change); "lock all" still reaches them."""
    assert (await ws.call("subscribe"))["success"]
    first = await ws.socket.receive_json()
    assert first["event"] == {"event": "lock_state", "lock_seq": 0}

    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()

    vault_id = await create_vault(http)
    event = await ws.socket.receive_json()
    assert event["event"]["event"] == "vault_updated"
    assert event["event"]["vault_id"] == vault_id
    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)
    event = await ws.socket.receive_json()
    assert event["event"] == {"event": "lock_requested", "lock_seq": 1}
