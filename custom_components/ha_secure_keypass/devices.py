"""Connected browsers (PLAN.md §4.9), the counterpart of KeePassXC's browser
connections.

A browser extension signs in with Home Assistant's own OAuth flow and then
registers a name with ``POST /api/ha_secure_keypass/devices``. The record is
bound to the refresh token of that request, so revoking a device deletes the
refresh token and Home Assistant stops accepting the browser's access tokens.
Records hold names and ids only, never tokens (invariant I1).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import logging
import secrets
from typing import Any

from homeassistant.auth.models import (
    TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN,
    TOKEN_TYPE_NORMAL,
)
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from . import issues
from .const import (
    CLIENT_VERSION_RE,
    DEVICE_ID_RE,
    DEVICE_NAME_MAX_LENGTH,
    ERR_INVALID_REQUEST,
    ERR_NOT_FOUND,
    ERR_QUOTA_EXCEEDED,
    EVENT_DEVICE_REGISTERED,
    EVENT_DEVICE_REVOKED,
    MAX_DEVICES_PER_USER,
    REVOKE_EVENT_GRACE_SECONDS,
    WS_EVENT_DEVICE_ADDED,
    WS_EVENT_DEVICE_REVOKED,
)
from .index_store import DeviceRecord, IndexStore
from .vault_manager import VaultError, normalise_client

_LOGGER = logging.getLogger(__name__)

type Publisher = Callable[[set[str], str, dict[str, Any]], None]

# Refresh token kinds a browser may register: the OAuth flow (normal) and the
# long-lived access token fallback (PLAN.md §4.9).
REGISTRABLE_TOKEN_TYPES = frozenset(
    {TOKEN_TYPE_NORMAL, TOKEN_TYPE_LONG_LIVED_ACCESS_TOKEN}
)


def normalise_device_name(name: str) -> str:
    """Collapse whitespace; reject empty, long or control-character names."""
    cleaned = " ".join(name.split())
    too_long = len(cleaned) > DEVICE_NAME_MAX_LENGTH
    if not cleaned or too_long or not cleaned.isprintable():
        raise VaultError(ERR_INVALID_REQUEST, 400, field="name")
    return cleaned


def normalise_client_version(version: str | None) -> str | None:
    """Optional build version such as ``0.1.0``."""
    if version is None or version == "":
        return None
    if not CLIENT_VERSION_RE.fullmatch(version):
        raise VaultError(ERR_INVALID_REQUEST, 400, field="client_version")
    return version


class DeviceRegistry:
    """Registers, lists, renames and revokes a user's browsers."""

    def __init__(
        self, hass: HomeAssistant, index: IndexStore, publish: Publisher
    ) -> None:
        """Use the shared index; ``publish`` notifies WebSocket subscribers."""
        self.hass = hass
        self.index = index
        self._publish = publish
        self._lock = asyncio.Lock()

    # ---------------------------------------------------------------- helpers

    def _token_alive(self, record: DeviceRecord) -> bool:
        token = self.hass.auth.async_get_refresh_token(record.refresh_token_id)
        return token is not None and token.user.id == record.user_id

    def device_for_token(self, refresh_token_id: str | None) -> DeviceRecord | None:
        """The device registered with this refresh token, if any."""
        if refresh_token_id is None:
            return None
        for record in self.index.devices.values():
            if record.refresh_token_id == refresh_token_id:
                return record
        return None

    def get_owned(self, user_id: str, device_id: str) -> DeviceRecord:
        if not DEVICE_ID_RE.fullmatch(device_id):
            raise VaultError(ERR_NOT_FOUND, 404)
        record = self.index.devices.get(device_id)
        # Someone else's device looks exactly like a missing one.
        if record is None or record.user_id != user_id:
            raise VaultError(ERR_NOT_FOUND, 404)
        return record

    def public(
        self, record: DeviceRecord, current_token_id: str | None
    ) -> dict[str, Any]:
        """API form: no token ids; last use comes from Home Assistant's token."""
        token = self.hass.auth.async_get_refresh_token(record.refresh_token_id)
        last_used = (
            token.last_used_at.isoformat() if token and token.last_used_at else None
        )
        return {
            "device_id": record.device_id,
            "name": record.name,
            "client": record.client,
            "client_version": record.client_version,
            "created_at": record.created_at,
            "last_used_at": last_used,
            "current": record.refresh_token_id == current_token_id,
        }

    async def _prune_locked(self) -> int:
        """Drop records whose refresh token is gone (logout, expiry, deleted user)."""
        stale = [
            device_id
            for device_id, record in self.index.devices.items()
            if not self._token_alive(record)
        ]
        for device_id in stale:
            self.index.devices.pop(device_id, None)
            # Signed out: nothing left for an administrator to review.
            issues.async_delete_device_issue(self.hass, device_id)
        if stale:
            await self.index.async_save()
            _LOGGER.debug("Removed %d devices without a refresh token", len(stale))
        return len(stale)

    async def prune(self) -> int:
        """Public, locked variant of the cleanup (run at setup)."""
        async with self._lock:
            return await self._prune_locked()

    # ----------------------------------------------------------------- writes

    async def register(
        self,
        user_id: str,
        refresh_token_id: str | None,
        name: str,
        *,
        client: str | None,
        client_version: str | None,
    ) -> tuple[DeviceRecord, bool]:
        """Create or update the device of this refresh token.

        Returns the record and whether it was created. Registering again with
        the same token (e.g. after a rename in the extension) updates it.
        """
        clean_name = normalise_device_name(name)
        version = normalise_client_version(client_version)
        token = (
            self.hass.auth.async_get_refresh_token(refresh_token_id)
            if refresh_token_id
            else None
        )
        if (
            token is None
            or token.user.id != user_id
            or token.token_type not in REGISTRABLE_TOKEN_TYPES
        ):
            raise VaultError(ERR_INVALID_REQUEST, 400, field="authorization")
        async with self._lock:
            existing = self.device_for_token(token.id)
            if existing is not None:
                existing.name = clean_name
                existing.client = normalise_client(client)
                existing.client_version = version
                await self.index.async_save()
                return existing, False
            await self._prune_locked()
            if len(self.index.devices_for_user(user_id)) >= MAX_DEVICES_PER_USER:
                raise VaultError(
                    ERR_QUOTA_EXCEEDED, 403, max_devices=MAX_DEVICES_PER_USER
                )
            record = DeviceRecord(
                device_id=secrets.token_hex(16),
                user_id=user_id,
                refresh_token_id=token.id,
                name=clean_name,
                client=normalise_client(client),
                created_at=dt_util.utcnow().isoformat(),
                client_version=version,
            )
            self.index.devices[record.device_id] = record
            await self.index.async_save()
        # Ids only; the device name stays out of the event bus (invariant I6).
        self.hass.bus.async_fire(
            EVENT_DEVICE_REGISTERED,
            {
                "device_id": record.device_id,
                "user_id": user_id,
                "client": record.client,
            },
        )
        # The user's open panels hear it too (M11 first-run guide).
        self._publish({user_id}, WS_EVENT_DEVICE_ADDED, {"device_id": record.device_id})
        # Administrators see a notice until they confirm it (M6).
        issues.async_create_device_issue(self.hass, record.device_id)
        return record, True

    async def list(self, user_id: str) -> list[DeviceRecord]:
        """The user's devices after dropping those whose token is gone."""
        async with self._lock:
            await self._prune_locked()
            return self.index.devices_for_user(user_id)

    async def rename(self, user_id: str, device_id: str, name: str) -> DeviceRecord:
        """Change the display name of one of the user's devices."""
        clean_name = normalise_device_name(name)
        async with self._lock:
            record = self.get_owned(user_id, device_id)
            record.name = clean_name
            await self.index.async_save()
        return record

    async def revoke(self, user_id: str, device_id: str) -> None:
        """Delete the device and its refresh token (signs the browser out).

        The browser hears ``device_revoked`` on its own event subscription
        before the token goes, so it locks an open vault at once. Deleting the
        token first would close that subscription and drop the event.
        """
        async with self._lock:
            record = self.get_owned(user_id, device_id)
            self.index.devices.pop(device_id, None)
            await self.index.async_save()
        issues.async_delete_device_issue(self.hass, device_id)
        self._publish({user_id}, WS_EVENT_DEVICE_REVOKED, {"device_id": device_id})
        try:
            await asyncio.sleep(REVOKE_EVENT_GRACE_SECONDS)
        finally:
            # Even when cancelled (Home Assistant stopping): the token must go.
            token = self.hass.auth.async_get_refresh_token(record.refresh_token_id)
            if token is not None and token.user.id == user_id:
                # Home Assistant closes WebSocket connections that use this token.
                self.hass.auth.async_remove_refresh_token(token)
        self.hass.bus.async_fire(
            EVENT_DEVICE_REVOKED, {"device_id": device_id, "user_id": user_id}
        )
