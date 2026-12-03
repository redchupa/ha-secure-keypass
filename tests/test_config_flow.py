"""Config flow tests."""

from __future__ import annotations

from homeassistant.config_entries import SOURCE_USER
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass.const import DOMAIN, NAME


async def test_user_flow_creates_entry(hass: HomeAssistant) -> None:
    """The confirmation step creates an entry without any data."""
    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "user"

    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert result["title"] == NAME
    assert result["data"] == {}


async def test_second_flow_is_aborted(hass: HomeAssistant) -> None:
    """single_config_entry blocks a second instance."""
    MockConfigEntry(domain=DOMAIN, title=NAME).add_to_hass(hass)

    result = await hass.config_entries.flow.async_init(
        DOMAIN, context={"source": SOURCE_USER}
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "single_instance_allowed"


async def test_options_flow_saves_and_reloads(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """Options are validated, stored and applied by reloading the entry."""
    result = await hass.config_entries.options.async_init(setup_entry.entry_id)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "init"

    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            "max_vault_mb": 8,
            "backup_keep_recent": 5,
            "backup_keep_days": 7,
            "show_in_sidebar": True,
            "sidebar_title": "  Passwords ",
            "stats_sensors": True,
        },
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    assert setup_entry.options == {
        "max_vault_mb": 8,
        "backup_keep_recent": 5,
        "backup_keep_days": 7,
        "show_in_sidebar": True,
        "sidebar_title": "Passwords",
        "stats_sensors": True,
    }
    limits = setup_entry.runtime_data.manager.limits
    assert limits.max_vault_bytes == 8 * 1024 * 1024
    assert limits.backup_keep_recent == 5
    assert hass.data["frontend_panels"]["secure-keypass"].sidebar_title == "Passwords"


async def test_options_flow_rejects_empty_title(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """The sidebar title must not be empty."""
    result = await hass.config_entries.options.async_init(setup_entry.entry_id)
    result = await hass.config_entries.options.async_configure(
        result["flow_id"],
        {
            "max_vault_mb": 32,
            "backup_keep_recent": 20,
            "backup_keep_days": 30,
            "show_in_sidebar": True,
            "sidebar_title": "   ",
        },
    )
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"sidebar_title": "invalid_title"}
