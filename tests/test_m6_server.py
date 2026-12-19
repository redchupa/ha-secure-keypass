"""M6 on the server: statistics, sensors, services, diagnostics, notices, card.

Statistics (PLAN.md §4.5): the panel computes counts after it opens a vault
and sends them only while the owner publishes them; sensors exist only when
an administrator also turns on statistics sensors (I10). Diagnostics carry
counts and versions (I6). A newly connected browser raises a fixable repair
issue for administrators. The Lovelace card is an extra frontend module.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import timedelta
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any
from urllib.parse import quote

from aiohttp.test_utils import TestClient
from homeassistant.auth.models import RefreshToken, User
from homeassistant.components import frontend
from homeassistant.components.repairs.issue_handler import RepairsFlowManager
from homeassistant.const import EntityCategory
from homeassistant.core import Context, HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import (
    device_registry as dr,
    entity_registry as er,
    issue_registry as ir,
)
from homeassistant.helpers.device_registry import DeviceEntryType
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.components.diagnostics import (
    get_diagnostics_for_config_entry,
)
from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket

from custom_components.ha_secure_keypass import issues
from custom_components.ha_secure_keypass.const import (
    API_BASE,
    CONF_BACKUP_KEEP_DAYS,
    CONF_BACKUP_KEEP_RECENT,
    CONF_STATS_SENSORS,
    DEVICE_MANUFACTURER,
    DEVICE_MODEL_SERVICE,
    DEVICE_MODEL_VAULT,
    DOMAIN,
    NAME,
    STATIC_BASE,
)
from custom_components.ha_secure_keypass.sensor import vault_of_device

from .conftest import fixture_bytes, sha256_hex

MANIFEST = Path(__file__).parents[1] / "custom_components" / DOMAIN / "manifest.json"
MANIFEST_VERSION = json.loads(MANIFEST.read_text(encoding="utf-8"))["version"]

type ClientFactory = Callable[..., Awaitable[TestClient]]
type WsFactory = Callable[..., Awaitable[MockHAClientWebSocket]]

VAULT = fixture_bytes("kdbx4-chacha20-argon2id.kdbx")
EXTENSION_CLIENT_ID = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/"
# What a vault sensor's state may carry besides its value: standard keys only.
SENSOR_ATTRIBUTES = {
    "friendly_name",
    "state_class",
    "unit_of_measurement",
    "device_class",
}
VAULT_SENSOR_KEYS = (
    "entries",
    "weak",
    "reused",
    "expired",
    "next_expiry",
    "last_modified",
    "revision",
    "size",
)


class Ws:
    """Numbers messages and returns the matching result, skipping events."""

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


@pytest.fixture
async def http(setup_entry: MockConfigEntry, hass_client: ClientFactory) -> TestClient:
    """HTTP client of the owner (an administrator)."""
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


async def put_blob(http: TestClient, vault_id: str, base: int) -> None:
    """Upload the next revision."""
    response = await http.put(
        f"{API_BASE}/vaults/{vault_id}/blob",
        data=VAULT,
        headers={"If-Match": f'"{base}"'},
    )
    assert response.status == 200


async def publish(ws: Ws, vault_id: str, on: bool = True) -> dict[str, Any]:
    """The owner's "Publish statistics to Home Assistant" switch."""
    response = await ws.call("vaults/update", vault_id=vault_id, publish_stats=on)
    assert response["success"], response
    return response["result"]


def report(vault_id: str, revision: int = 1, **overrides: Any) -> dict[str, Any]:
    """A ``stats/report`` payload as the panel sends it."""
    return {
        "vault_id": vault_id,
        "revision": revision,
        "entries": 12,
        "weak": 2,
        "reused": 3,
        "expired": 1,
        "next_expiry": "2027-01-02T12:00:00+09:00",
        **overrides,
    }


async def set_options(
    hass: HomeAssistant, entry: MockConfigEntry, **options: Any
) -> None:
    """Change options and reload, as the options flow does."""
    hass.config_entries.async_update_entry(entry, options={**entry.options, **options})
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()


