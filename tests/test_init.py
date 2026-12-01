"""Setup and unload tests: the empty integration loads in Home Assistant."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass.const import DOMAIN, NAME
from custom_components.ha_secure_keypass.models import HaSecureKeyPassData


async def test_setup_and_unload_entry(hass: HomeAssistant) -> None:
    """The entry loads, exposes typed runtime data and unloads cleanly."""
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert isinstance(entry.runtime_data, HaSecureKeyPassData)

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED
