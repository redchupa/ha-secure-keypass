"""Vault key envelopes (PLAN.md M9): their shapes and the checks the server runs.

An envelope is a vault key sealed in the owner's browser to one user's
sharing key (HPKE, RFC 9180). The server stores envelopes and cannot open
them (invariant I1); it checks their shape and that a new vault key reaches
the right people (``check_envelopes``).
"""

from __future__ import annotations

import base64
import binascii
from collections.abc import Callable
import hashlib
import json
import re
from typing import Any, Final

from homeassistant.util import dt as dt_util
import voluptuous as vol

from .const import (
    ENVELOPE_CT_RE,
    ERR_IDENTITY_MISMATCH,
    ERR_INVALID_REQUEST,
    ERR_MEMBERS_CHANGED,
    ERR_NO_IDENTITY,
    ERR_STALE_EPOCH,
    KEY_ID_INFO,
    KEY_ID_RE,
    MAX_EPOCH,
    MAX_SHARE_MEMBERS,
    PUBLIC_KEY_RE,
    USER_ID_RE,
)
from .errors import VaultError
from .index_store import IdentityRecord

B64URL_RE: Final = re.compile(r"^[A-Za-z0-9_-]+$")
# Eleven envelopes are about 4.5 kB of header; aiohttp refuses fields above 8 kB.
MAX_ENVELOPES_HEADER: Final = 8190


def _matching(pattern: re.Pattern[str], what: str) -> Callable[[Any], str]:
    """A validator for text that matches ``pattern`` as a whole."""

    def check(value: Any) -> str:
        if not isinstance(value, str) or not pattern.fullmatch(value):
            raise vol.Invalid(f"expected {what}")
        return value

    return check


def whole_number(value: Any) -> int:
    """A key epoch: a whole number, never a boolean or text."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise vol.Invalid("expected a whole number")
    if not 0 <= value <= MAX_EPOCH:
        raise vol.Invalid("number out of range")
    return value


USER_ID = _matching(USER_ID_RE, "a user id")
KEY_ID = _matching(KEY_ID_RE, "a key id")
PUBLIC_KEY = _matching(PUBLIC_KEY_RE, "a 32-byte public key")
ENVELOPE_CT = _matching(ENVELOPE_CT_RE, "a sealed vault key")

# A vault key sealed to one user: whose key it is sealed to, who sealed it,
# the vault's key epoch, the HPKE encapsulated key and the ciphertext.
ENVELOPE_SCHEMA = vol.Schema(
    {
        vol.Required("key_id"): KEY_ID,
        vol.Required("sender_key_id"): KEY_ID,
        vol.Required("sender_public_key"): PUBLIC_KEY,
        vol.Required("epoch"): whole_number,
        vol.Required("enc"): PUBLIC_KEY,
        vol.Required("ct"): ENVELOPE_CT,
    }
)


def invalid(field: str) -> VaultError:
    """A 400 ``invalid_request`` naming the bad field."""
    return VaultError(ERR_INVALID_REQUEST, 400, field=field)


def public_key_bytes(public_key: str) -> bytes:
    """The 32 bytes of a canonical unpadded base64url public key."""
    if not PUBLIC_KEY_RE.fullmatch(public_key):
        raise invalid("public_key")
    raw = base64.urlsafe_b64decode(public_key + "=")
    if base64.urlsafe_b64encode(raw).rstrip(b"=").decode() != public_key:
        raise invalid("public_key")
    return raw


def key_id_of(public_key: str) -> str:
    """SHA-256("haskp-key-id-v1" ‖ key), first 8 bytes in hex (as the clients)."""
    return hashlib.sha256(KEY_ID_INFO + public_key_bytes(public_key)).digest()[:8].hex()


def parse_envelopes_header(value: str | None) -> dict[str, dict[str, Any]] | None:
    """``X-HASKP-Envelopes``: base64url of ``{user id: envelope}``; None if absent."""
    if value is None:
        return None
    if len(value) > MAX_ENVELOPES_HEADER or not B64URL_RE.fullmatch(value):
        raise invalid("envelopes")
    try:
        data = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
    except (ValueError, binascii.Error) as err:
        raise invalid("envelopes") from err
    if not isinstance(data, dict) or not 0 < len(data) <= MAX_SHARE_MEMBERS + 1:
        raise invalid("envelopes")
    envelopes: dict[str, dict[str, Any]] = {}
    for user_id, envelope in data.items():
        try:
            envelopes[USER_ID(user_id)] = ENVELOPE_SCHEMA(envelope)
        except vol.Invalid as err:
            raise invalid("envelopes") from err
    return envelopes


def check_envelopes(
    envelopes: dict[str, dict[str, Any]],
    *,
    owner_id: str,
    owner_identity: IdentityRecord | None,
    members: list[str],
    epoch: int,
    sealed_to: dict[str, dict[str, Any]],
) -> None:
    """A new vault key must reach the owner and exactly the current members.

    Every envelope comes from the owner's current sharing key and belongs to
    ``epoch``. The owner's own is sealed to that key; a member's to the key
    the owner sealed their previous envelope to (the key the vault pinned
    when the member was added), so a rotation never takes a new key from the
    server.
    """
    if owner_identity is None:
        raise VaultError(ERR_NO_IDENTITY, 409)
    if set(envelopes) != {owner_id, *members}:
        raise VaultError(ERR_MEMBERS_CHANGED, 409, members=sorted(members))
    for envelope in envelopes.values():
        if envelope["epoch"] != epoch:
            raise VaultError(ERR_STALE_EPOCH, 409, credentials_epoch=epoch - 1)
        if (
            envelope["sender_key_id"] != owner_identity.key_id
            or envelope["sender_public_key"] != owner_identity.public_key
        ):
            raise VaultError(ERR_IDENTITY_MISMATCH, 409)
    if envelopes[owner_id]["key_id"] != owner_identity.key_id:
        raise VaultError(ERR_IDENTITY_MISMATCH, 409)
    for user_id in members:
        previous = sealed_to.get(user_id)
        if previous is None or envelopes[user_id]["key_id"] != previous["key_id"]:
            raise VaultError(ERR_IDENTITY_MISMATCH, 409)


def stamped(envelopes: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Envelopes as stored: with the time they reached the server."""
    now = dt_util.utcnow().isoformat()
    return {
        user_id: {**envelope, "created_at": now}
        for user_id, envelope in envelopes.items()
    }
