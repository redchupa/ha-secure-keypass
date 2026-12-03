"""Fix flow of the new-browser notice (PLAN.md §4.5, M6).

An administrator either confirms the browser ("I know this browser") or
disconnects it. Disconnecting deletes the browser's record and its Home
Assistant refresh token, which signs the extension out and locks its vault,
exactly like the owner's "Disconnect" in the panel. The vault issues in
``issues.py`` have no fix flow.
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.repairs import (
    ConfirmRepairFlow,
    RepairsFlow,
    RepairsFlowResult,
)
from homeassistant.core import HomeAssistant
from homeassistant.helpers import issue_registry as ir

from .const import DOMAIN
from .issues import device_of_issue, device_placeholders


class NewDeviceRepairFlow(RepairsFlow):
    """Confirm or disconnect a newly connected browser."""

    def __init__(self, device_id: str) -> None:
        """Remember which browser the notice is about."""
        self._device_id = device_id

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Name the user, the browser and the date, with the two choices.

        Read now rather than stored in the notice, which ends up in
        diagnostics downloads (``issues.py``).
        """
        entries = self.hass.config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            return self.async_abort(reason="not_loaded")
        record = entries[0].runtime_data.devices.index.devices.get(self._device_id)
        if record is None:
            # Signed out or disconnected meanwhile: nothing left to decide.
            ir.async_delete_issue(self.hass, DOMAIN, self.issue_id)
            return self.async_abort(reason="device_gone")
        user = await self.hass.auth.async_get_user(record.user_id)
        return self.async_show_menu(
            step_id="init",
            menu_options=["confirm", "revoke"],
            description_placeholders=device_placeholders(
                record, user.name if user else None
            ),
        )

    async def async_step_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """The administrator knows the browser: close the notice."""
        return self.async_create_entry(data={})

    async def async_step_revoke(
        self, user_input: dict[str, Any] | None = None
    ) -> RepairsFlowResult:
        """Disconnect the browser, then close the notice."""
        entries = self.hass.config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            return self.async_abort(reason="not_loaded")
        devices = entries[0].runtime_data.devices
        record = devices.index.devices.get(self._device_id)
        # Already gone (signed out or disconnected meanwhile): nothing to do.
        if record is not None:
            await devices.revoke(record.user_id, record.device_id)
        return self.async_create_entry(data={})


async def async_create_fix_flow(
    hass: HomeAssistant, issue_id: str, data: dict[str, Any] | None
) -> RepairsFlow:
    """Fix flow for an issue of this integration."""
    if (device_id := device_of_issue(issue_id)) is not None:
        return NewDeviceRepairFlow(device_id)
    return ConfirmRepairFlow()
