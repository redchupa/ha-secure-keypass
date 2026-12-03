"""Vault operations shared by the HTTP views and the WebSocket commands.

Every write follows the order from PLAN.md §4.5 under a per-vault lock:
check revision → back up the current file (I8) → replace it → save the index
→ publish events. The body is opaque KDBX ciphertext; only the outer header is
read (invariant I1).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
import hashlib
import hmac
import logging
import secrets
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .blob_store import BackupInfo, BlobStore
from .const import (
    COLOR_RE,
    ERR_CHECKSUM_MISMATCH,
    ERR_FORBIDDEN,
    ERR_INVALID_KDBX,
    ERR_INVALID_REQUEST,
    ERR_NOT_FOUND,
    ERR_QUOTA_EXCEEDED,
    ERR_REVISION_CONFLICT,
    ERR_STALE_EPOCH,
    ERR_TOO_LARGE,
    EVENT_VAULT_UPDATED,
    ICON_RE,
    KNOWN_CLIENTS,
    LABEL_MAX_LENGTH,
    MAX_QUICK_UNLOCK_PER_VAULT,
    QUICK_UNLOCK_LABEL_MAX_LENGTH,
    STAT_COUNTS,
    TRASH_RETENTION_DAYS,
    VAULT_ID_RE,
    WS_EVENT_VAULT_DELETED,
    WS_EVENT_VAULT_UPDATED,
)
from .index_store import IndexStore, QuickUnlockRecord, VaultRecord
from .kdbx_header import KdbxHeaderError, KdbxHeaderInfo, parse_kdbx_header

_LOGGER = logging.getLogger(__name__)

type Publisher = Callable[[set[str], str, dict[str, Any]], None]


class VaultError(Exception):
    """An API error with a stable code and HTTP status."""

    def __init__(self, code: str, status: int, **extra: Any) -> None:
        """Create the error; ``extra`` is added to the JSON body."""
        super().__init__(code)
        self.code = code
        self.status = status
        self.extra = extra


@dataclass(frozen=True, slots=True)
class Limits:
    """Configurable limits (options flow)."""

    max_vault_bytes: int
    max_vaults_per_user: int
    backup_keep_recent: int
    backup_keep_days: int


def normalise_label(label: str) -> str:
    """Trim the label and reject empty, long or control-character values."""
    cleaned = " ".join(label.split())
    if not cleaned or len(cleaned) > LABEL_MAX_LENGTH:
        raise VaultError(ERR_INVALID_REQUEST, 400, field="label")
    if not cleaned.isprintable():
        raise VaultError(ERR_INVALID_REQUEST, 400, field="label")
    return cleaned


def normalise_client(client: str | None) -> str:
    """Map the client header to a known value."""
    return client if client in KNOWN_CLIENTS else "unknown"


class VaultManager:
    """Owns the index, the blob store and the per-vault locks."""

    def __init__(
        self,
        hass: HomeAssistant,
        index: IndexStore,
        blobs: BlobStore,
        limits: Limits,
        publish: Publisher,
    ) -> None:
        """Wire the stores together; ``publish`` notifies WS subscribers."""
        self.hass = hass
        self.index = index
        self.blobs = blobs
        self.limits = limits
        self._publish = publish
        self._locks: dict[str, asyncio.Lock] = {}
        self._create_lock = asyncio.Lock()
        # Called after the stored vaults changed (repair issues re-check).
        self.on_change: Callable[[], None] | None = None

    def _lock(self, vault_id: str) -> asyncio.Lock:
        return self._locks.setdefault(vault_id, asyncio.Lock())

    # ---------------------------------------------------------------- reading

    def get_record(self, user_id: str, vault_id: str) -> VaultRecord:
        """Return a record the user may access, else raise 404/403."""
        if not VAULT_ID_RE.fullmatch(vault_id):
            raise VaultError(ERR_NOT_FOUND, 404)
        record = self.index.vaults.get(vault_id)
        if record is None:
            raise VaultError(ERR_NOT_FOUND, 404)
        if not record.can_access(user_id):
            raise VaultError(ERR_FORBIDDEN, 403)
        return record

    def get_owned_record(self, user_id: str, vault_id: str) -> VaultRecord:
        """Like ``get_record`` but only for the owner (rename, delete, restore)."""
        record = self.get_record(user_id, vault_id)
        if record.owner_user_id != user_id:
            raise VaultError(ERR_FORBIDDEN, 403)
        return record

    async def read_blob(self, user_id: str, vault_id: str) -> tuple[VaultRecord, bytes]:
        """Return the record and the current ciphertext."""
        record = self.get_record(user_id, vault_id)
        async with self._lock(vault_id):
            data = await self.hass.async_add_executor_job(
                self.blobs.read_current, vault_id
            )
        return record, data

    async def list_backups(self, user_id: str, vault_id: str) -> list[BackupInfo]:
        """Backups of a vault the user may access."""
        self.get_record(user_id, vault_id)
        return await self.hass.async_add_executor_job(self.blobs.list_backups, vault_id)

    async def read_backup(self, user_id: str, vault_id: str, revision: int) -> bytes:
        """Ciphertext of one backup."""
        self.get_record(user_id, vault_id)
        try:
            return await self.hass.async_add_executor_job(
                self.blobs.read_backup, vault_id, revision
            )
        except (FileNotFoundError, ValueError) as err:
            raise VaultError(ERR_NOT_FOUND, 404) from err

    # ---------------------------------------------------------------- writing

    def _validate_body(self, data: bytes, sha256: str | None) -> KdbxHeaderInfo:
        if len(data) > self.limits.max_vault_bytes:
            raise VaultError(ERR_TOO_LARGE, 413, max_bytes=self.limits.max_vault_bytes)
        if sha256 is not None:
            actual = hashlib.sha256(data).hexdigest()
            if not hmac.compare_digest(actual, sha256.strip().lower()):
                raise VaultError(ERR_CHECKSUM_MISMATCH, 400)
        try:
            return parse_kdbx_header(data)
        except KdbxHeaderError as err:
            raise VaultError(ERR_INVALID_KDBX, 400, reason=str(err)) from err

    async def create(
        self,
        user_id: str,
        label: str,
        data: bytes,
        *,
        sha256: str | None,
        client: str | None,
        device_id: str | None = None,
    ) -> VaultRecord:
        """Store a new vault and return its record (revision 1)."""
        clean_label = normalise_label(label)
        header = self._validate_body(data, sha256)
        async with self._create_lock:
            if self.index.owned_count(user_id) >= self.limits.max_vaults_per_user:
                raise VaultError(
                    ERR_QUOTA_EXCEEDED, 403, max_vaults=self.limits.max_vaults_per_user
                )
            vault_id = secrets.token_hex(16)
            now = dt_util.utcnow().isoformat()
            await self.hass.async_add_executor_job(
                self.blobs.write_current, vault_id, data
            )
            record = VaultRecord(
                vault_id=vault_id,
                owner_user_id=user_id,
                label=clean_label,
                revision=1,
                sha256=hashlib.sha256(data).hexdigest(),
                size=len(data),
                created_at=now,
                updated_at=now,
                kdbx=header.as_dict(),
                updated_by={"client": normalise_client(client), "device_id": device_id},
            )
            self.index.vaults[vault_id] = record
            await self.index.async_save()
        self._notify_updated(record, user_id)
        return record

    async def replace_blob(
        self,
        user_id: str,
        vault_id: str,
        if_match: int,
        data: bytes,
        *,
        sha256: str | None,
        client: str | None,
        device_id: str | None = None,
        credentials_changed: bool = False,
    ) -> VaultRecord:
        """Replace the vault body if ``if_match`` is the current revision.

        ``credentials_changed`` (the client says the new body has a new master
        key) bumps ``credentials_epoch``; quick-unlock bundles of the old key
        are void from then on (PLAN.md §4.10). The server cannot check it: it
        never sees the key.
        """
        record = self.get_record(user_id, vault_id)
        if record.revision != if_match:
            raise VaultError(
                ERR_REVISION_CONFLICT, 412, current_revision=record.revision
            )
        header = self._validate_body(data, sha256)
        async with self._lock(vault_id):
            # Re-check: another upload may have finished while we waited.
            record = self.get_record(user_id, vault_id)
            if record.revision != if_match:
                raise VaultError(
                    ERR_REVISION_CONFLICT, 412, current_revision=record.revision
                )
            if credentials_changed:
                record.credentials_epoch += 1
                # Bundles of the old master key can never open the vault again.
                self.index.drop_quick_unlock(vault_id)
            await self._write_new_revision(record, data, header, client, device_id)
        self._notify_updated(record, user_id)
        return record

    async def restore_backup(
        self, user_id: str, vault_id: str, revision: int, base_revision: int
    ) -> VaultRecord:
        """Make a backup the newest revision (the current file is backed up)."""
        record = self.get_owned_record(user_id, vault_id)
        data = await self.read_backup(user_id, vault_id, revision)
        header = self._validate_body(data, None)
        async with self._lock(vault_id):
            record = self.get_owned_record(user_id, vault_id)
            if record.revision != base_revision:
                raise VaultError(
                    ERR_REVISION_CONFLICT, 412, current_revision=record.revision
                )
            await self._write_new_revision(record, data, header, "panel")
        self._notify_updated(record, user_id)
        return record

    async def _write_new_revision(
        self,
        record: VaultRecord,
        data: bytes,
        header: KdbxHeaderInfo,
        client: str | None,
        device_id: str | None = None,
    ) -> None:
        vault_id = record.vault_id
        await self.hass.async_add_executor_job(
            self.blobs.backup_current, vault_id, record.revision
        )
        await self.hass.async_add_executor_job(self.blobs.write_current, vault_id, data)
        record.revision += 1
        record.sha256 = hashlib.sha256(data).hexdigest()
        record.size = len(data)
        record.updated_at = dt_util.utcnow().isoformat()
        record.kdbx = header.as_dict()
        record.updated_by = {"client": normalise_client(client), "device_id": device_id}
        await self.index.async_save()
        await self._prune_backups(vault_id)

    async def _prune_backups(self, vault_id: str) -> int:
        """Apply the retention policy to one vault; the caller holds its lock."""
        removed = await self.hass.async_add_executor_job(
            self.blobs.prune_backups,
            vault_id,
            self.limits.backup_keep_recent,
            self.limits.backup_keep_days,
            datetime.now(tz=UTC),
        )
        if removed:
            _LOGGER.debug("Pruned %d backups of vault %s", len(removed), vault_id)
        return len(removed)

    async def update_meta(
        self,
        user_id: str,
        vault_id: str,
        *,
        label: str | None = None,
        color: str | None = None,
        icon: str | None = None,
        publish_stats: bool | None = None,
    ) -> VaultRecord:
        """Change label, color, icon or statistics publishing (owner only)."""
        record = self.get_owned_record(user_id, vault_id)
        new_label = normalise_label(label) if label is not None else None
        if color is not None and color != "" and not COLOR_RE.fullmatch(color):
            raise VaultError(ERR_INVALID_REQUEST, 400, field="color")
        if icon is not None and icon != "" and not ICON_RE.fullmatch(icon):
            raise VaultError(ERR_INVALID_REQUEST, 400, field="icon")
        async with self._lock(vault_id):
            if new_label is not None:
                record.label = new_label
            if color is not None:
                record.color = color or None
            if icon is not None:
                record.icon = icon or None
            if publish_stats is not None:
                record.publish_stats = publish_stats
                if not publish_stats:
                    # Turning it off forgets what was published.
                    record.stats = None
            record.updated_at = dt_util.utcnow().isoformat()
            await self.index.async_save()
        self._publish(
            self._audience(record),
            WS_EVENT_VAULT_UPDATED,
            {"vault_id": vault_id, "revision": record.revision, "meta_only": True},
        )
        # Sensors follow the label and the publishing choice.
        self._changed()
        return record

    # ------------------------------------------------------------ statistics

    async def report_stats(
        self,
        user_id: str,
        vault_id: str,
        *,
        revision: int,
        counts: dict[str, int],
        next_expiry: str | None,
    ) -> bool:
        """Keep the statistics a client computed for ``revision`` (M6).

        Accepted only while the owner publishes the vault's statistics. A
        report about an older revision than the stored one changes nothing
        (returns False); a revision the server has not stored is refused.
        """
        record = self.get_record(user_id, vault_id)
        if revision > record.revision:
            raise VaultError(ERR_INVALID_REQUEST, 400, field="revision")
        if any(counts[key] > counts["entries"] for key in STAT_COUNTS):
            raise VaultError(ERR_INVALID_REQUEST, 400, field="entries")
        async with self._lock(vault_id):
            record = self.get_record(user_id, vault_id)
            if not record.publish_stats:
                raise VaultError(ERR_FORBIDDEN, 403)
            stored = record.stats
            if stored is not None and stored.get("revision", 0) > revision:
                return False
            record.stats = {
                "revision": revision,
                **{key: counts[key] for key in STAT_COUNTS},
                "next_expiry": next_expiry,
                "reported_at": dt_util.utcnow().isoformat(),
            }
            await self.index.async_save()
        self._changed()
        return True

    # --------------------------------------------------------------- backups

    async def backup_now(self) -> int:
        """Copy every vault's current file into its backup ring (service).

        Returns how many vaults were backed up. The retention policy runs
        afterwards, and it always keeps the newest backup.
        """
        count = 0
        for vault_id in list(self.index.vaults):
            async with self._lock(vault_id):
                record = self.index.vaults.get(vault_id)
                if record is None:
                    continue
                copied = await self.hass.async_add_executor_job(
                    self.blobs.backup_current, vault_id, record.revision
                )
                if copied:
                    count += 1
                await self._prune_backups(vault_id)
        return count

    async def prune_backups(self) -> int:
        """Apply the retention policy to every vault now (service).

        Returns how many backups were deleted.
        """
        removed = 0
        for vault_id in list(self.index.vaults):
            async with self._lock(vault_id):
                if vault_id in self.index.vaults:
                    removed += await self._prune_backups(vault_id)
        return removed

    async def delete(self, user_id: str, vault_id: str) -> None:
        """Move the vault to the trash (kept 30 days) and drop it from the index."""
        record = self.get_owned_record(user_id, vault_id)
        audience = self._audience(record)
        async with self._lock(vault_id):
            await self.hass.async_add_executor_job(
                self.blobs.move_to_trash, vault_id, datetime.now(tz=UTC)
            )
            self.index.vaults.pop(vault_id, None)
            self.index.drop_quick_unlock(vault_id)
            await self.index.async_save()
        self._locks.pop(vault_id, None)
        self._publish(audience, WS_EVENT_VAULT_DELETED, {"vault_id": vault_id})
        self._changed()

    # ----------------------------------------------------------- quick unlock

    def list_quick_unlock(
        self, user_id: str, vault_id: str | None = None
    ) -> list[QuickUnlockRecord]:
        """The user's panel quick-unlock bundles of the current master keys."""
        if vault_id is not None:
            self.get_record(user_id, vault_id)
        return [
            record
            for record in self.index.quick_unlock_for(user_id, vault_id)
            if (vault := self.index.vaults.get(record.vault_id)) is not None
            and vault.can_access(user_id)
            and vault.credentials_epoch == record.epoch
        ]

    async def put_quick_unlock(
        self,
        user_id: str,
        vault_id: str,
        *,
        credential_id: str,
        label: str,
        prf_salt: str,
        epoch: int,
        bundle: str,
    ) -> QuickUnlockRecord:
        """Store (or replace) the user's bundle for one passkey and vault."""
        clean_label = " ".join(label.split())
        if (
            not clean_label
            or len(clean_label) > QUICK_UNLOCK_LABEL_MAX_LENGTH
            or not clean_label.isprintable()
        ):
            raise VaultError(ERR_INVALID_REQUEST, 400, field="label")
        async with self._lock(vault_id):
            record = self.get_record(user_id, vault_id)
            if epoch != record.credentials_epoch:
                raise VaultError(
                    ERR_STALE_EPOCH, 409, credentials_epoch=record.credentials_epoch
                )
            others = [
                item
                for item in self.index.quick_unlock_for(user_id, vault_id)
                if item.credential_id != credential_id
            ]
            if len(others) >= MAX_QUICK_UNLOCK_PER_VAULT:
                raise VaultError(
                    ERR_QUOTA_EXCEEDED, 403, max_passkeys=MAX_QUICK_UNLOCK_PER_VAULT
                )
            stored = QuickUnlockRecord(
                user_id=user_id,
                vault_id=vault_id,
                credential_id=credential_id,
                label=clean_label,
                prf_salt=prf_salt,
                epoch=epoch,
                bundle=bundle,
                created_at=dt_util.utcnow().isoformat(),
            )
            self.index.quick_unlock = [
                item
                for item in self.index.quick_unlock
                if not (
                    item.user_id == user_id
                    and item.vault_id == vault_id
                    and item.credential_id == credential_id
                )
            ]
            self.index.quick_unlock.append(stored)
            await self.index.async_save()
        return stored

    async def delete_quick_unlock(
        self, user_id: str, vault_id: str, credential_id: str
    ) -> None:
        """Forget the user's bundle for one passkey (no error if absent)."""
        async with self._lock(vault_id):
            before = len(self.index.quick_unlock)
            self.index.quick_unlock = [
                item
                for item in self.index.quick_unlock
                if not (
                    item.user_id == user_id
                    and item.vault_id == vault_id
                    and item.credential_id == credential_id
                )
            ]
            if len(self.index.quick_unlock) != before:
                await self.index.async_save()

    async def purge_trash(self) -> list[str]:
        """Remove trashed vaults past the retention period."""
        return await self.hass.async_add_executor_job(
            self.blobs.purge_trash, datetime.now(tz=UTC), TRASH_RETENTION_DAYS
        )

    # ----------------------------------------------------------------- events

    @staticmethod
    def _audience(record: VaultRecord) -> set[str]:
        return {record.owner_user_id, *record.members}

    def _changed(self) -> None:
        if self.on_change is not None:
            self.on_change()

    def _notify_updated(self, record: VaultRecord, user_id: str) -> None:
        self._changed()
        client = record.updated_by.get("client")
        self._publish(
            self._audience(record),
            WS_EVENT_VAULT_UPDATED,
            {
                "vault_id": record.vault_id,
                "revision": record.revision,
                "client": client,
            },
        )
        # Ids and revisions only: never labels or contents (invariant I6).
        self.hass.bus.async_fire(
            EVENT_VAULT_UPDATED,
            {
                "vault_id": record.vault_id,
                "revision": record.revision,
                "user_id": user_id,
                "client": client,
            },
        )
