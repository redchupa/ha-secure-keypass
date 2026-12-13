"""Button (M11): "Lock all vaults" on the integration's device.

The same as the ``lock_all`` service, for a dashboard. Unlike the service it
is not limited to administrators: anyone who sees the dashboard may press it.
Locking only ever makes things safer, shows nothing and can be undone by
unlocking, and nothing unsaved is lost (an open panel uploads first, or keeps
its changes encrypted in the browser until it can). PLAN.md §6 M11 records
the decision.
"""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .models import HaSecureKeyPassConfigEntry
from .sensor import service_device
from .services import async_lock_all

# One press at a time is enough; nothing is polled.
PARALLEL_UPDATES = 0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: HaSecureKeyPassConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the lock button to the integration's device."""
    async_add_entities([LockAllButton(entry)])


class LockAllButton(ButtonEntity):
    """Locks every open vault of every user."""

    _attr_has_entity_name = True
    _attr_translation_key = "lock_all"

    def __init__(self, entry: HaSecureKeyPassConfigEntry) -> None:
        """Belong to the service device."""
        self._entry = entry
        self._attr_unique_id = f"{entry.entry_id}_lock_all"
        self._attr_device_info = service_device(entry)

    async def async_press(self) -> None:
        """Ask every panel and browser extension to lock."""
        await async_lock_all(self._entry.runtime_data)