def sensor_id(hass: HomeAssistant, unique_id: str) -> str | None:
    """Entity id of one of the integration's sensors, if registered."""
    return er.async_get(hass).async_get_entity_id("sensor", DOMAIN, unique_id)


def service_device(hass: HomeAssistant, entry: MockConfigEntry) -> dr.DeviceEntry:
    """The integration's own device."""
    registry = dr.async_get(hass)
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        if (DOMAIN, entry.entry_id) in device.identifiers:
            return device
    raise AssertionError("the integration's device is missing")


def vault_devices(
    hass: HomeAssistant, entry: MockConfigEntry
) -> dict[str, dr.DeviceEntry]:
    """Devices of published vaults, by vault id."""
    registry = dr.async_get(hass)
    return {
        vault_id: device
        for device in dr.async_entries_for_config_entry(registry, entry.entry_id)
        if (vault_id := vault_of_device(device)) is not None
    }


async def connect_browser(
    hass: HomeAssistant,
    hass_client: ClientFactory,
    user: User,
    name: str = "Work laptop",
) -> tuple[dict[str, Any], RefreshToken, TestClient]:
    """Sign a browser in with its own refresh token and register it."""
    refresh = await hass.auth.async_create_refresh_token(user, EXTENSION_CLIENT_ID)
    client = await hass_client(hass.auth.async_create_access_token(refresh))
    response = await client.post(
        f"{API_BASE}/devices",
        headers={
            "X-HASKP-Client": "extension",
            "X-HASKP-Device-Name": quote(name),
            "X-HASKP-Client-Version": "0.1.0",
        },
    )
    assert response.status == 201
    return await response.json(), refresh, client


def notice(hass: HomeAssistant, device_id: str) -> ir.IssueEntry | None:
    """The new-browser notice about one device."""
    return ir.async_get(hass).async_get_issue(DOMAIN, issues.device_issue_id(device_id))


async def open_notice(
    hass: HomeAssistant, device_id: str
) -> tuple[RepairsFlowManager, dict[str, Any]]:
    """Open the notice's fix flow as the Repairs dashboard does."""
    assert await async_setup_component(hass, "repairs", {})
    manager: RepairsFlowManager = hass.data["repairs"]["flow_manager"]
    flow = await manager.async_init(
        DOMAIN, context={"issue_id": issues.device_issue_id(device_id)}
    )
    return manager, flow


# ----------------------------------------------------------------- statistics


async def test_publishing_is_the_owners_switch(
    ws: Ws, other_ws: Ws, http: TestClient
) -> None:
    """Off by default; only the owner turns it on; the API never shows stats."""
    vault_id = await create_vault(http)
    listed = (await ws.call("vaults/list"))["result"]["vaults"]
    assert listed[0]["publish_stats"] is False
    assert "stats" not in listed[0]

    theirs = await other_ws.call("vaults/update", vault_id=vault_id, publish_stats=True)
    assert theirs["error"]["code"] == "forbidden"
    wrong = await ws.call("vaults/update", vault_id=vault_id, publish_stats="yes")
    assert not wrong["success"]

    record = await publish(ws, vault_id)
    assert record["publish_stats"] is True
    assert "stats" not in record


