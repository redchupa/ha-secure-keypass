"""Vault operations shared by the HTTP views and the WebSocket commands.

Every write follows the order from PLAN.md §4.5 under a per-vault lock:
check revision → back up the current file (I8) → replace it → save the index
→ publish events. The body is opaque KDBX ciphertext; only the outer header is
read (invariant I1). Shared vaults (M9) carry envelopes: the vault key sealed
in the owner's browser to each member, which the server cannot open.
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
    ERR_ENVELOPES_REQUIRED,
    ERR_FORBIDDEN,
    ERR_IDENTITY_VAULT,
    ERR_INVALID_KDBX,
    ERR_INVALID_REQUEST,
    ERR_NOT_FOUND,
    ERR_QUOTA_EXCEEDED,
    ERR_REVISION_CONFLICT,
    ERR_SHARED_VAULT,
    ERR_STALE_EPOCH,
    ERR_TOO_LARGE,
    ERR_VAULT_EXISTS,
    EVENT_VAULT_UPDATED,
    ICON_RE,
    KNOWN_CLIENTS,
    LABEL_MAX_LENGTH,
    MAX_QUICK_UNLOCK_PER_VAULT,
    QUICK_UNLOCK_LABEL_MAX_LENGTH,
    STAT_COUNTS,
    STAT_SCORE,
    TRASH_RETENTION_DAYS,
    VAULT_ID_RE,
    WS_EVENT_VAULT_DELETED,
    WS_EVENT_VAULT_UPDATED,
)
from .envelopes import check_envelopes, stamped
from .errors import VaultError
from .index_store import IndexStore, QuickUnlockRecord, VaultRecord
from .kdbx_header import KdbxHeaderError, KdbxHeaderInfo, parse_kdbx_header

_LOGGER = logging.getLogger(__name__)

type Publisher = Callable[[set[str], str, dict[str, Any]], None]

__all__ = ["Limits", "VaultError", "VaultManager", "audience"]


def audience(record: VaultRecord) -> set[str]:
    """The users who hear about a vault: its owner and members."""
    return {record.owner_user_id, *record.members}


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

    def vault_lock(self, vault_id: str) -> asyncio.Lock:
        """The lock every change of one vault's record holds (sharing too)."""
        return self._lock(vault_id)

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
        envelopes: dict[str, dict[str, Any]] | None = None,
        vault_id: str | None = None,
    ) -> VaultRecord:
        """Store a new vault and return its record (revision 1).

        With ``envelopes`` the vault is shared from the start (M9): its
        master password is a vault key, sealed so far to the owner alone.
        Its id then comes from the owner's browser (``vault_id``), because
        the envelope names the vault it opens.
        """
        clean_label = normalise_label(label)
        header = self._validate_body(data, sha256)
        async with self._create_lock:
            if self.index.owned_count(user_id) >= self.limits.max_vaults_per_user:
                raise VaultError(
                    ERR_QUOTA_EXCEEDED, 403, max_vaults=self.limits.max_vaults_per_user
                )
            if envelopes is not None:
                check_envelopes(
                    envelopes,
                    owner_id=user_id,
                    owner_identity=self.index.identities.get(user_id),
                    members=[],
                    epoch=0,
                    sealed_to={},
                )
            if vault_id is None:
                vault_id = secrets.token_hex(16)
            elif await self._id_taken(vault_id):
                raise VaultError(ERR_VAULT_EXISTS, 409)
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
                envelopes=stamped(envelopes) if envelopes else {},
                epoch_revision=1,
            )
            self.index.vaults[vault_id] = record
            await self.index.async_save()
        self._notify_updated(record, user_id)
        return record

    async def _id_taken(self, vault_id: str) -> bool:
        """A vault (or its folder) already uses this id."""
        if vault_id in self.index.vaults:
            return True
        return await self.hass.async_add_executor_job(self.blobs.exists, vault_id)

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
        envelopes: dict[str, dict[str, Any]] | None = None,
    ) -> VaultRecord:
        """Replace the vault body if ``if_match`` is the current revision.

        ``credentials_changed`` (the client says the new body has a new master
        key) bumps ``credentials_epoch``; quick-unlock bundles of the old key
        are void from then on (PLAN.md §4.10). The server cannot check it: it
        never sees the key.

        Shared vaults (M9): only the owner changes the key, and the upload
        carries the envelopes of the new key for the owner and every member
        (``envelopes``). Sending envelopes for an unshared vault shares it.
        An owner without members may change the key without envelopes: the
        vault stops being shared.
        """
        record = self.get_record(user_id, vault_id)
        if record.revision != if_match:
            raise VaultError(
                ERR_REVISION_CONFLICT, 412, current_revision=record.revision
            )
        if envelopes is not None and not credentials_changed:
            raise VaultError(ERR_INVALID_REQUEST, 400, field="envelopes")
        header = self._validate_body(data, sha256)
        async with self._lock(vault_id):
            # Re-check: another upload may have finished while we waited.
            record = self.get_record(user_id, vault_id)
            if record.revision != if_match:
                raise VaultError(
                    ERR_REVISION_CONFLICT, 412, current_revision=record.revision
                )
            if credentials_changed:
                self._check_new_key(record, user_id, envelopes)
            apply = None
            if credentials_changed:

                def apply() -> None:
                    record.credentials_epoch += 1
                    record.epoch_revision = record.revision
                    record.envelopes = stamped(envelopes) if envelopes else {}
                    record.rotation_needed = False
                    # Bundles of the old master key can never open the vault again.
                    self.index.drop_quick_unlock(vault_id)

            await self._write_new_revision(
                record, data, header, client, device_id, apply=apply
            )
        self._notify_updated(record, user_id)
        return record

    def _check_new_key(
        self,
        record: VaultRecord,
        user_id: str,
        envelopes: dict[str, dict[str, Any]] | None,
    ) -> None:
        """Who may change the key of ``record``, and with which envelopes."""
        is_owner = user_id == record.owner_user_id
        if envelopes is not None:
            if not is_owner:
                raise VaultError(ERR_FORBIDDEN, 403)
            if record.vault_id in self.index.identity_vault_ids():
                # Members would receive the owner's private sharing key.
                raise VaultError(ERR_IDENTITY_VAULT, 409)
            check_envelopes(
                envelopes,
                owner_id=user_id,
                owner_identity=self.index.identities.get(user_id),
                members=record.members,
                epoch=record.credentials_epoch + 1,
                sealed_to=record.envelopes,
            )
        elif record.is_shared:
            # A member's new password would lock everyone else out.
            if not is_owner:
                raise VaultError(ERR_FORBIDDEN, 403)
            if record.members:
                raise VaultError(ERR_ENVELOPES_REQUIRED, 409)

    async def restore_backup(
        self,
        user_id: str,
        vault_id: str,
        revision: int,
        base_revision: int,
        *,
        client: str = "panel",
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
            if record.is_shared and revision < record.epoch_revision:
                # Written with an earlier vault key that no envelope holds:
                # nobody could open the vault afterwards (M9).
                raise VaultError(
                    ERR_STALE_EPOCH, 409, credentials_epoch=record.credentials_epoch
                )
            await self._write_new_revision(record, data, header, client)
        self._notify_updated(record, user_id)
        return record

    async def _write_new_revision(
        self,
        record: VaultRecord,
        data: bytes,
        header: KdbxHeaderInfo,
        client: str | None,
        device_id: str | None = None,
        *,
        apply: Callable[[], None] | None = None,
    ) -> None:
        """Back up, write the file, then update the record and save the index.

        ``apply`` changes more of the record once the file is written.
        """
        vault_id = record.vault_id
        await self.hass.async_add_executor_job(
            self.blobs.backup_current, vault_id, record.revision
        )
        await self.hass.async_add_executor_job(self.blobs.write_current, vault_id, data)
        record.revision += 1
        if apply is not None:
            apply()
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
            audience(record),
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
        score: int | None = None,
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
                STAT_SCORE: score,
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
        async with self._lock(vault_id):
            record = self.get_owned_record(user_id, vault_id)
            listeners = audience(record)
            await self.hass.async_add_executor_job(
                self.blobs.move_to_trash, vault_id, datetime.now(tz=UTC)
            )
            self.index.vaults.pop(vault_id, None)
            self.index.drop_quick_unlock(vault_id)
            # The sharing key kept in this vault is gone with it (M9).
            for holder, identity in list(self.index.identities.items()):
                if identity.vault_id == vault_id:
                    del self.index.identities[holder]
            await self.index.async_save()
        self._locks.pop(vault_id, None)
        self._publish(listeners, WS_EVENT_VAULT_DELETED, {"vault_id": vault_id})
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
            if record.is_shared:
                # A shared vault opens with the user's sharing key (M9).
                raise VaultError(ERR_SHARED_VAULT, 409)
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

    def _changed(self) -> None:
        if self.on_change is not None:
            self.on_change()

    def _notify_updated(self, record: VaultRecord, user_id: str) -> None:
        self._changed()
        client = record.updated_by.get("client")
        self._publish(
            audience(record),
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
