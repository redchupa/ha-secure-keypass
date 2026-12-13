"""Services (PLAN.md §4.5): ``lock_all``, ``backup_now``, ``prune_backups``.

``lock_all`` asks every open panel and browser extension of every user to
lock, for example from an automation when everyone has left home. The
extensions also forget their session PIN, so the next unlock needs the
master password or a passkey.

The request is counted in the index, not only sent live: a panel or
extension that is not connected at that moment sees the count move when it
connects again (``lock_state``) and locks then (docs/PROTOCOL.md §7).

``backup_now`` copies every vault's current file into its backup ring, for
example before an upgrade or from a nightly automation. ``prune_backups``
applies the retention policy from the options at once. Both answer with
counts only.

M11: ``acknowledge_browser`` and ``revoke_browser`` do what the "new browser"
notice offers, for a ``device_id`` from the ``device_registered`` event, so
that an automation can ask on a phone. All are for administrators.
"""

from __future__ import annotations

from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.service import async_register_admin_service
import voluptuous as vol

from . import issues
from .const import (
    ATTR_DEVICE_ID,
    DEVICE_ID_RE,
    DOMAIN,
    ERR_NOT_LOADED,
    SERVICE_ACKNOWLEDGE_BROWSER,
    SERVICE_BACKUP_NOW,
    SERVICE_LOCK_ALL,
    SERVICE_PRUNE_BACKUPS,
    SERVICE_REVOKE_BROWSER,
    WS_EVENT_LOCK_REQUESTED,
)
from .models import HaSecureKeyPassData


def _loaded(hass: HomeAssistant) -> HaSecureKeyPassData:
    entries = hass.config_entries.async_loaded_entries(DOMAIN)
    if not entries:
        raise ServiceValidationError(
            translation_domain=DOMAIN, translation_key=ERR_NOT_LOADED
        )
    return entries[0].runtime_data


DEVICE_SCHEMA = vol.Schema(
    {vol.Required(ATTR_DEVICE_ID): vol.All(str, vol.Match(DEVICE_ID_RE))}
)


async def async_lock_all(data: HaSecureKeyPassData) -> None:
    """Lock every open vault of every user (the service and the button)."""
    index = data.manager.index
    index.count_lock_request()
    # Live first: locking must not wait for the disk.
    data.hub.publish_each(
        WS_EVENT_LOCK_REQUESTED,
        lambda user_id: {"lock_seq": index.lock_seq_for(user_id)},
    )
    await index.async_save()


@callback
def async_setup_services(hass: HomeAssistant) -> None:
    """Register the services once per run (they look up the loaded entry)."""

    async def lock_all(call: ServiceCall) -> None:
        await async_lock_all(_loaded(hass))

    async def acknowledge_browser(call: ServiceCall) -> ServiceResponse:
        """The administrator knows the browser: close its notice."""
        data = _loaded(hass)
        device_id = call.data[ATTR_DEVICE_ID]
        known = device_id in data.devices.index.devices
        issues.async_delete_device_issue(hass, device_id)
        return {"device_id": device_id, "known": known}

    async def revoke_browser(call: ServiceCall) -> ServiceResponse:
        """Disconnect the browser (as the panel and the notice do)."""
        devices = _loaded(hass).devices
        device_id = call.data[ATTR_DEVICE_ID]
        record = devices.index.devices.get(device_id)
        # Already gone (signed out or disconnected meanwhile): nothing to do.
        if record is not None:
            await devices.revoke(record.user_id, record.device_id)
        else:
            issues.async_delete_device_issue(hass, device_id)
        return {"device_id": device_id, "revoked": record is not None}

    async def backup_now(call: ServiceCall) -> ServiceResponse:
        return {"vaults": await _loaded(hass).manager.backup_now()}

    async def prune_backups(call: ServiceCall) -> ServiceResponse:
        return {"removed": await _loaded(hass).manager.prune_backups()}

    async_register_admin_service(hass, DOMAIN, SERVICE_LOCK_ALL, lock_all)
    for name, handler in (
        (SERVICE_ACKNOWLEDGE_BROWSER, acknowledge_browser),
        (SERVICE_REVOKE_BROWSER, revoke_browser),
    ):
        async_register_admin_service(
            hass,
            DOMAIN,
            name,
            handler,
            schema=DEVICE_SCHEMA,
            supports_response=SupportsResponse.OPTIONAL,
        )
    async_register_admin_service(
        hass,
        DOMAIN,
        SERVICE_BACKUP_NOW,
        backup_now,
        supports_response=SupportsResponse.OPTIONAL,
    )
    async_register_admin_service(
        hass,
        DOMAIN,
        SERVICE_PRUNE_BACKUPS,
        prune_backups,
        supports_response=SupportsResponse.OPTIONAL,
    )
