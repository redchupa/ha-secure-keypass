"""M5 on the server: panel quick-unlock bundles, repair issues, ``lock_all``.

Quick unlock (PLAN.md §4.10): the server keeps opaque bundles sealed in the
browser and drops them when the master key changes (``credentials_epoch``)
or the vault is deleted. Repairs carry counts only (I6). ``lock_all`` is an
admin service that reaches every user's open clients.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
import logging
from pathlib import Path
from typing import Any
from urllib.parse import quote

from aiohttp.test_utils import TestClient
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import issue_registry as ir
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket

from custom_components.ha_secure_keypass import issues, panel
from custom_components.ha_secure_keypass.const import (
    API_BASE,
    DOMAIN,
    MAX_QUICK_UNLOCK_PER_VAULT,
    NAME,
)

from .conftest import fixture_bytes, sha256_hex

type WsFactory = Callable[..., Awaitable[MockHAClientWebSocket]]
type ClientFactory = Callable[..., Awaitable[TestClient]]

VAULT = fixture_bytes("kdbx4-chacha20-argon2id.kdbx")
CREDENTIAL = "Q" * 22
PRF_SALT = "A" * 43 + "="
# Opaque to the server: what the frame sends is base64 of a sealed bundle.
BUNDLE = "eyJ2IjoxLCJraW5kIjoicHJmIn0="
# Home Assistant core logs each WebSocket message here at debug level.
WS_TRANSCRIPT_LOGGER = "homeassistant.components.websocket_api.http.connection"


class Ws:
    """Numbers messages and reads replies."""

    def __init__(self, socket: MockHAClientWebSocket) -> None:
        self.socket = socket
        self.next_id = 1

    async def call(self, command: str, **payload: Any) -> dict[str, Any]:
        msg_id = self.next_id
        self.next_id += 1
        await self.socket.send_json(
            {"id": msg_id, "type": f"{DOMAIN}/{command}", **payload}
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
        data=VAULT,
        headers={"X-HASKP-Label": quote(label), "X-HASKP-SHA256": sha256_hex(VAULT)},
    )
    assert response.status == 201
    return (await response.json())["vault_id"]


async def put_blob(
    http: TestClient, vault_id: str, base: int, *, new_key: bool = False
) -> None:
    """Upload a new revision, optionally flagged as a new master key."""
    headers = {"If-Match": f'"{base}"'}
    if new_key:
        headers["X-HASKP-Credentials-Changed"] = "1"
    response = await http.put(
        f"{API_BASE}/vaults/{vault_id}/blob", data=VAULT, headers=headers
    )
    assert response.status == 200


def passkey(vault_id: str, **overrides: Any) -> dict[str, Any]:
    """A ``quick_unlock/put`` payload."""
    return {
        "vault_id": vault_id,
        "credential_id": CREDENTIAL,
        "label": "Laptop",
        "prf_salt": PRF_SALT,
        "epoch": 0,
        "bundle": BUNDLE,
        **overrides,
    }


# ---------------------------------------------------------------- quick unlock


async def test_quick_unlock_round_trip(ws: Ws, http: TestClient) -> None:
    """Put, list and delete a bundle; the reply never names the user."""
    vault_id = await create_vault(http)
    put = await ws.call("quick_unlock/put", **passkey(vault_id, label="  My   laptop "))
    assert put["success"], put
    assert put["result"] == {
        "vault_id": vault_id,
        "credential_id": CREDENTIAL,
        "label": "My laptop",
        "prf_salt": PRF_SALT,
        "epoch": 0,
        "bundle": BUNDLE,
        "created_at": put["result"]["created_at"],
    }
    listing = await ws.call("quick_unlock/list", vault_id=vault_id)
    assert listing["result"]["passkeys"] == [put["result"]]
    assert (await ws.call("quick_unlock/list"))["result"]["passkeys"] == [put["result"]]

    # Same credential again replaces the bundle.
    again = await ws.call("quick_unlock/put", **passkey(vault_id, bundle="QUJDRA=="))
    assert again["success"]
    listing = await ws.call("quick_unlock/list", vault_id=vault_id)
    assert [p["bundle"] for p in listing["result"]["passkeys"]] == ["QUJDRA=="]

    deleted = await ws.call(
        "quick_unlock/delete", vault_id=vault_id, credential_id=CREDENTIAL
    )
    assert deleted["success"]
    assert (await ws.call("quick_unlock/list"))["result"]["passkeys"] == []
    # Deleting again is not an error.
    again = await ws.call(
        "quick_unlock/delete", vault_id=vault_id, credential_id=CREDENTIAL
    )
    assert again["success"]


async def test_quick_unlock_is_per_user(ws: Ws, other_ws: Ws, http: TestClient) -> None:
    """Another user can neither store bundles for my vault nor see mine."""
    vault_id = await create_vault(http)
    assert (await ws.call("quick_unlock/put", **passkey(vault_id)))["success"]
    refused = await other_ws.call("quick_unlock/put", **passkey(vault_id))
    assert refused["error"]["code"] == "forbidden"
    listing = await other_ws.call("quick_unlock/list", vault_id=vault_id)
    assert listing["error"]["code"] == "forbidden"
    assert (await other_ws.call("quick_unlock/list"))["result"]["passkeys"] == []


async def test_new_master_key_drops_bundles(
    ws: Ws, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """M5 acceptance (server side): a credentials-changed upload voids bundles."""
    vault_id = await create_vault(http)
    assert (await ws.call("quick_unlock/put", **passkey(vault_id)))["success"]

    # An ordinary save keeps them.
    await put_blob(http, vault_id, 1)
    assert len((await ws.call("quick_unlock/list"))["result"]["passkeys"]) == 1

    await put_blob(http, vault_id, 2, new_key=True)
    assert (await ws.call("quick_unlock/list"))["result"]["passkeys"] == []
    assert setup_entry.runtime_data.manager.index.quick_unlock == []
    vault = (await ws.call("vaults/list"))["result"]["vaults"][0]
    assert vault["credentials_epoch"] == 1

    # A bundle sealed under the old key is refused; the new epoch is accepted.
    stale = await ws.call("quick_unlock/put", **passkey(vault_id, epoch=0))
    assert stale["error"]["code"] == "stale_epoch"
    fresh = await ws.call("quick_unlock/put", **passkey(vault_id, epoch=1))
    assert fresh["success"]


async def test_deleting_the_vault_drops_bundles(
    ws: Ws, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """The bundles go with the vault."""
    vault_id = await create_vault(http)
    assert (await ws.call("quick_unlock/put", **passkey(vault_id)))["success"]
    assert (await ws.call("vaults/delete", vault_id=vault_id))["success"]
    assert setup_entry.runtime_data.manager.index.quick_unlock == []


async def test_quick_unlock_limit(ws: Ws, http: TestClient) -> None:
    """At most ten passkeys per user and vault."""
    vault_id = await create_vault(http)
    for number in range(MAX_QUICK_UNLOCK_PER_VAULT):
        reply = await ws.call(
            "quick_unlock/put",
            **passkey(vault_id, credential_id=f"{'K' * 20}{number:02d}"),
        )
        assert reply["success"], reply
    over = await ws.call("quick_unlock/put", **passkey(vault_id))
    assert over["error"]["code"] == "quota_exceeded"


@pytest.mark.parametrize(
    "overrides",
    [
        {"credential_id": "short"},
        {"credential_id": "has spaces in it!!"},
        {"prf_salt": "A" * 44},
        {"prf_salt": "not base64 at all ="},
        {"bundle": "x" * 3000},
        {"bundle": "<script>"},
        {"epoch": -1},
        {"label": ""},
        {"label": "x" * 65},
        {"label": "bad\u0000label"},
        {"prf_output": PRF_SALT},
        {"password_hash": PRF_SALT},
    ],
)
async def test_quick_unlock_rejects_bad_payloads(
    ws: Ws, http: TestClient, overrides: dict[str, Any]
) -> None:
    """Strict shapes: no PRF output or key material can be smuggled in."""
    vault_id = await create_vault(http)
    reply = await ws.call("quick_unlock/put", **passkey(vault_id, **overrides))
    assert not reply["success"]
    assert reply["error"]["code"] in ("invalid_format", "invalid_request")


async def test_quick_unlock_bundles_are_not_logged(
    ws: Ws, http: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    """I6: bundles, salts and passkey names stay out of the log, even at debug.

    Home Assistant's own WebSocket transcript is the one exception: at debug
    level it echoes every message both ways, whatever the integration
    (SECURITY.md, known limits). It is on when pytest runs with ``-v``.
    """
    caplog.set_level(logging.DEBUG)
    vault_id = await create_vault(http)
    label = "label-should-not-be-logged"
    assert (await ws.call("quick_unlock/put", **passkey(vault_id, label=label)))[
        "success"
    ]
    assert (await ws.call("quick_unlock/list"))["success"]
    await put_blob(http, vault_id, 1, new_key=True)
    messages = [
        record.getMessage()
        for record in caplog.records
        if not record.name.startswith("pytest_homeassistant_custom_component")
        and record.name != WS_TRANSCRIPT_LOGGER
    ]
    assert messages, "expected some log output at debug level"
    for message in messages:
        for secret in (BUNDLE, PRF_SALT, label):
            assert secret not in message


async def test_quick_unlock_survives_a_restart(
    hass: HomeAssistant, ws: Ws, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """Bundles are kept in the index file."""
    vault_id = await create_vault(http)
    assert (await ws.call("quick_unlock/put", **passkey(vault_id)))["success"]
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    index = setup_entry.runtime_data.manager.index
    await index.async_load()
    assert [record.credential_id for record in index.quick_unlock] == [CREDENTIAL]


# ---------------------------------------------------------------- repairs


def _issue(hass: HomeAssistant, issue_id: str) -> ir.IssueEntry | None:
    return ir.async_get(hass).async_get_issue(DOMAIN, issue_id)


async def test_weak_kdf_issue_counts_only(
    hass: HomeAssistant, http: TestClient, ws: Ws
) -> None:
    """The fixture vault (1 MiB Argon2) raises weak_kdf with a count, no names."""
    assert _issue(hass, issues.ISSUE_WEAK_KDF) is None
    vault_id = await create_vault(http, "Secret family vault")
    await hass.async_block_till_done()
    issue = _issue(hass, issues.ISSUE_WEAK_KDF)
    assert issue is not None
    assert issue.translation_placeholders == {"count": "1"}
    assert "Secret family vault" not in repr(issue)
    assert vault_id not in repr(issue)

    assert (await ws.call("vaults/delete", vault_id=vault_id))["success"]
    await hass.async_block_till_done()
    assert _issue(hass, issues.ISSUE_WEAK_KDF) is None


def test_weak_kdf_rules() -> None:
    """Argon2 below 16 MiB or 2 iterations and AES-KDF below a million rounds."""
    strong = {"kdf": "argon2id", "kdf_memory": 64 * 1024 * 1024, "kdf_iterations": 3}
    assert not issues.is_weak_kdf(strong)
    assert issues.is_weak_kdf({**strong, "kdf_memory": 1024 * 1024})
    assert issues.is_weak_kdf({**strong, "kdf_iterations": 1})
    assert not issues.is_weak_kdf({"kdf": "aes-kdf", "kdf_iterations": 5_000_000})
    assert issues.is_weak_kdf({"kdf": "aes-kdf", "kdf_iterations": 6000})
    assert issues.is_weak_kdf({"kdf": "aes-kdf", "kdf_iterations": None})
    assert not issues.is_weak_kdf({"kdf": "unknown"})


async def test_storage_near_limit_issue(
    hass: HomeAssistant, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """Vaults over 80% of the size limit are counted."""
    vault_id = await create_vault(http)
    data = setup_entry.runtime_data
    assert _issue(hass, issues.ISSUE_STORAGE_NEAR_LIMIT) is None
    data.manager.index.vaults[vault_id].size = data.manager.limits.max_vault_bytes - 1
    issues.async_update_issues(hass, data)
    issue = _issue(hass, issues.ISSUE_STORAGE_NEAR_LIMIT)
    assert issue is not None
    assert issue.translation_placeholders == {"count": "1", "limit_mb": "32"}


async def test_insecure_connection_issue_follows_the_urls(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """Raised without an HTTPS address, cleared when one is configured."""
    issue = _issue(hass, issues.ISSUE_INSECURE_CONNECTION)
    assert issue is not None
    assert issue.severity == ir.IssueSeverity.WARNING
    await hass.config.async_update(external_url="https://vault.example.com")
    await hass.async_block_till_done()
    assert _issue(hass, issues.ISSUE_INSECURE_CONNECTION) is None
    await hass.config.async_update(external_url="http://vault.example.com")
    await hass.async_block_till_done()
    assert _issue(hass, issues.ISSUE_INSECURE_CONNECTION) is not None


async def test_frontend_missing_issue(
    hass: HomeAssistant, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An install without the built panel files raises an error issue."""
    empty = tmp_path / "no-frontend"
    empty.mkdir()
    monkeypatch.setattr(panel, "FRONTEND_DIR", empty)
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    issue = _issue(hass, issues.ISSUE_FRONTEND_MISSING)
    assert issue is not None
    assert issue.severity == ir.IssueSeverity.ERROR


