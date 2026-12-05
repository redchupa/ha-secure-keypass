"""Shared vaults (PLAN.md M9): sharing keys, envelopes and members.

A Home Assistant user who shares registers the public half of an X25519
sharing key. A shared vault's master password is a random vault key; the
owner's browser seals it to the owner and to every member with HPKE
(RFC 9180) and the server keeps these envelopes. The server cannot open
them: the private halves stay inside the users' own vaults (invariant I1).

The server checks shapes and bookkeeping only: who is a member, that an
envelope names the keys the server lists, and that a new vault key reaches
exactly the owner and the current members. It is not trusted with keys
either: clients pin the keys they seal to and the owner keys they accept
(``packages/core/src/sharing``), and people compare key fingerprints, so a
server that swapped a public key is noticed.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .const import (
    ERR_FORBIDDEN,
    ERR_IDENTITY_EXISTS,
    ERR_IDENTITY_MISMATCH,
    ERR_IDENTITY_VAULT,
    ERR_NO_IDENTITY,
    ERR_NOT_FOUND,
    ERR_NOT_SHARED,
    ERR_QUOTA_EXCEEDED,
    ERR_STALE_EPOCH,
    MAX_SHARE_MEMBERS,
    WS_EVENT_VAULT_ADDED,
    WS_EVENT_VAULT_DELETED,
    WS_EVENT_VAULT_UPDATED,
)
from .envelopes import invalid, key_id_of, stamped
from .errors import VaultError
from .index_store import IdentityRecord, IndexStore
from .vault_manager import VaultManager, audience

type Publisher = Callable[[set[str], str, dict[str, Any]], None]


class SharingManager:
    """Sharing keys, the directory of people to share with, and members."""

    def __init__(
        self, hass: HomeAssistant, manager: VaultManager, publish: Publisher
    ) -> None:
        """Work on the vault manager's index and locks."""
        self.hass = hass
        self.manager = manager
        self.index: IndexStore = manager.index
        self._publish = publish
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------ identities

    def identity(self, user_id: str) -> IdentityRecord | None:
        """The user's registered sharing key, if any."""
        return self.index.identities.get(user_id)

    async def set_identity(
        self,
        user_id: str,
        *,
        key_id: str,
        public_key: str,
        vault_id: str,
        replace: bool,
    ) -> IdentityRecord:
        """Register the user's sharing key, kept in their unshared vault ``vault_id``.

        Registering the same key again records where it is kept now. A
        different key needs ``replace``: envelopes sealed to the old one stop
        opening for this user, and owners see the change.
        """
        if key_id_of(public_key) != key_id:
            raise invalid("key_id")
        async with self._lock, self.manager.vault_lock(vault_id):
            vault = self.manager.get_owned_record(user_id, vault_id)
            if vault.is_shared:
                # Members would receive the private half with the vault.
                raise VaultError(ERR_IDENTITY_VAULT, 409)
            current = self.index.identities.get(user_id)
            if current is not None and current.key_id == key_id:
                current.vault_id = vault_id
                record = current
            elif current is not None and not replace:
                raise VaultError(ERR_IDENTITY_EXISTS, 409, key_id=current.key_id)
            else:
                record = IdentityRecord(
                    user_id=user_id,
                    key_id=key_id,
                    public_key=public_key,
                    vault_id=vault_id,
                    created_at=dt_util.utcnow().isoformat(),
                )
                self.index.identities[user_id] = record
            await self.index.async_save()
        return record

    async def delete_identity(self, user_id: str) -> None:
        """Forget the user's sharing key: they leave the directory."""
        async with self._lock:
            if self.index.identities.pop(user_id, None) is not None:
                await self.index.async_save()

    async def _names(self) -> dict[str, str]:
        """Display names of the active people (not system users)."""
        return {
            user.id: user.name or ""
            for user in await self.hass.auth.async_get_users()
            if user.is_active and not user.system_generated
        }

    async def directory(self, user_id: str) -> list[dict[str, Any]]:
        """People with a sharing key the user can add, by name.

        Registering a key is what puts a name here (it is documented as such).
        """
        names = await self._names()
        people = [
            {
                "user_id": other,
                "name": names[other],
                "key_id": record.key_id,
                "public_key": record.public_key,
            }
            for other, record in self.index.identities.items()
            if other != user_id and other in names
        ]
        return sorted(
            people, key=lambda item: (item["name"].casefold(), item["user_id"])
        )

    # --------------------------------------------------------------- members

    async def members(self, user_id: str, vault_id: str) -> dict[str, Any]:
        """Who shares a vault: names, the keys their envelopes are sealed to
        and their current sharing keys (a difference means "add again")."""
        record = self.manager.get_record(user_id, vault_id)
        if not record.is_shared:
            raise VaultError(ERR_NOT_SHARED, 409)
        names = await self._names()

        def person(other: str) -> dict[str, Any]:
            envelope = record.envelopes.get(other) or {}
            identity = self.index.identities.get(other)
            return {
                "user_id": other,
                "name": names.get(other, ""),
                "key_id": envelope.get("key_id"),
                "sealed_at": envelope.get("created_at"),
                "identity": (
                    {"key_id": identity.key_id, "public_key": identity.public_key}
                    if identity is not None
                    else None
                ),
            }

        return {
            "vault_id": vault_id,
            "owner": person(record.owner_user_id),
            "members": [person(member) for member in record.members],
            "credentials_epoch": record.credentials_epoch,
            "rotation_needed": record.rotation_needed,
            "max_members": MAX_SHARE_MEMBERS,
        }

    async def add_member(
        self, user_id: str, vault_id: str, member_id: str, envelope: dict[str, Any]
    ) -> None:
        """The owner seals the current vault key to a person (or re-seals it
        to their new key). The envelope must name that person's registered
        key and come from the owner's."""
        user = await self.hass.auth.async_get_user(member_id)
        async with self.manager.vault_lock(vault_id):
            record = self.manager.get_owned_record(user_id, vault_id)
            if not record.is_shared:
                raise VaultError(ERR_NOT_SHARED, 409)
            if member_id == record.owner_user_id:
                raise invalid("user_id")
            if user is None or not user.is_active or user.system_generated:
                raise VaultError(ERR_NOT_FOUND, 404)
            identity = self.index.identities.get(member_id)
            owner_identity = self.index.identities.get(user_id)
            if identity is None or owner_identity is None:
                raise VaultError(ERR_NO_IDENTITY, 409)
            if (
                envelope["key_id"] != identity.key_id
                or envelope["sender_key_id"] != owner_identity.key_id
                or envelope["sender_public_key"] != owner_identity.public_key
            ):
                raise VaultError(ERR_IDENTITY_MISMATCH, 409)
            if envelope["epoch"] != record.credentials_epoch:
                raise VaultError(
                    ERR_STALE_EPOCH, 409, credentials_epoch=record.credentials_epoch
                )
            joined = member_id not in record.members
            if joined and len(record.members) >= MAX_SHARE_MEMBERS:
                raise VaultError(ERR_QUOTA_EXCEEDED, 403, max_members=MAX_SHARE_MEMBERS)
            if joined:
                record.members.append(member_id)
            record.envelopes.update(stamped({member_id: envelope}))
            await self.index.async_save()
        if joined:
            self._publish({member_id}, WS_EVENT_VAULT_ADDED, {"vault_id": vault_id})
        self._publish(
            audience(record) - ({member_id} if joined else set()),
            WS_EVENT_VAULT_UPDATED,
            {"vault_id": vault_id, "revision": record.revision, "meta_only": True},
        )

    async def remove_member(self, user_id: str, vault_id: str, member_id: str) -> bool:
        """The owner removes a member, or a member leaves.

        The server refuses the member at once; the owner's client then
        rotates the vault key (``rotation_needed``), so later changes are
        written with a key the member never had. Returns ``rotation_needed``.
        """
        async with self.manager.vault_lock(vault_id):
            record = self.manager.get_record(user_id, vault_id)
            if not record.is_shared:
                raise VaultError(ERR_NOT_SHARED, 409)
            if member_id == record.owner_user_id:
                # The owner deletes the vault instead.
                raise invalid("user_id")
            if user_id not in (record.owner_user_id, member_id):
                raise VaultError(ERR_FORBIDDEN, 403)
            if member_id not in record.members:
                raise VaultError(ERR_NOT_FOUND, 404)
            record.members.remove(member_id)
            record.envelopes.pop(member_id, None)
            record.rotation_needed = True
            self.index.drop_quick_unlock(vault_id, member_id)
            await self.index.async_save()
        # For the person removed the vault is gone: their clients lock it and
        # drop their cached copy.
        self._publish({member_id}, WS_EVENT_VAULT_DELETED, {"vault_id": vault_id})
        self._publish(
            audience(record),
            WS_EVENT_VAULT_UPDATED,
            {"vault_id": vault_id, "revision": record.revision, "meta_only": True},
        )
        return record.rotation_needed
