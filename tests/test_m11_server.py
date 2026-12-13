"""M11 on the server: what makes Home Assistant the place for the vault.

The "Lock all vaults" button (anyone who sees the dashboard may press it:
locking shows nothing and loses nothing), the services behind the "new
browser" notice for automations (administrators only), the security-score
sensor behind the same two switches as the other statistics (I10), and the
blueprints shipped in ``blueprints/`` (valid, and calling only real services).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from aiohttp.test_utils import TestClient
from homeassistant.auth.models import User
from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import entity_registry as er
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
import voluptuous as vol

from custom_components.ha_secure_keypass.const import (
    API_BASE,
    CONF_STATS_SENSORS,
    DOMAIN,
)

from .test_m5_server import subscribe
from .test_m6_server import (
    ClientFactory,
    Ws,
    connect_browser,
    create_vault,
    http,  # noqa: F401 (fixture)
    notice,
    other_ws,  # noqa: F401 (fixture)
    publish,
    report,
    sensor_id,
    service_device,
    set_options,
    ws,  # noqa: F401 (fixture)
)

DEVICE_ID = "0123456789abcdef0123456789abcdef"


# ---------------------------------------------------------------- the button


def lock_button(hass: HomeAssistant, entry: MockConfigEntry) -> str:
    """Entity id of the "Lock all vaults" button."""
    entity_id = er.async_get(hass).async_get_entity_id(
        "button", DOMAIN, f"{entry.entry_id}_lock_all"
    )
    assert entity_id is not None
    return entity_id


async def test_lock_button_sits_on_the_service_device(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """One button, on the integration's device, with no attributes of its own."""
    entity_id = lock_button(hass, setup_entry)
    entity = er.async_get(hass).async_get(entity_id)
    assert entity.device_id == service_device(hass, setup_entry).id
    assert entity.translation_key == "lock_all"
    state = hass.states.get(entity_id)
    assert set(state.attributes) <= {"friendly_name", "icon"}


async def test_anyone_may_press_the_lock_button(
    hass: HomeAssistant,
    *,
    setup_entry: MockConfigEntry,
    ws: Ws,  # noqa: F811
    other_ws: Ws,  # noqa: F811
    http: TestClient,  # noqa: F811
) -> None:
    """A non-administrator's press locks every user, live and counted."""
    entity_id = lock_button(hass, setup_entry)
    # An ordinary household member (Home Assistant's "Users" group).
    member = await hass.auth.async_create_user("Member", group_ids=["system-users"])
    assert not member.is_admin
    assert await subscribe(ws) == 0
    assert await subscribe(other_ws) == 0
    await hass.services.async_call(
        "button",
        "press",
        {"entity_id": entity_id},
        blocking=True,
        context=Context(user_id=member.id),
    )
    for client in (ws, other_ws):
        event = await client.socket.receive_json()
        assert event["event"] == {"event": "lock_requested", "lock_seq": 1}
    # Counted too: a client that was away sees it when it returns.
    response = await http.get(f"{API_BASE}/vaults")
    assert (await response.json())["lock_seq"] == 1


# ----------------------------------------------------- the notice's services


async def call(
    hass: HomeAssistant, service: str, user: User | None = None, **data: Any
) -> dict[str, Any]:
    """Call one of the browser services and return its response."""
    return await hass.services.async_call(
        DOMAIN,
        service,
        data,
        blocking=True,
        return_response=True,
        context=Context(user_id=user.id) if user else None,
    )