async def test_unload_clears_issues(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """No stale issues after the entry is unloaded."""
    assert _issue(hass, issues.ISSUE_INSECURE_CONNECTION) is not None
    assert _issue(hass, issues.ISSUE_FRONTEND_MISSING) is None
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    for issue_id in issues.ALL_ISSUES:
        assert _issue(hass, issue_id) is None


# ---------------------------------------------------------------- lock_all


async def subscribe(ws: Ws) -> int:
    """Subscribe; returns the "lock all" count the first event carries."""
    assert (await ws.call("subscribe"))["success"]
    first = await ws.socket.receive_json()
    assert first["type"] == "event"
    assert first["event"]["event"] == "lock_state"
    assert set(first["event"]) == {"event", "lock_seq"}
    return first["event"]["lock_seq"]


async def listed_lock_seq(http: TestClient) -> int:
    """The count in the vault list (what the extension reads when it unlocks)."""
    response = await http.get(f"{API_BASE}/vaults")
    assert response.status == 200
    return (await response.json())["lock_seq"]


async def test_lock_all_service_reaches_every_user(
    hass: HomeAssistant, ws: Ws, other_ws: Ws
) -> None:
    """The admin service locks the open clients of all users."""
    assert await subscribe(ws) == 0
    assert await subscribe(other_ws) == 0
    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)
    for client in (ws, other_ws):
        event = await client.socket.receive_json()
        assert event["event"] == {"event": "lock_requested", "lock_seq": 1}


