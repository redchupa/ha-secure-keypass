"""Diagnostics (PLAN.md §4.5, M6): versions and counts only.

A diagnostics file is meant to be attached to a public bug report, so it
holds no vault labels, ids, user ids, device names, options typed by a
person, or contents: numbers, versions and the KDBX header settings counted
across vaults (invariant I6).
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from homeassistant import const as ha_const
from homeassistant.core import HomeAssistant

from .const import API_VERSION, CONF_SIDEBAR_TITLE, MIN_CLIENT_VERSION
from .models import HaSecureKeyPassConfigEntry
from .panel import MISSING_VERSION


def _tally(values: list[Any]) -> dict[str, int]:
    """How often each value occurs, with stable keys."""
    return dict(sorted((str(value), count) for value, count in Counter(values).items()))


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: HaSecureKeyPassConfigEntry
) -> dict[str, Any]:
    """Versions, limits and counts of the loaded entry."""
    data = entry.runtime_data
    index = data.manager.index
    limits = data.manager.limits
    vaults = list(index.vaults.values())
    sizes = [record.size for record in vaults]
    return {
        "versions": {
            "integration": data.integration_version,
            "home_assistant": ha_const.__version__,
            "api": API_VERSION,
            "min_client": MIN_CLIENT_VERSION,
        },
        "frontend": {
            "frame": data.frame_html is not None,
            "shell": data.shell_version != MISSING_VERSION,
            "card": data.card_version != MISSING_VERSION,
        },
        # The sidebar title is text a person typed; the rest are numbers and
        # switches.
        "options": {
            key: value
            for key, value in entry.options.items()
            if key != CONF_SIDEBAR_TITLE
        },
        "limits": {
            "max_vault_bytes": limits.max_vault_bytes,
            "max_vaults_per_user": limits.max_vaults_per_user,
            "backup_keep_recent": limits.backup_keep_recent,
            "backup_keep_days": limits.backup_keep_days,
        },
        "counts": {
            "vaults": len(vaults),
            "owners": len({record.owner_user_id for record in vaults}),
            "published_vaults": sum(record.publish_stats for record in vaults),
            "devices": len(index.devices),
            "quick_unlock_bundles": len(index.quick_unlock),
            "users_with_preferences": len(index.prefs),
            "subscriptions": data.hub.subscriber_count(),
            # M9: shared vaults, memberships and registered sharing keys.
            **index.sharing_counts(),
        },
        "vault_sizes": {
            "total_bytes": sum(sizes),
            "largest_bytes": max(sizes, default=0),
        },
        "kdbx": {
            "versions": _tally([record.kdbx.get("version") for record in vaults]),
            "ciphers": _tally([record.kdbx.get("cipher") for record in vaults]),
            "kdfs": _tally([record.kdbx.get("kdf") for record in vaults]),
        },
    }
