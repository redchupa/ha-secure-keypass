"""Device registry (M2): connected browsers bound to Home Assistant refresh tokens.

Registering names the browser behind the request's refresh token; revoking
deletes that refresh token so Home Assistant stops accepting the browser.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import quote

from aiohttp import WSMsgType
from aiohttp.test_utils import TestClient
from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    RefreshToken,
    User,
)
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket

from custom_components.ha_secure_keypass import devices as devices_module
from custom_components.ha_secure_keypass.const import (
    API_BASE,
    DEVICE_NAME_MAX_LENGTH,
    DOMAIN,
    EVENT_DEVICE_REGISTERED,
    EVENT_DEVICE_REVOKED,
)

from .conftest import fixture_bytes, sha256_hex

type ClientFactory = Callable[..., Awaitable[TestClient]]
type WsFactory = Callable[..., Awaitable[MockHAClientWebSocket]]

EXTENSION_CLIENT_ID = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/"


class Ws:
    """Numbers messages and returns the matching response."""

    def __init__(self, socket: MockHAClientWebSocket) -> None:
        self.socket = socket
        self.next_id = 1

    async def call(self, command: str, **payload: Any) -> dict[str, Any]:
        msg_id = self.next_id
        self.next_id += 1
        await self.socket.send_json(
            {"id": msg_id, "type": f"{DOMAIN}/{command}", **payload}
        )
        while True:
            response = await self.socket.receive_json()
            if response.get("id") == msg_id and response.get("type") == "result":
                return response


class Browser:
    """A browser signed in with its own refresh token."""

    def __init__(self, refresh: RefreshToken, access: str, http: TestClient) -> None:
        self.refresh = refresh
        self.access = access
        self.http = http

    async def register(
        self,
        name: str | None = "Work laptop",
        *,
        client: str = "extension",
        version: str | None = "0.1.0",
    ) -> Any:
        headers = {"X-HASKP-Client": client}
        if name is not None:
            headers["X-HASKP-Device-Name"] = quote(name)
        if version is not None:
            headers["X-HASKP-Client-Version"] = version
        return await self.http.post(f"{API_BASE}/devices", headers=headers)


@pytest.fixture
async def make_browser(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> Callable[..., Awaitable[Browser]]:
    """Factory: a fresh OAuth-style refresh token + HTTP client for a user."""

    async def factory(
        user: User | None = None, token_type: str | None = None
    ) -> Browser:
        owner = user or hass_admin_user
        if token_type == TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN:
            refresh = await hass.auth.async_create_refresh_token(
                owner,
                client_name="Pasted token",
                token_type=token_type,
            )
        else:
            refresh = await hass.auth.async_create_refresh_token(
                owner, EXTENSION_CLIENT_ID
            )
        access = hass.auth.async_create_access_token(refresh)
        return Browser(refresh, access, await hass_client(access))

    return factory


@pytest.fixture
async def ws(setup_entry: MockConfigEntry, hass_ws_client: WsFactory) -> Ws:
    """Owner WebSocket (the panel's token, not a registered browser)."""
    return Ws(await hass_ws_client())


@pytest.fixture
async def other_ws(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WsFactory,
    hass_read_only_access_token: str,
) -> Ws:
    """WebSocket of a second, non-admin user."""
    return Ws(await hass_ws_client(hass, hass_read_only_access_token))


async def test_register_creates_then_updates(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """201 on first registration, 200 when the same token registers again."""
    browser = await make_browser()
    response = await browser.register("Work laptop")
    assert response.status == 201
    body = await response.json()
    assert set(body) == {
        "device_id",
        "name",
        "client",
        "client_version",
        "created_at",
        "last_used_at",
        "current",
    }
    assert body["name"] == "Work laptop"
    assert body["client"] == "extension"
    assert body["client_version"] == "0.1.0"
    assert body["current"] is True
    assert body["last_used_at"] is not None

    response = await browser.register("  Home   desktop ", version="0.1.1")
    assert response.status == 200
    again = await response.json()
    assert again["device_id"] == body["device_id"]
    assert again["name"] == "Home desktop"
    assert again["client_version"] == "0.1.1"

    stored = setup_entry.runtime_data.manager.index.devices
    assert list(stored) == [body["device_id"]]
    assert stored[body["device_id"]].refresh_token_id == browser.refresh.id


async def test_register_names_in_any_language(
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """Names are percent-encoded UTF-8."""
    browser = await make_browser()
    response = await browser.register("회사 노트북 💻")
    assert response.status == 201
    assert (await response.json())["name"] == "회사 노트북 💻"


@pytest.mark.parametrize(
    ("name", "version"),
    [
        (None, "0.1.0"),
        ("", "0.1.0"),
        ("   ", "0.1.0"),
        ("x" * (DEVICE_NAME_MAX_LENGTH + 1), "0.1.0"),
        ("bad\u0007name", "0.1.0"),
        ("Laptop", "1.0 beta"),
        ("Laptop", "x" * 40),
    ],
)
async def test_register_rejects_bad_input(
    make_browser: Callable[..., Awaitable[Browser]],
    name: str | None,
    version: str | None,
) -> None:
    """Missing, empty, long or control-character names and odd versions fail."""
    browser = await make_browser()
    response = await browser.register(name, version=version)
    assert response.status == 400
    assert (await response.json())["code"] == "invalid_request"


async def test_register_rejects_broken_percent_encoding(
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """Invalid UTF-8 in the name header is refused."""
    browser = await make_browser()
    response = await browser.http.post(
        f"{API_BASE}/devices", headers={"X-HASKP-Device-Name": "%ff%fe"}
    )
    assert response.status == 400


async def test_register_requires_authentication(
    setup_entry: MockConfigEntry, hass_client_no_auth: ClientFactory
) -> None:
    """No token, no device."""
    client = await hass_client_no_auth()
    response = await client.post(
        f"{API_BASE}/devices", headers={"X-HASKP-Device-Name": "x"}
    )
    assert response.status == 401


async def test_long_lived_token_can_register(
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """The pasted long-lived token fallback (PLAN.md §4.9) registers too."""
    browser = await make_browser(token_type=TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN)
    response = await browser.register("Pasted token browser")
    assert response.status == 201


async def test_registration_event_has_no_name(
    hass: HomeAssistant, make_browser: Callable[..., Awaitable[Browser]]
) -> None:
    """I6: the bus event carries ids only."""
    events: list[dict[str, Any]] = []
    hass.bus.async_listen(EVENT_DEVICE_REGISTERED, lambda e: events.append(e.data))
    browser = await make_browser()
    body = await (await browser.register("Secret-ish name")).json()
    await hass.async_block_till_done()
    assert events == [
        {
            "device_id": body["device_id"],
            "user_id": browser.refresh.user.id,
            "client": "extension",
        }
    ]
    # Registering the same token again is an update, not a new device.
    await browser.register("Secret-ish name 2")
    await hass.async_block_till_done()
    assert len(events) == 1


async def test_list_marks_current_and_hides_tokens(
    hass: HomeAssistant,
    make_browser: Callable[..., Awaitable[Browser]],
    hass_ws_client: WsFactory,
    ws: Ws,
) -> None:
    """devices/list never shows token ids; `current` is the caller's own device."""
    first = await make_browser()
    second = await make_browser()
    a = await (await first.register("First")).json()
    b = await (await second.register("Second")).json()

    response = await ws.call("devices/list")
    assert response["success"]
    listed = response["result"]["devices"]
    assert [d["device_id"] for d in listed] == [a["device_id"], b["device_id"]]
    assert all(d["current"] is False for d in listed)
    text = str(listed)
    assert first.refresh.id not in text
    assert first.refresh.token not in text
    assert "refresh_token" not in text

    own = Ws(await hass_ws_client(hass, first.access))
    listed = (await own.call("devices/list"))["result"]["devices"]
    assert {d["device_id"]: d["current"] for d in listed} == {
        a["device_id"]: True,
        b["device_id"]: False,
    }


async def test_users_only_see_their_own_devices(
    hass: HomeAssistant,
    make_browser: Callable[..., Awaitable[Browser]],
    hass_read_only_user: User,
    other_ws: Ws,
    ws: Ws,
) -> None:
    """Another user cannot list, rename or revoke my browsers."""
    mine = await make_browser()
    device = await (await mine.register("Mine")).json()
    theirs = await make_browser(hass_read_only_user)
    await theirs.register("Theirs")

    other = other_ws
    listed = (await other.call("devices/list"))["result"]["devices"]
    assert [d["name"] for d in listed] == ["Theirs"]

    rename = await other.call(
        "devices/rename", device_id=device["device_id"], name="Hacked"
    )
    assert not rename["success"]
    assert rename["error"]["code"] == "not_found"
    revoke = await other.call("devices/revoke", device_id=device["device_id"])
    assert not revoke["success"]
    assert revoke["error"]["code"] == "not_found"
    assert hass.auth.async_get_refresh_token(mine.refresh.id) is not None

    listed = (await ws.call("devices/list"))["result"]["devices"]
    assert [d["name"] for d in listed] == ["Mine"]


async def test_rename(make_browser: Callable[..., Awaitable[Browser]], ws: Ws) -> None:
    """The owner can rename; names are validated like at registration."""
    browser = await make_browser()
    device = await (await browser.register("Old")).json()
    response = await ws.call(
        "devices/rename", device_id=device["device_id"], name="New"
    )
    assert response["success"]
    assert response["result"]["name"] == "New"

    bad = await ws.call("devices/rename", device_id=device["device_id"], name=" ")
    assert not bad["success"]
    assert bad["error"]["code"] == "invalid_request"
    missing = await ws.call("devices/rename", device_id="0" * 32, name="x")
    assert missing["error"]["code"] == "not_found"
    malformed = await ws.call("devices/rename", device_id="../etc", name="x")
    assert not malformed["success"]


async def test_register_tells_the_users_panels(
    hass_ws_client: WsFactory,
    make_browser: Callable[..., Awaitable[Browser]],
    ws: Ws,
) -> None:
    """M11: a new browser sends ``device_added`` (id only) to the user's
    subscriptions, for the first-run guide's "Connected"; re-registering the
    same browser does not."""
    watcher = Ws(await hass_ws_client())
    assert (await watcher.call("subscribe"))["success"]
    assert (await watcher.socket.receive_json())["event"]["event"] == "lock_state"
    browser = await make_browser()
    device = await (await browser.register("Work laptop")).json()
    event = await watcher.socket.receive_json()
    assert event["event"] == {"event": "device_added", "device_id": device["device_id"]}
    assert "Work laptop" not in str(event)

    await browser.register("Work laptop")
    await ws.call("devices/list")  # a round trip: any event would come first
    assert (await ws.call("devices/list"))["success"]
    with pytest.raises(TimeoutError):
        await watcher.socket.receive_json(timeout=0.2)


async def test_revoke_deletes_the_refresh_token(
    hass: HomeAssistant,
    hass_ws_client: WsFactory,
    make_browser: Callable[..., Awaitable[Browser]],
    ws: Ws,
) -> None:
    """Revoking signs the browser out: its token stops working at once."""
    browser = await make_browser()
    device = await (await browser.register("Lost laptop")).json()
    assert (await browser.http.get(f"{API_BASE}/vaults")).status == 200

    watcher = Ws(await hass_ws_client())
    assert (await watcher.call("subscribe"))["success"]
    assert (await watcher.socket.receive_json())["event"]["event"] == "lock_state"
    bus_events: list[dict[str, Any]] = []
    hass.bus.async_listen(EVENT_DEVICE_REVOKED, lambda e: bus_events.append(e.data))

    response = await ws.call("devices/revoke", device_id=device["device_id"])
    assert response["success"]
    assert response["result"] == {"device_id": device["device_id"]}
    assert hass.auth.async_get_refresh_token(browser.refresh.id) is None
    assert (await browser.http.get(f"{API_BASE}/vaults")).status == 401
    assert (await ws.call("devices/list"))["result"]["devices"] == []

    event = await watcher.socket.receive_json()
    assert event["type"] == "event"
    assert event["event"] == {
        "event": "device_revoked",
        "device_id": device["device_id"],
    }
    await hass.async_block_till_done()
    assert bus_events == [
        {"device_id": device["device_id"], "user_id": browser.refresh.user.id}
    ]

    again = await ws.call("devices/revoke", device_id=device["device_id"])
    assert again["error"]["code"] == "not_found"


# The server-side socket closed by the revocation leaves aiohttp's heartbeat
# timer behind in the test harness.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_revoked_browser_hears_the_event_before_its_socket_closes(
    hass: HomeAssistant,
    hass_ws_client: WsFactory,
    make_browser: Callable[..., Awaitable[Browser]],
    ws: Ws,
) -> None:
    """The browser's own subscription gets ``device_revoked``, then the close.

    Home Assistant closes the sockets of a deleted refresh token and drops
    the messages still queued for them. Deleting the token first left the
    browser unaware, with its vault still open (real Chrome check 15).
    """
    browser = await make_browser()
    device = await (await browser.register("Lost laptop")).json()
    own = Ws(await hass_ws_client(hass, browser.access))
    assert (await own.call("subscribe"))["success"]
    assert (await own.socket.receive_json())["event"]["event"] == "lock_state"

    response = await ws.call("devices/revoke", device_id=device["device_id"])
    assert response["success"]
    assert hass.auth.async_get_refresh_token(browser.refresh.id) is None

    message = await own.socket.receive()
    assert message.type == WSMsgType.TEXT
    assert message.json()["event"] == {
        "event": "device_revoked",
        "device_id": device["device_id"],
    }
    closing = await own.socket.receive()
    assert closing.type in (WSMsgType.CLOSE, WSMsgType.CLOSING, WSMsgType.CLOSED)


# The server-side socket closed by the revocation leaves aiohttp's heartbeat
# timer behind in the test harness.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_revoking_own_device(
    hass: HomeAssistant,
    hass_ws_client: WsFactory,
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """A browser may revoke itself; the token is gone afterwards.

    Home Assistant closes the socket of a revoked token. 2026.11+ lets the
    command answer first; older versions may close before the answer.
    """
    browser = await make_browser()
    device = await (await browser.register("Self")).json()
    socket = await hass_ws_client(hass, browser.access)
    await socket.send_json(
        {"id": 1, "type": f"{DOMAIN}/devices/revoke", "device_id": device["device_id"]}
    )
    message = await socket.receive()
    if message.type == WSMsgType.TEXT:
        assert message.json()["success"]
    await socket.close()
    # The token goes after the `device_revoked` grace, in the command's task.
    await hass.async_block_till_done(wait_background_tasks=True)
    assert hass.auth.async_get_refresh_token(browser.refresh.id) is None


async def test_devices_without_token_are_pruned(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    make_browser: Callable[..., Awaitable[Browser]],
    ws: Ws,
) -> None:
    """Logging out in the extension (token revoked) removes the device."""
    browser = await make_browser()
    await browser.register("Logged out")
    hass.auth.async_remove_refresh_token(browser.refresh)
    assert (await ws.call("devices/list"))["result"]["devices"] == []
    assert setup_entry.runtime_data.manager.index.devices == {}


async def test_device_quota(
    make_browser: Callable[..., Awaitable[Browser]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A user cannot register unlimited devices."""
    monkeypatch.setattr(devices_module, "MAX_DEVICES_PER_USER", 2)
    for name in ("One", "Two"):
        assert (await (await make_browser()).register(name)).status == 201
    response = await (await make_browser()).register("Three")
    assert response.status == 403
    assert (await response.json()) == {"code": "quota_exceeded", "max_devices": 2}


async def test_uploads_record_the_device(
    setup_entry: MockConfigEntry, make_browser: Callable[..., Awaitable[Browser]]
) -> None:
    """`updated_by.device_id` names the registered browser that uploaded."""
    browser = await make_browser()
    device = await (await browser.register("Uploader")).json()
    data = fixture_bytes()
    response = await browser.http.post(
        f"{API_BASE}/vaults",
        data=data,
        headers={
            "X-HASKP-Label": "Vault",
            "X-HASKP-SHA256": sha256_hex(data),
            "X-HASKP-Client": "extension",
        },
    )
    record = await response.json()
    assert record["updated_by"] == {
        "client": "extension",
        "device_id": device["device_id"],
    }
    response = await browser.http.put(
        f"{API_BASE}/vaults/{record['vault_id']}/blob",
        data=data,
        headers={"If-Match": '"1"', "X-HASKP-Client": "extension"},
    )
    assert (await response.json())["updated_by"]["device_id"] == device["device_id"]


async def test_devices_survive_a_reload(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    make_browser: Callable[..., Awaitable[Browser]],
) -> None:
    """Records are stored in the private index."""
    browser = await make_browser()
    device = await (await browser.register("Persistent")).json()
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    stored = setup_entry.runtime_data.manager.index.devices
    assert stored[device["device_id"]].name == "Persistent"


async def test_info_announces_devices(
    setup_entry: MockConfigEntry, hass_client: ClientFactory
) -> None:
    """Clients can feature-detect the registry."""
    client = await hass_client()
    info = await (await client.get(f"{API_BASE}/info")).json()
    assert info["features"]["devices"] is True
