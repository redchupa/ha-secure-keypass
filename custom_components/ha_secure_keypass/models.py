"""Typed runtime data for the HA Secure KeyPass config entry."""

from __future__ import annotations

from dataclasses import dataclass

from homeassistant.config_entries import ConfigEntry


@dataclass(slots=True)
class HaSecureKeyPassData:
    """State kept on ``entry.runtime_data``.

    Empty in M0. From M1 it holds the index store, the blob store and the
    per-vault locks; it never holds plaintext secrets or keys (invariant I1).
    """


type HaSecureKeyPassConfigEntry = ConfigEntry[HaSecureKeyPassData]