async def test_lock_all_missed_while_away_shows_on_return(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_ws_client: WsFactory,
    http: TestClient,
) -> None:
    """A client that was not connected sees the count move when it is back."""
    away = Ws(await hass_ws_client())
    assert await subscribe(away) == 0
    assert await listed_lock_seq(http) == 0
    await away.socket.close()
    await hass.async_block_till_done()

    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)

    back = Ws(await hass_ws_client())
    assert await subscribe(back) == 1
    assert await listed_lock_seq(http) == 1


async def test_own_lock_all_counts_for_that_user_only(
    hass: HomeAssistant,
    ws: Ws,
    hass_ws_client: WsFactory,
    hass_read_only_access_token: str,
) -> None:
    """The WebSocket command counts for its user, the service for everyone."""
    other = Ws(await hass_ws_client(hass, hass_read_only_access_token))
    assert (await ws.call("lock_all"))["success"]
    assert await subscribe(ws) == 1
    assert await subscribe(other) == 0

    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)
    mine = await ws.socket.receive_json()
    theirs = await other.socket.receive_json()
    assert mine["event"] == {"event": "lock_requested", "lock_seq": 2}
    assert theirs["event"] == {"event": "lock_requested", "lock_seq": 1}


async def test_lock_count_survives_a_restart(
    hass: HomeAssistant,
    ws: Ws,
    setup_entry: MockConfigEntry,
    hass_ws_client: WsFactory,
) -> None:
    """The count is kept in the index file: a restart does not reset it."""
    assert (await ws.call("lock_all"))["success"]
    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)
    await hass.async_block_till_done()
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert await subscribe(Ws(await hass_ws_client())) == 2


async def test_lock_all_service_is_admin_only(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_read_only_user: Any
) -> None:
    """A non-admin user cannot call it; automations (no user) can."""
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN,
            "lock_all",
            {},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )
    await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)


async def test_lock_all_service_needs_the_entry(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """A clear error while the integration is unloaded."""
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(DOMAIN, "lock_all", {}, blocking=True)