async def test_acknowledge_browser_closes_the_notice(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """As the notice's Confirm: the browser stays connected."""
    device, refresh, _ = await connect_browser(hass, hass_client, hass_admin_user)
    device_id = device["device_id"]
    assert notice(hass, device_id) is not None
    response = await call(hass, "acknowledge_browser", device_id=device_id)
    assert response == {"device_id": device_id, "known": True}
    assert notice(hass, device_id) is None
    assert device_id in setup_entry.runtime_data.devices.index.devices
    assert hass.auth.async_get_refresh_token(refresh.id) is not None


async def test_revoke_browser_disconnects_it(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
) -> None:
    """As the notice's Disconnect: signed out, notice gone, token gone."""
    device, refresh, client = await connect_browser(hass, hass_client, hass_admin_user)
    device_id = device["device_id"]
    response = await call(hass, "revoke_browser", device_id=device_id)
    assert response == {"device_id": device_id, "revoked": True}
    assert notice(hass, device_id) is None
    assert setup_entry.runtime_data.devices.index.devices == {}
    assert hass.auth.async_get_refresh_token(refresh.id) is None
    assert (await client.get(f"{API_BASE}/vaults")).status == 401

    # Again (an automation that runs twice): nothing left, no error.
    again = await call(hass, "revoke_browser", device_id=device_id)
    assert again == {"device_id": device_id, "revoked": False}


async def test_unknown_browser_is_no_error(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """A browser already gone: the answer says so."""
    response = await call(hass, "acknowledge_browser", device_id=DEVICE_ID)
    assert response == {"device_id": DEVICE_ID, "known": False}


@pytest.mark.parametrize("service", ["acknowledge_browser", "revoke_browser"])
@pytest.mark.parametrize("device_id", ["", "0123", "../../etc", DEVICE_ID.upper()])
async def test_browser_services_check_the_id(
    hass: HomeAssistant, setup_entry: MockConfigEntry, service: str, device_id: str
) -> None:
    """Only a device id as the server makes them (32 lowercase hex)."""
    with pytest.raises(vol.Invalid):
        await call(hass, service, device_id=device_id)


@pytest.mark.parametrize("service", ["acknowledge_browser", "revoke_browser"])
async def test_browser_services_are_admin_only(
    hass: HomeAssistant,
    *,
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_admin_user: User,
    hass_read_only_user: User,
    service: str,
) -> None:
    """Only an administrator decides about another user's browser."""
    device, _, _ = await connect_browser(hass, hass_client, hass_admin_user)
    with pytest.raises(Unauthorized):
        await call(hass, service, hass_read_only_user, device_id=device["device_id"])
    assert notice(hass, device["device_id"]) is not None


@pytest.mark.parametrize("service", ["acknowledge_browser", "revoke_browser"])
async def test_browser_services_need_the_entry(
    hass: HomeAssistant, setup_entry: MockConfigEntry, service: str
) -> None:
    """A clear error while the integration is unloaded."""
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    with pytest.raises(ServiceValidationError):
        await call(hass, service, device_id=DEVICE_ID)


# ------------------------------------------------------- the score sensor


async def test_score_sensor_shows_the_reported_score(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    ws: Ws,  # noqa: F811
    http: TestClient,  # noqa: F811
) -> None:
    """Behind both switches; unknown until reported; older panels send none."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    assert sensor_id(hass, f"{vault_id}_score") is None

    await set_options(hass, setup_entry, **{CONF_STATS_SENSORS: True})
    entity_id = sensor_id(hass, f"{vault_id}_score")
    assert entity_id is not None
    assert hass.states.get(entity_id).state == "unknown"

    assert (await ws.call("stats/report", **report(vault_id, score=87)))["success"]
    await hass.async_block_till_done()
    state = hass.states.get(entity_id)
    assert state.state == "87"
    assert state.attributes["friendly_name"] == "Personal Security score"
    assert state.attributes["state_class"] == "measurement"

    # A panel from before M11 sends no score: unknown again, not stale.
    assert (await ws.call("stats/report", **report(vault_id)))["success"]
    await hass.async_block_till_done()
    assert hass.states.get(entity_id).state == "unknown"


@pytest.mark.parametrize("score", [-1, 101, 50.5, "90", True])
async def test_score_must_be_a_whole_number_to_100(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    ws: Ws,  # noqa: F811
    http: TestClient,  # noqa: F811
    score: Any,
) -> None:
    """Anything else is refused before it reaches the index."""
    vault_id = await create_vault(http)
    await publish(ws, vault_id)
    response = await ws.call("stats/report", **report(vault_id, score=score))
    assert not response["success"]
    assert setup_entry.runtime_data.manager.index.vaults[vault_id].stats is None


# ------------------------------------------------------------- blueprints

BLUEPRINTS = Path(__file__).parent.parent / "blueprints"


def blueprint_files() -> list[Path]:
    return sorted(BLUEPRINTS.rglob("*.yaml"))


def test_blueprints_exist() -> None:
    """The ones the README lists."""
    names = {path.stem for path in blueprint_files()}
    assert {
        "lock_when_everyone_leaves",
        "lock_at_bedtime",
        "lock_when_alarm_arms",
        "notify_before_expiry",
        "ask_about_new_browser",
        "lock_with_nfc_tag",
        "lock_with_voice",
    } <= names


# Inputs a user would give (the rest have defaults).
SAMPLE_INPUTS: dict[str, dict[str, Any]] = {
    "lock_when_alarm_arms": {"alarm_panel": "alarm_control_panel.home"},
    "lock_with_nfc_tag": {"tag_id": "front-door"},
    "notify_before_expiry": {
        "expiry_sensor": "sensor.personal_next_expiry",
        "notification": [
            {"action": "notify.mobile_app_my_phone", "data": {"message": "Soon"}}
        ],
    },
    "ask_about_new_browser": {"notify_service": "notify.mobile_app_my_phone"},
}
# Trigger platforms that need an integration's own requirements.
NEEDS = {"lock_with_voice": "hassil"}


@pytest.mark.parametrize("path", blueprint_files(), ids=lambda path: path.stem)
async def test_blueprint_is_valid(hass: HomeAssistant, path: Path) -> None:
    """Home Assistant's own schema accepts it, and it uses this integration."""
    from homeassistant.components.blueprint import models  # noqa: PLC0415
    from homeassistant.util.yaml import load_yaml_dict  # noqa: PLC0415

    data = await hass.async_add_executor_job(load_yaml_dict, path)
    from homeassistant.components.blueprint.schemas import (  # noqa: PLC0415
        BLUEPRINT_SCHEMA,
    )

    blueprint = models.Blueprint(
        data, expected_domain="automation", schema=BLUEPRINT_SCHEMA
    )
    assert blueprint.metadata["name"]
    assert blueprint.metadata["source_url"].startswith(
        "https://github.com/redchupa/ha-secure-keypass/blob/main/blueprints/"
    )
    text = await hass.async_add_executor_job(path.read_text, "utf-8")
    assert DOMAIN in text

    # The automation it makes with a user's inputs passes Home Assistant's
    # own validation (triggers, conditions, actions).
    if (module := NEEDS.get(path.stem)) is not None:
        pytest.importorskip(module)
    from homeassistant.components.automation.config import (  # noqa: PLC0415
        async_validate_config_item,
    )

    inputs = models.BlueprintInputs(
        blueprint,
        {
            "use_blueprint": {
                "path": path.name,
                "input": SAMPLE_INPUTS.get(path.stem, {}),
            }
        },
    )
    inputs.validate()
    automation = inputs.async_substitute()
    assert await async_validate_config_item(hass, path.stem, automation) is not None
    # Only services the integration registers.
    for service in ("lock_all", "acknowledge_browser", "revoke_browser"):
        text = text.replace(f"{DOMAIN}.{service}", "")
    assert f"{DOMAIN}." not in text, "unknown service of this integration"
