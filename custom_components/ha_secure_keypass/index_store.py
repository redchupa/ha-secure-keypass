"""Vault index and per-user preferences, kept in a private ``Store``.

The index holds metadata only: ids, owner, label, revision, checksum and the
encryption settings read from the outer KDBX header. It never contains vault
contents, master passwords or keys (invariant I1). Shared vaults (M9) add
public keys and envelopes: vault keys sealed in the browser to a member's
public key, which the server cannot open. Backups are not listed here; the
backup folder on disk is the source of truth for them.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

from .const import STORAGE_KEY, STORAGE_VERSION

DEFAULT_GENERATOR_PREFS: dict[str, Any] = {
    "type": "password",
    "length": 20,
    "lower": True,
    "upper": True,
    "numbers": True,
    "special": True,
    "eascii": False,
    "advanced": False,
    "braces": False,
    "punctuation": False,
    "quotes": False,
    "dashes": False,
    "math": False,
    "logograms": False,
    "additional": "",
    "excluded": "",
    "exclude_look_alike": True,
    "every_group": True,
    "word_count": 7,
    "separator": " ",
    "word_case": "lower",
}

# Panel preferences per Home Assistant user (KeePassXC application settings;
# none of them is a secret).
DEFAULT_PREFS: dict[str, Any] = {
    "language": "auto",
    "auto_lock_minutes": 15,
    "lock_on_hidden_minutes": 5,
    "clipboard_clear_seconds": 10,
    "table_columns": ["created", "title", "url", "userName", "password"],
    "show_preview": True,
    "hide_usernames": False,
    "hide_notes": False,
    "hide_password_preview": True,
    "hide_totp_preview": False,
    "copy_on_double_click": False,
    "confirm_recycle": True,
    "clear_search_minutes": 0,
    "expiring_days": 3,
    "autogenerate_password": True,
    "autocomplete_usernames": True,
    "generator": DEFAULT_GENERATOR_PREFS,
    # M7: denser rows; cover the vault while the window is inactive.
    "compact": False,
    "hide_when_inactive": False,
    # M11: appearance (themes in packages/core/src/theme).
    "theme": "ha",
    "theme_light": "paper",
    "theme_dark": "midnight",
    "accent": "",
    "radius": "normal",
    "density": "normal",
    "font_scale": 100,
    "list_style": "rows",
    "animations": True,
    # M11 step 4: header band, glass, sidebar sections, the user's own themes.
    "hero_style": "gradient",
    "glass": False,
    "sidebar_sections": ["quick", "groups", "types", "tags", "searches", "bin"],
    "custom_themes": [],
}

# What the browser extension follows of the panel's look (M11 step 4).
LOOK_KEYS = ("theme", "theme_light", "theme_dark", "density", "compact")


def _count(value: Any) -> int:
    """A stored counter; anything else reads as zero."""
    return value if type(value) is int and value >= 0 else 0


@dataclass(slots=True)
class VaultRecord:
    """Metadata of one vault."""

    vault_id: str
    owner_user_id: str
    label: str
    revision: int
    sha256: str
    size: int
    created_at: str
    updated_at: str
    kdbx: dict[str, Any]
    color: str | None = None
    icon: str | None = None
    updated_by: dict[str, str | None] = field(default_factory=dict)
    credentials_epoch: int = 0
    members: list[str] = field(default_factory=list)
    # M6: the owner publishes the vault's statistics as sensors.
    publish_stats: bool = False
    # The last counts a client reported (``stats/report``): the revision they
    # describe, the counts and the next expiry. Kept for the sensors only.
    stats: dict[str, Any] | None = None
    # M9: a shared vault has one envelope per user (the owner and every
    # member): the vault key sealed to that user's sharing key, by user id.
    envelopes: dict[str, dict[str, Any]] = field(default_factory=dict)
    # A member left or was removed: the owner's client rotates the vault key.
    rotation_needed: bool = False
    # First revision of the current ``credentials_epoch``: older backups were
    # written with an earlier key.
    epoch_revision: int = 0

    @property
    def is_shared(self) -> bool:
        """Shared vaults carry envelopes; others are opened with a password."""
        return bool(self.envelopes)

    def can_access(self, user_id: str) -> bool:
        """Owner and members may read and write the vault body."""
        return user_id == self.owner_user_id or user_id in self.members

    def as_dict(self) -> dict[str, Any]:
        """Serialisable form for storage."""
        return asdict(self)

    def public(self, viewer: str) -> dict[str, Any]:
        """What the APIs return to ``viewer``.

        No stored statistics, and of the envelopes only the viewer's own.
        """
        data = asdict(self)
        for private in ("stats", "envelopes", "rotation_needed", "epoch_revision"):
            data.pop(private)
        data["share"] = self.share_info(viewer)
        return data

    def share_info(self, viewer: str) -> dict[str, Any] | None:
        """The viewer's view of the sharing: role, own envelope, rotation flag."""
        if not self.is_shared:
            return None
        envelope = self.envelopes.get(viewer)
        return {
            "role": "owner" if viewer == self.owner_user_id else "member",
            "envelope": public_envelope(envelope) if envelope else None,
            "rotation_needed": self.rotation_needed,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> VaultRecord:
        """Rebuild a record from storage, ignoring unknown keys."""
        known = {name: data[name] for name in cls.__dataclass_fields__ if name in data}
        return cls(**known)


def public_envelope(envelope: dict[str, Any]) -> dict[str, Any]:
    """An envelope as clients see it (without the server's own time stamp)."""
    return {key: value for key, value in envelope.items() if key != "created_at"}


@dataclass(slots=True)
class IdentityRecord:
    """The public half of a user's sharing key (M9).

    ``vault_id`` names the user's own vault that holds the private half: it
    may not be shared, so the private key never reaches a member.
    """

    user_id: str
    key_id: str
    public_key: str
    vault_id: str
    created_at: str

    def as_dict(self) -> dict[str, Any]:
        """Serialisable form for storage."""
        return asdict(self)

    def public(self) -> dict[str, Any]:
        """What the owner's clients receive (no user id)."""
        data = asdict(self)
        data.pop("user_id")
        return data

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> IdentityRecord:
        """Rebuild a record from storage, ignoring unknown keys."""
        known = {name: data[name] for name in cls.__dataclass_fields__ if name in data}
        return cls(**known)


@dataclass(slots=True)
class DeviceRecord:
    """A connected browser (PLAN.md §4.9).

    ``refresh_token_id`` is the id of the Home Assistant refresh token the
    device signed in with, not the token itself; it lets the owner revoke the
    device. It is never sent to clients.
    """

    device_id: str
    user_id: str
    refresh_token_id: str
    name: str
    client: str
    created_at: str
    client_version: str | None = None

    def as_dict(self) -> dict[str, Any]:
        """Serialisable form for storage."""
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> DeviceRecord:
        """Rebuild a record from storage, ignoring unknown keys."""
        known = {name: data[name] for name in cls.__dataclass_fields__ if name in data}
        return cls(**known)


@dataclass(slots=True)
class QuickUnlockRecord:
    """A panel quick-unlock bundle of one user for one vault (PLAN.md §4.10).

    ``bundle`` is ciphertext sealed in the browser with a key derived from a
    passkey's PRF output; the server cannot open it. ``credential_id`` and
    ``prf_salt`` are public WebAuthn values, useless without the
    authenticator. ``epoch`` is the vault's ``credentials_epoch`` at sealing
    time: a new master key voids the bundle and the record is deleted.
    """

    user_id: str
    vault_id: str
    credential_id: str
    label: str
    prf_salt: str
    epoch: int
    bundle: str
    created_at: str

    def as_dict(self) -> dict[str, Any]:
        """Serialisable form for storage."""
        return asdict(self)

    def public(self) -> dict[str, Any]:
        """What the owner's panel receives (no user id)."""
        data = asdict(self)
        data.pop("user_id")
        return data

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> QuickUnlockRecord:
        """Rebuild a record from storage, ignoring unknown keys."""
        known = {name: data[name] for name in cls.__dataclass_fields__ if name in data}
        return cls(**known)


class IndexStore:
    """Async access to the index; callers hold the vault lock while mutating."""

    def __init__(self, hass: HomeAssistant) -> None:
        """Create the private store (``.storage/ha_secure_keypass``)."""
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY, private=True, atomic_writes=True
        )
        self.vaults: dict[str, VaultRecord] = {}
        self.prefs: dict[str, dict[str, Any]] = {}
        self.devices: dict[str, DeviceRecord] = {}
        self.quick_unlock: list[QuickUnlockRecord] = []
        # M9 sharing keys (public halves), by user id.
        self.identities: dict[str, IdentityRecord] = {}
        # "Lock all" requests: one count for the admin service (every user)
        # and one per user for their own. A panel or extension that was not
        # listening when one came sees the sum move and locks (docs/PROTOCOL.md §7).
        self.lock_seq_all = 0
        self.lock_seq_users: dict[str, int] = {}

    async def async_load(self) -> None:
        """Load the index from disk."""
        data = await self._store.async_load() or {}
        self.vaults = {
            vault_id: VaultRecord.from_dict(record)
            for vault_id, record in data.get("vaults", {}).items()
        }
        self.prefs = {
            user_id: dict(prefs) for user_id, prefs in data.get("prefs", {}).items()
        }
        self.devices = {
            device_id: DeviceRecord.from_dict(record)
            for device_id, record in data.get("devices", {}).items()
        }
        self.quick_unlock = [
            QuickUnlockRecord.from_dict(record)
            for record in data.get("quick_unlock", [])
        ]
        self.identities = {
            user_id: IdentityRecord.from_dict(record)
            for user_id, record in data.get("identities", {}).items()
        }
        self.lock_seq_all = _count(data.get("lock_seq_all"))
        self.lock_seq_users = {
            user_id: _count(count)
            for user_id, count in data.get("lock_seq_users", {}).items()
        }

    async def async_save(self) -> None:
        """Write the index to disk now (atomic)."""
        await self._store.async_save(
            {
                "vaults": {
                    vault_id: record.as_dict()
                    for vault_id, record in self.vaults.items()
                },
                "prefs": self.prefs,
                "devices": {
                    device_id: record.as_dict()
                    for device_id, record in self.devices.items()
                },
                "quick_unlock": [record.as_dict() for record in self.quick_unlock],
                "identities": {
                    user_id: record.as_dict()
                    for user_id, record in self.identities.items()
                },
                "lock_seq_all": self.lock_seq_all,
                "lock_seq_users": self.lock_seq_users,
            }
        )

    def lock_seq_for(self, user_id: str) -> int:
        """Lock requests that reached the user so far; it only ever grows."""
        return self.lock_seq_all + self.lock_seq_users.get(user_id, 0)

    def count_lock_request(self, user_id: str | None = None) -> None:
        """Count a lock request: of every user (the service) or of one user."""
        if user_id is None:
            self.lock_seq_all += 1
        else:
            self.lock_seq_users[user_id] = self.lock_seq_users.get(user_id, 0) + 1

    def quick_unlock_for(
        self, user_id: str, vault_id: str | None = None
    ) -> list[QuickUnlockRecord]:
        """The user's quick-unlock records (of one vault), oldest first."""
        return sorted(
            (
                record
                for record in self.quick_unlock
                if record.user_id == user_id
                and (vault_id is None or record.vault_id == vault_id)
            ),
            key=lambda record: record.created_at,
        )

    def drop_quick_unlock(self, vault_id: str, user_id: str | None = None) -> int:
        """Forget the quick-unlock records of a vault (of all users, or one)."""
        before = len(self.quick_unlock)
        self.quick_unlock = [
            record
            for record in self.quick_unlock
            if record.vault_id != vault_id
            or (user_id is not None and record.user_id != user_id)
        ]
        return before - len(self.quick_unlock)

    def devices_for_user(self, user_id: str) -> list[DeviceRecord]:
        """Devices registered by the user, oldest first."""
        return sorted(
            (record for record in self.devices.values() if record.user_id == user_id),
            key=lambda record: record.created_at,
        )

    def vaults_for_user(self, user_id: str) -> list[VaultRecord]:
        """Vaults the user owns or is a member of, oldest first."""
        return sorted(
            (record for record in self.vaults.values() if record.can_access(user_id)),
            key=lambda record: record.created_at,
        )

    def identity_vault_ids(self) -> set[str]:
        """Vaults that hold someone's sharing key: they may not be shared."""
        return {record.vault_id for record in self.identities.values()}

    def sharing_counts(self) -> dict[str, int]:
        """Numbers for diagnostics: shared vaults, memberships, sharing keys."""
        shared = [record for record in self.vaults.values() if record.is_shared]
        return {
            "shared_vaults": len(shared),
            "memberships": sum(len(record.members) for record in shared),
            "sharing_keys": len(self.identities),
        }

    def owned_count(self, user_id: str) -> int:
        """Number of vaults owned by the user (quota)."""
        return sum(
            1 for record in self.vaults.values() if record.owner_user_id == user_id
        )

    def prefs_for_user(self, user_id: str) -> dict[str, Any]:
        """Stored preferences merged over the defaults (copies, safe to change)."""
        stored = self.prefs.get(user_id, {})
        prefs = {**DEFAULT_PREFS, **stored}
        prefs["table_columns"] = list(prefs["table_columns"])
        prefs["generator"] = {**DEFAULT_GENERATOR_PREFS, **stored.get("generator", {})}
        prefs["sidebar_sections"] = list(prefs["sidebar_sections"])
        prefs["custom_themes"] = [dict(theme) for theme in prefs["custom_themes"]]
        return prefs

    def look_for_user(self, user_id: str) -> dict[str, Any]:
        """The user's theme and density, for the browser extension (no secrets).

        Only the user's own themes that the theme settings use come along.
        """
        prefs = self.prefs_for_user(user_id)
        look = {key: prefs[key] for key in LOOK_KEYS}
        used = {look["theme"], look["theme_light"], look["theme_dark"]}
        look["custom_themes"] = [
            theme for theme in prefs["custom_themes"] if f"custom:{theme['id']}" in used
        ]
        return look
