"""Repair issues (PLAN.md §4.5): HTTPS, weak KDF, size limit, missing
frontend, and a notice for every newly connected browser (M6).

Repairs are shown to administrators, who may not own the vaults, so the
vault issues carry counts only: never vault labels, owners or contents
(invariant I6). They are raised and cleared from the stored metadata (outer
KDBX header, size) and Home Assistant's own URL settings.

The new-browser notice holds no names: Home Assistant keeps issues in its
storage and adds the integration's issues to every diagnostics download.
Its fix flow (``repairs.py``) names the Home Assistant user, the browser's
display name and the date when an administrator opens it: account data the
administrator manages anyway, never vault data. Both names are escaped,
because repair texts are Markdown and the browser name is chosen by whoever
signed in. The notice stays until an administrator confirms it or
disconnects the browser, and goes away by itself when the browser is
disconnected or signs out.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.network import NoURLAvailableError, get_url
from homeassistant.util import dt as dt_util

from .const import DOMAIN

if TYPE_CHECKING:
    from .index_store import DeviceRecord
    from .models import HaSecureKeyPassData

ISSUE_FRONTEND_MISSING = "frontend_missing"
ISSUE_INSECURE_CONNECTION = "insecure_connection"
ISSUE_WEAK_KDF = "weak_kdf"
ISSUE_STORAGE_NEAR_LIMIT = "storage_near_limit"
ALL_ISSUES = (
    ISSUE_FRONTEND_MISSING,
    ISSUE_INSECURE_CONNECTION,
    ISSUE_WEAK_KDF,
    ISSUE_STORAGE_NEAR_LIMIT,
)

SECURITY_URL = "https://github.com/redchupa/ha-secure-keypass/blob/main/SECURITY.md"

# Below these the KDF makes an offline guessing attack on a leaked backup
# cheap. New vaults use Argon2id with 64 MiB and at least 3 iterations
# (PLAN.md §4.4); KeePassXC's AES-KDF default is millions of rounds.
WEAK_ARGON2_MEMORY_BYTES = 16 * 1024 * 1024
WEAK_ARGON2_ITERATIONS = 2
WEAK_AES_KDF_ROUNDS = 1_000_000
NEAR_LIMIT_RATIO = 0.8


def is_weak_kdf(kdbx: dict[str, Any]) -> bool:
    """True when the outer header shows cheap key derivation settings."""
    kdf = kdbx.get("kdf")
    iterations = kdbx.get("kdf_iterations")
    if kdf in ("argon2d", "argon2id"):
        memory = kdbx.get("kdf_memory")
        return (isinstance(memory, int) and memory < WEAK_ARGON2_MEMORY_BYTES) or (
            isinstance(iterations, int) and iterations < WEAK_ARGON2_ITERATIONS
        )
    if kdf == "aes-kdf":
        return not isinstance(iterations, int) or iterations < WEAK_AES_KDF_ROUNDS
    return False


def has_https_url(hass: HomeAssistant) -> bool:
    """Home Assistant serves HTTPS itself or knows an HTTPS address of itself."""
    if hass.config.api is not None and hass.config.api.use_ssl:
        return True
    try:
        get_url(hass, require_ssl=True, allow_ip=True)
    except NoURLAvailableError:
        return False
    return True


@callback
def _set_issue(
    hass: HomeAssistant,
    issue_id: str,
    active: bool,
    *,
    severity: ir.IssueSeverity = ir.IssueSeverity.WARNING,
    placeholders: dict[str, str] | None = None,
    learn_more_url: str | None = None,
) -> None:
    if not active:
        ir.async_delete_issue(hass, DOMAIN, issue_id)
        return
    ir.async_create_issue(
        hass,
        DOMAIN,
        issue_id,
        is_fixable=False,
        severity=severity,
        translation_key=issue_id,
        translation_placeholders=placeholders,
        learn_more_url=learn_more_url,
    )


@callback
def async_update_issues(hass: HomeAssistant, data: HaSecureKeyPassData) -> None:
    """Raise or clear every issue from the current state."""
    _set_issue(
        hass,
        ISSUE_FRONTEND_MISSING,
        data.frame_html is None,
        severity=ir.IssueSeverity.ERROR,
    )
    _set_issue(
        hass,
        ISSUE_INSECURE_CONNECTION,
        not has_https_url(hass),
        learn_more_url=SECURITY_URL,
    )
    vaults = list(data.manager.index.vaults.values())
    weak = sum(1 for record in vaults if is_weak_kdf(record.kdbx))
    _set_issue(
        hass,
        ISSUE_WEAK_KDF,
        weak > 0,
        placeholders={"count": str(weak)},
        learn_more_url=SECURITY_URL,
    )
    limit = data.manager.limits.max_vault_bytes
    near = sum(1 for record in vaults if record.size > limit * NEAR_LIMIT_RATIO)
    _set_issue(
        hass,
        ISSUE_STORAGE_NEAR_LIMIT,
        near > 0,
        placeholders={"count": str(near), "limit_mb": str(limit // (1024 * 1024))},
    )


@callback
def async_clear_issues(hass: HomeAssistant) -> None:
    """Remove the vault issues (entry unloaded or removed).

    New-browser notices stay: reloading the entry must not hide one that
    nobody looked at yet.
    """
    for issue_id in ALL_ISSUES:
        ir.async_delete_issue(hass, DOMAIN, issue_id)


# ------------------------------------------------------------ new browsers

ISSUE_NEW_DEVICE: Final = "new_device"
NEW_DEVICE_PREFIX: Final = f"{ISSUE_NEW_DEVICE}_"
# ASCII punctuation Markdown may read as markup; CommonMark lets a backslash
# escape any of it.
_MARKDOWN_SPECIAL = re.compile(r"([\\`*_{}\[\]()<>#+\-.!|~&])")


def plain_text(value: str) -> str:
    """Escape Markdown so a name renders as typed (no links, no markup)."""
    return _MARKDOWN_SPECIAL.sub(r"\\\1", value)


def device_issue_id(device_id: str) -> str:
    """Issue id of the notice about one browser."""
    return f"{NEW_DEVICE_PREFIX}{device_id}"


def device_of_issue(issue_id: str) -> str | None:
    """The browser a notice is about, or None for other issues."""
    if not issue_id.startswith(NEW_DEVICE_PREFIX):
        return None
    return issue_id.removeprefix(NEW_DEVICE_PREFIX)


@callback
def async_create_device_issue(hass: HomeAssistant, device_id: str) -> None:
    """Tell administrators that a browser was connected (PLAN.md §4.5).

    Only the browser's random id is kept, inside the issue id; the fix flow
    looks up the rest (see the module docstring).
    """
    ir.async_create_issue(
        hass,
        DOMAIN,
        device_issue_id(device_id),
        is_fixable=True,
        is_persistent=True,
        severity=ir.IssueSeverity.WARNING,
        translation_key=ISSUE_NEW_DEVICE,
    )


def device_placeholders(record: DeviceRecord, user_name: str | None) -> dict[str, str]:
    """Who connected which browser and when, escaped for the fix flow."""
    created = dt_util.parse_datetime(record.created_at) or dt_util.utcnow()
    return {
        "user": plain_text(user_name or "?"),
        "device": plain_text(record.name),
        "date": dt_util.as_local(created).strftime("%Y-%m-%d %H:%M"),
    }


@callback
def async_delete_device_issue(hass: HomeAssistant, device_id: str) -> None:
    """Drop the notice about one browser (disconnected or signed out)."""
    ir.async_delete_issue(hass, DOMAIN, device_issue_id(device_id))


@callback
def async_delete_device_issues(hass: HomeAssistant) -> None:
    """Drop every new-browser notice (the integration was removed)."""
    registry = ir.async_get(hass)
    for domain, issue_id in list(registry.issues):
        if domain == DOMAIN and device_of_issue(issue_id) is not None:
            ir.async_delete_issue(hass, DOMAIN, issue_id)
