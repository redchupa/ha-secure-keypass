"""Services (PLAN.md §4.5): ``lock_all``.

``lock_all`` asks every open panel and browser extension of every user to
lock, for example from an automation when everyone has left home. The
extensions also forget their session PIN, so the next unlock needs the
master password or a passkey.
"""

from __future__ import annotations

from homeassistant.core import HomeAssistant, ServiceCall, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.service import async_register_admin_service

from .const import DOMAIN, ERR_NOT_LOADED, SERVICE_LOCK_ALL, WS_EVENT_LOCK_REQUESTED


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Register the services once per run (they look up the loaded entry)."""

    async def lock_all(call: ServiceCall) -> None:
        entries = hass.config_entries.async_loaded_entries(DOMAIN)
        if not entries:
            raise ServiceValidationError(
                translation_domain=DOMAIN, translation_key=ERR_NOT_LOADED
            )
        entries[0].runtime_data.hub.publish_all(WS_EVENT_LOCK_REQUESTED, {})

    async_register_admin_service(hass, DOMAIN, SERVICE_LOCK_ALL, lock_all)
