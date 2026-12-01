"""HA Secure KeyPass: an end-to-end encrypted password vault kept in Home Assistant.

Home Assistant only stores the encrypted KDBX files. Vaults are decrypted in
the browser extension and in the sandboxed panel frame, never on the server
(PLAN.md D1). M0 ships the config entry only; storage and APIs arrive in M1.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant

from .models import HaSecureKeyPassConfigEntry, HaSecureKeyPassData


async def async_setup_entry(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> bool:
    """Set up HA Secure KeyPass from a config entry."""
    entry.runtime_data = HaSecureKeyPassData()
    return True


async def async_unload_entry(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> bool:
    """Unload the config entry."""
    return True