async def test_stats_report_needs_publishing(
    ws: Ws, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """Reports are refused until published and forgotten when unpublished."""
    vault_id = await create_vault(http)
    refused = await ws.call("stats/report", **report(vault_id))
    assert refused["error"]["code"] == "forbidden"

    await publish(ws, vault_id)
    accepted = await ws.call("stats/report", **report(vault_id))
    assert accepted["result"] == {"accepted": True}
    index = setup_entry.runtime_data.manager.index
    stats = index.vaults[vault_id].stats
    assert stats == {
        "revision": 1,
        "entries": 12,
        "weak": 2,
        "reused": 3,
        "expired": 1,
        "next_expiry": "2027-01-02T03:00:00+00:00",
        # M11: an older panel sends no score.
        "score": None,
        "reported_at": stats["reported_at"],
    }
    # Kept for the sensors, never sent back to clients.
    listed = (await ws.call("vaults/list"))["result"]["vaults"]
    assert "stats" not in listed[0]
    response = await http.get(f"{API_BASE}/vaults")
    assert all("stats" not in vault for vault in (await response.json())["vaults"])

    await publish(ws, vault_id, on=False)
    assert index.vaults[vault_id].stats is None
    again = await ws.call("stats/report", **report(vault_id))
    assert again["error"]["code"] == "forbidden"


async def test_stats_report_checks_revision_and_counts(
    ws: Ws, other_ws: Ws, http: TestClient, setup_entry: MockConfigEntry
) -> None:
    """Only the owner's numbers for a stored revision; older ones lose."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    theirs = await other_ws.call("stats/report", **report(vault_id))
    assert theirs["error"]["code"] == "forbidden"
    future = await ws.call("stats/report", **report(vault_id, revision=2))
    assert future["error"]["code"] == "invalid_request"
    too_many = await ws.call("stats/report", **report(vault_id, weak=13))
    assert too_many["error"]["code"] == "invalid_request"

    await put_blob(http, vault_id, 1)
    newer = await ws.call("stats/report", **report(vault_id, revision=2, entries=13))
    assert newer["result"] == {"accepted": True}
    # A slower tab that opened revision 1 must not undo the newer numbers.
    older = await ws.call("stats/report", **report(vault_id, revision=1))
    assert older["result"] == {"accepted": False}
    stats = setup_entry.runtime_data.manager.index.vaults[vault_id].stats
    assert (stats["revision"], stats["entries"]) == (2, 13)


async def test_stats_report_takes_counts_and_a_time_only(
    ws: Ws, http: TestClient
) -> None:
    """No text, no extra fields, no time without a zone (I1/I6)."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    without_expired = {k: v for k, v in report(vault_id).items() if k != "expired"}
    for bad in (
        report(vault_id, weak=True),
        report(vault_id, entries="12"),
        report(vault_id, next_expiry="tomorrow"),
        report(vault_id, next_expiry="2027-01-02T03:04:05"),
        {**report(vault_id), "title": "Bank"},
        without_expired,
    ):
        response = await ws.call("stats/report", **bad)
        assert not response["success"], bad
    no_expiry = await ws.call("stats/report", **report(vault_id, next_expiry=None))
    assert no_expiry["result"] == {"accepted": True}


# -------------------------------------------------------------------- sensors


async def test_vault_count_sensor(
    hass: HomeAssistant, setup_entry: MockConfigEntry, http: TestClient
) -> None:
    """Always there, on the integration's device, counting every vault."""
    entity_id = sensor_id(hass, f"{setup_entry.entry_id}_vault_count")
    assert entity_id is not None
    assert hass.states.get(entity_id).state == "0"
    entity = er.async_get(hass).async_get(entity_id)
    assert entity.entity_category is EntityCategory.DIAGNOSTIC
    device = service_device(hass, setup_entry)
    assert entity.device_id == device.id
    # The project's name, the kind of device and the integration's version;
    # nothing else (HACS review: no sponsor details in the device registry).
    assert (device.name, device.manufacturer, device.model, device.sw_version) == (
        NAME,
        "HA Secure KeyPass",
        "Service",
        MANIFEST_VERSION,
    )
    assert (DEVICE_MANUFACTURER, DEVICE_MODEL_SERVICE) == (NAME, "Service")
    assert device.entry_type is DeviceEntryType.SERVICE

    await create_vault(http)
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "1"
    assert vault_devices(hass, setup_entry) == {}


async def test_devices_lose_old_details_after_an_update(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """Devices made by an older release get the new details at the next start."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    registry = dr.async_get(hass)
    old = {"manufacturer": "old", "model": "old", "sw_version": "old"}
    registry.async_update_device(service_device(hass, setup_entry).id, **old)
    registry.async_update_device(vault_devices(hass, setup_entry)[vault_id].id, **old)

    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    device = service_device(hass, setup_entry)
    assert (device.manufacturer, device.model, device.sw_version) == (
        NAME,
        "Service",
        MANIFEST_VERSION,
    )
    device = vault_devices(hass, setup_entry)[vault_id]
    assert (device.manufacturer, device.model, device.sw_version) == (
        NAME,
        "Vault",
        MANIFEST_VERSION,
    )


async def test_vault_sensors_need_both_switches(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """The owner publishes and the administrator allows statistics sensors."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await hass.async_block_till_done()
    assert vault_devices(hass, setup_entry) == {}
    assert sensor_id(hass, f"{vault_id}_entries") is None

    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    devices = vault_devices(hass, setup_entry)
    assert list(devices) == [vault_id]
    device = devices[vault_id]
    assert device.name == "Personal"
    assert device.via_device_id == service_device(hass, setup_entry).id
    assert (device.manufacturer, device.model, device.sw_version) == (
        NAME,
        DEVICE_MODEL_VAULT,
        MANIFEST_VERSION,
    )
    assert DEVICE_MODEL_VAULT == "Vault"
    assert device.entry_type is DeviceEntryType.SERVICE
    for key in VAULT_SENSOR_KEYS:
        assert sensor_id(hass, f"{vault_id}_{key}") is not None, key

    unpublished = await create_vault(http, "Unpublished")
    await hass.async_block_till_done()
    assert unpublished not in vault_devices(hass, setup_entry)


async def test_vault_sensors_show_reported_counts(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """Server-side values at once, counts once the panel reports them."""
    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await hass.async_block_till_done()
    ids = {key: sensor_id(hass, f"{vault_id}_{key}") for key in VAULT_SENSOR_KEYS}
    # Unknown until the panel opens the vault and reports.
    for key in ("entries", "weak", "reused", "expired", "next_expiry"):
        assert hass.states.get(ids[key]).state == "unknown", key
    record = setup_entry.runtime_data.manager.index.vaults[vault_id]
    assert hass.states.get(ids["revision"]).state == "1"
    size = hass.states.get(ids["size"])
    assert size.attributes["unit_of_measurement"] == "KiB"
    assert float(size.state) == pytest.approx(len(VAULT) / 1024, abs=0.01)
    modified = dt_util.parse_datetime(hass.states.get(ids["last_modified"]).state)
    assert modified == dt_util.parse_datetime(record.updated_at).replace(microsecond=0)

    assert (await ws.call("stats/report", **report(vault_id)))["success"]
    await hass.async_block_till_done()
    states = {key: hass.states.get(entity_id) for key, entity_id in ids.items()}
    counts = [states[key].state for key in ("entries", "weak", "reused", "expired")]
    assert counts == ["12", "2", "3", "1"]
    assert states["next_expiry"].state == "2027-01-02T03:00:00+00:00"
    assert states["entries"].attributes["friendly_name"] == "Personal Entries"
    for state in states.values():
        assert set(state.attributes) <= SENSOR_ATTRIBUTES, state.attributes


async def test_vault_device_follows_the_label(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """Renaming the vault renames its device and the sensors' names."""
    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await hass.async_block_till_done()
    entity_id = sensor_id(hass, f"{vault_id}_entries")

    renamed = await ws.call("vaults/update", vault_id=vault_id, label="Family")
    assert renamed["success"]
    await hass.async_block_till_done()
    assert vault_devices(hass, setup_entry)[vault_id].name == "Family"
    assert hass.states.get(entity_id).attributes["friendly_name"] == "Family Entries"


async def test_unpublishing_or_deleting_removes_the_device(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """The device and its entities go; publishing again brings them back."""
    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await hass.async_block_till_done()
    entity_id = sensor_id(hass, f"{vault_id}_entries")
    assert entity_id is not None

    await publish(ws, vault_id, on=False)
    await hass.async_block_till_done()
    assert vault_devices(hass, setup_entry) == {}
    assert sensor_id(hass, f"{vault_id}_entries") is None
    assert hass.states.get(entity_id) is None

    await publish(ws, vault_id)
    await hass.async_block_till_done()
    assert list(vault_devices(hass, setup_entry)) == [vault_id]
    assert hass.states.get(sensor_id(hass, f"{vault_id}_entries")) is not None

    assert (await ws.call("vaults/delete", vault_id=vault_id))["success"]
    await hass.async_block_till_done()
    assert vault_devices(hass, setup_entry) == {}
    assert sensor_id(hass, f"{vault_id}_entries") is None


async def test_turning_sensors_off_removes_vault_devices(
    hass: HomeAssistant, setup_entry: MockConfigEntry, ws: Ws, http: TestClient
) -> None:
    """The administrator's switch wins over the owners' choice."""
    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    await hass.async_block_till_done()
    assert list(vault_devices(hass, setup_entry)) == [vault_id]

    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: False})
    assert vault_devices(hass, setup_entry) == {}
    assert sensor_id(hass, f"{setup_entry.entry_id}_vault_count") is not None


# ------------------------------------------------------------------- services


async def test_backup_now_copies_every_vault(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    http: TestClient,
    isolated_config_dir: Path,
) -> None:
    """One backup per vault, answered with a count."""
    empty = await hass.services.async_call(
        DOMAIN, "backup_now", {}, blocking=True, return_response=True
    )
    assert empty == {"vaults": 0}

    vault_id = await create_vault(http)
    response = await hass.services.async_call(
        DOMAIN, "backup_now", {}, blocking=True, return_response=True
    )
    assert response == {"vaults": 1}
    backups = isolated_config_dir / DOMAIN / "vaults" / vault_id / "backups"
    assert (backups / "1.kdbx").read_bytes() == VAULT
    # Automations may call it without asking for the answer.
    await hass.services.async_call(DOMAIN, "backup_now", {}, blocking=True)


async def test_prune_backups_applies_the_options_now(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    http: TestClient,
    isolated_config_dir: Path,
) -> None:
    """Stricter retention takes effect without waiting for the next upload."""
    vault_id = await create_vault(http)
    for base in range(1, 5):
        await put_blob(http, vault_id, base)
    folder = isolated_config_dir / DOMAIN / "vaults" / vault_id / "backups"
    assert sorted(int(path.stem) for path in folder.glob("*.kdbx")) == [1, 2, 3, 4]
    old = (dt_util.utcnow() - timedelta(days=60)).timestamp()
    for path in folder.glob("*.kdbx"):
        os.utime(path, (old, old))

    await set_options(
        hass, setup_entry, **{CONF_BACKUP_KEEP_RECENT: 1, CONF_BACKUP_KEEP_DAYS: 1}
    )
    response = await hass.services.async_call(
        DOMAIN, "prune_backups", {}, blocking=True, return_response=True
    )
    assert response == {"removed": 3}
    assert sorted(int(path.stem) for path in folder.glob("*.kdbx")) == [4]


@pytest.mark.parametrize("service", ["backup_now", "prune_backups"])
async def test_backup_services_are_admin_only(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_read_only_user: User,
    service: str,
) -> None:
    """A non-admin user cannot call them."""
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            DOMAIN,
            service,
            {},
            blocking=True,
            context=Context(user_id=hass_read_only_user.id),
        )


@pytest.mark.parametrize("service", ["backup_now", "prune_backups"])
async def test_backup_services_need_the_entry(
    hass: HomeAssistant, setup_entry: MockConfigEntry, service: str
) -> None:
    """A clear error while the integration is unloaded."""
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call(DOMAIN, service, {}, blocking=True)


# ---------------------------------------------------------------- diagnostics


async def test_diagnostics_hold_counts_and_versions(
    hass: HomeAssistant,
    hass_client: ClientFactory,
    hass_admin_user: User,
    http: TestClient,
    ws: Ws,
) -> None:
    """No label, id, user or browser name, in our part or Home Assistant's."""
    entry = hass.config_entries.async_entries(DOMAIN)[0]
    label = "Label that stays private"
    browser_name = "Browser name that stays private"
    vault_id = await create_vault(http, label)
    await publish(ws, vault_id)
    device, _, _ = await connect_browser(
        hass, hass_client, hass_admin_user, browser_name
    )

    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, entry)
    assert diagnostics["counts"]["vaults"] == 1
    assert diagnostics["counts"]["published_vaults"] == 1
    assert diagnostics["counts"]["devices"] == 1
    assert diagnostics["frontend"] == {"frame": True, "shell": True, "card": True}
    assert diagnostics["vault_sizes"]["total_bytes"] == len(VAULT)
    assert set(diagnostics["versions"]) == {
        "integration",
        "home_assistant",
        "api",
        "min_client",
    }
    ours = json.dumps(diagnostics)
    for private in (label, browser_name, vault_id, device["device_id"]):
        assert private not in ours, private
    assert hass_admin_user.id not in ours

    # The download also lists the integration's repair issues; the browser
    # notice is there without names.
    client = await hass_client()
    download = await client.get(f"/api/diagnostics/config_entry/{entry.entry_id}")
    payload = await download.json()
    assert label not in json.dumps(payload)
    assert browser_name not in json.dumps(payload)
    notices = [
        issue
        for issue in payload["issues"]
        if issues.device_of_issue(issue["issue_id"]) is not None
    ]
    assert len(notices) == 1
    assert not notices[0].get("translation_placeholders")


# ------------------------------------------------------- new-browser notices


def test_plain_text_escapes_markdown() -> None:
    """Names chosen by users cannot add links or markup to the notice."""
    assert issues.plain_text("Work *laptop*") == "Work \\*laptop\\*"
    assert (
        issues.plain_text("[x](https://example.com)")
        == "\\[x\\]\\(https://example\\.com\\)"
    )
    assert issues.plain_text("a\\b") == "a\\\\b"
    assert issues.plain_text("<img src=x>") == "\\<img src=x\\>"
    assert issues.plain_text("회사 노트북 1") == "회사 노트북 1"


async def test_new_browser_raises_a_notice(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """A fixable, persistent warning that stores no names; one per browser."""
    device, _, client = await connect_browser(hass, hass_client, hass_admin_user)
    issue = notice(hass, device["device_id"])
    assert issue is not None
    assert issue.is_fixable
    assert issue.is_persistent
    assert issue.severity is ir.IssueSeverity.WARNING
    assert issue.translation_key == "new_device"
    assert not issue.translation_placeholders

    # Registering again (a rename in the extension) adds no second notice.
    again = await client.post(
        f"{API_BASE}/devices",
        headers={"X-HASKP-Client": "extension", "X-HASKP-Device-Name": "Renamed"},
    )
    assert again.status == 200
    notices = [
        issue_id
        for domain, issue_id in ir.async_get(hass).issues
        if domain == DOMAIN and issues.device_of_issue(issue_id) is not None
    ]
    assert notices == [issues.device_issue_id(device["device_id"])]


async def test_confirming_the_notice_keeps_the_browser(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """The flow names user, browser and date (escaped); confirming closes it."""
    name = "Work *laptop* [click](https://example.com)"
    device, refresh, _ = await connect_browser(hass, hass_client, hass_admin_user, name)
    manager, flow = await open_notice(hass, device["device_id"])
    assert flow["type"] is FlowResultType.MENU
    assert flow["menu_options"] == ["confirm", "revoke"]
    placeholders = flow["description_placeholders"]
    assert placeholders["device"] == issues.plain_text(name)
    assert placeholders["user"] == issues.plain_text(hass_admin_user.name)
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", placeholders["date"])

    done = await manager.async_configure(flow["flow_id"], {"next_step_id": "confirm"})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert notice(hass, device["device_id"]) is None
    assert device["device_id"] in setup_entry.runtime_data.devices.index.devices
    assert hass.auth.async_get_refresh_token(refresh.id) is not None


async def test_revoking_from_the_notice_disconnects_the_browser(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """The administrator signs the browser out, as the owner's Disconnect does."""
    device, refresh, client = await connect_browser(hass, hass_client, hass_admin_user)
    manager, flow = await open_notice(hass, device["device_id"])
    done = await manager.async_configure(flow["flow_id"], {"next_step_id": "revoke"})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    assert notice(hass, device["device_id"]) is None
    assert setup_entry.runtime_data.devices.index.devices == {}
    assert hass.auth.async_get_refresh_token(refresh.id) is None
    assert (await client.get(f"{API_BASE}/vaults")).status == 401


async def test_notice_goes_when_the_browser_does(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
    ws: Ws,
) -> None:
    """Disconnected in the panel or signed out: nothing left to confirm."""
    first, _, _ = await connect_browser(hass, hass_client, hass_admin_user, "First")
    revoked = await ws.call("devices/revoke", device_id=first["device_id"])
    assert revoked["success"]
    assert notice(hass, first["device_id"]) is None

    second, refresh, _ = await connect_browser(
        hass, hass_client, hass_admin_user, "Second"
    )
    hass.auth.async_remove_refresh_token(refresh)
    assert (await ws.call("devices/list"))["result"]["devices"] == []
    assert notice(hass, second["device_id"]) is None


async def test_notice_for_a_browser_already_gone(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """Opening a notice whose browser vanished closes it with a reason."""
    device, _, _ = await connect_browser(hass, hass_client, hass_admin_user)
    setup_entry.runtime_data.devices.index.devices.pop(device["device_id"])
    _, flow = await open_notice(hass, device["device_id"])
    assert flow["type"] is FlowResultType.ABORT
    assert flow["reason"] == "device_gone"
    assert notice(hass, device["device_id"]) is None


async def test_notice_outlives_a_reload_but_not_the_integration(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """Kept across reloads and while unloaded; removed with the integration."""
    device, _, _ = await connect_browser(hass, hass_client, hass_admin_user)
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert notice(hass, device["device_id"]) is not None

    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert notice(hass, device["device_id"]) is not None
    _, flow = await open_notice(hass, device["device_id"])
    assert flow["type"] is FlowResultType.ABORT
    assert flow["reason"] == "not_loaded"
    assert notice(hass, device["device_id"]) is not None

    await hass.config_entries.async_remove(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert notice(hass, device["device_id"]) is None


# ----------------------------------------------------------------------- card


async def test_card_is_an_extra_frontend_module(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    frontend_dir: Path,
    hass_client_no_auth: ClientFactory,
    ws: Ws,
) -> None:
    """Registered with a content version and served without a token; kept
    through a reload, removed with the integration."""
    card = (frontend_dir / "card.js").read_bytes()
    url = f"{STATIC_BASE}/card.js?v={hashlib.sha256(card).hexdigest()[:12]}"
    assert url in hass.data[frontend.DATA_EXTRA_MODULE_URL].urls
    # Dashboards import it like any module, without the user's token.
    client = await hass_client_no_auth()
    response = await client.get(url)
    assert response.status == 200
    assert response.headers["Content-Type"].startswith("text/javascript")
    assert await response.read() == card
    features = (await ws.call("info"))["result"]["features"]
    assert features["card"] is True
    assert features["stats"] is True

    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert url in hass.data[frontend.DATA_EXTRA_MODULE_URL].urls
    await hass.config_entries.async_remove(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert url not in hass.data[frontend.DATA_EXTRA_MODULE_URL].urls


async def test_no_card_file_no_module(
    hass: HomeAssistant,
    frontend_dir: Path,
    hass_client_no_auth: ClientFactory,
    hass_ws_client: WsFactory,
) -> None:
    """A build without the card registers nothing and says so in ``info``."""
    (frontend_dir / "card.js").unlink()
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    urls = hass.data[frontend.DATA_EXTRA_MODULE_URL].urls
    assert not any("card.js" in url for url in urls)
    client = await hass_client_no_auth()
    assert (await client.get(f"{STATIC_BASE}/card.js")).status == 404
    ws = Ws(await hass_ws_client())
    assert (await ws.call("info"))["result"]["features"]["card"] is False
