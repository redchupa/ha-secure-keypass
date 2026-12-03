"""HA Secure KeyPass: an end-to-end encrypted password vault kept in Home Assistant.

Home Assistant only stores the encrypted KDBX files. Vaults are decrypted in
the browser extension and in the sandboxed panel frame, never on the server
(PLAN.md D1).
"""

from __future__ import annotations

from pathlib import Path

from homeassistant.const import EVENT_CORE_CONFIG_UPDATE
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from . import issues, panel
from .blob_store import BlobStore
from .const import (
    CONF_BACKUP_KEEP_DAYS,
    CONF_BACKUP_KEEP_RECENT,
    CONF_MAX_VAULT_MB,
    DATA_DIR_NAME,
    DEFAULT_BACKUP_KEEP_DAYS,
    DEFAULT_BACKUP_KEEP_RECENT,
    DEFAULT_MAX_VAULT_MB,
    DOMAIN,
    MAX_VAULTS_PER_USER,
)
from .devices import DeviceRegistry
from .http_views import async_register_views
from .index_store import IndexStore
from .models import HaSecureKeyPassConfigEntry, HaSecureKeyPassData, SubscriptionHub
from .services import async_setup_services
from .vault_manager import Limits, VaultManager
from .websocket_api import async_register_commands

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the HTTP views, WebSocket commands and services once per run.

    aiohttp routes cannot be removed, so they live for the whole run and look
    up the loaded config entry on every request (503 while unloaded).
    """
    async_register_views(hass)
    async_register_commands(hass)
    async_setup_services(hass)
    return True


async def async_setup_entry(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> bool:
    """Set up storage, the panel and runtime state."""
    options = entry.options
    limits = Limits(
        max_vault_bytes=int(options.get(CONF_MAX_VAULT_MB, DEFAULT_MAX_VAULT_MB))
        * 1024
        * 1024,
        max_vaults_per_user=MAX_VAULTS_PER_USER,
        backup_keep_recent=int(
            options.get(CONF_BACKUP_KEEP_RECENT, DEFAULT_BACKUP_KEEP_RECENT)
        ),
        backup_keep_days=int(
            options.get(CONF_BACKUP_KEEP_DAYS, DEFAULT_BACKUP_KEEP_DAYS)
        ),
    )
    index = IndexStore(hass)
    await index.async_load()
    blobs = BlobStore(Path(hass.config.path(DATA_DIR_NAME)))
    hub = SubscriptionHub()
    manager = VaultManager(hass, index, blobs, limits, hub.publish)
    devices = DeviceRegistry(hass, index, hub.publish)

    frontend_dir = panel.FRONTEND_DIR
    frame_html, shell_version = await panel.async_load_frontend(hass, frontend_dir)
    integration = await async_get_integration(hass, DOMAIN)

    entry.runtime_data = HaSecureKeyPassData(
        manager=manager,
        devices=devices,
        frontend_dir=frontend_dir,
        hub=hub,
        integration_version=str(integration.version or "0.0.0"),
        frame_html=frame_html,
        shell_version=shell_version,
    )
    await panel.async_register_panel(hass, entry, entry.runtime_data)

    # Repair issues: now, after every vault change and when the URLs change.
    @callback
    def update_issues(_event: Event | None = None) -> None:
        issues.async_update_issues(hass, entry.runtime_data)

    manager.on_change = update_issues
    update_issues()
    entry.async_on_unload(
        hass.bus.async_listen(EVENT_CORE_CONFIG_UPDATE, update_issues)
    )
    entry.async_create_background_task(
        hass, manager.purge_trash(), f"{DOMAIN} purge trash"
    )
    entry.async_create_background_task(hass, devices.prune(), f"{DOMAIN} prune devices")
    return True


async def async_unload_entry(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> bool:
    """Remove the panel; views answer 503 until the entry is loaded again."""
    panel.async_remove_panel(hass)
    entry.runtime_data.manager.on_change = None
    issues.async_clear_issues(hass)
    return True
