"""Typed runtime data for the HA Secure KeyPass config entry."""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
import time
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import callback
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN, WRITES_PER_MINUTE
from .devices import DeviceRegistry
from .sharing import SharingManager
from .vault_manager import VaultManager

type EventListener = Callable[[str, dict[str, Any]], None]

RATE_WINDOW_SECONDS = 60


class RateLimiter:
    """Sliding one-minute window of write operations per user."""

    def __init__(self, per_minute: int = WRITES_PER_MINUTE) -> None:
        """Allow ``per_minute`` writes per user per rolling minute."""
        self._per_minute = per_minute
        self._hits: dict[str, deque[float]] = {}

    def allow(self, user_id: str, now: float | None = None) -> bool:
        """Record a write and return False if the user is over the limit."""
        moment = time.monotonic() if now is None else now
        hits = self._hits.setdefault(user_id, deque())
        while hits and moment - hits[0] >= RATE_WINDOW_SECONDS:
            hits.popleft()
        if len(hits) >= self._per_minute:
            return False
        hits.append(moment)
        return True


class SubscriptionHub:
    """Fans out vault events to the WebSocket subscriptions of one user."""

    def __init__(self) -> None:
        """Start without listeners."""
        self._listeners: dict[str, set[EventListener]] = {}

    @callback
    def add(self, user_id: str, listener: EventListener) -> Callable[[], None]:
        """Register ``listener`` for ``user_id``; returns the remover."""
        self._listeners.setdefault(user_id, set()).add(listener)

        @callback
        def remove() -> None:
            listeners = self._listeners.get(user_id)
            if listeners is not None:
                listeners.discard(listener)
                if not listeners:
                    self._listeners.pop(user_id, None)

        return remove

    @callback
    def publish(self, user_ids: set[str], event: str, data: dict[str, Any]) -> None:
        """Send ``event`` to every subscription of the given users."""
        for user_id in user_ids:
            for listener in list(self._listeners.get(user_id, ())):
                listener(event, data)

    @callback
    def publish_each(
        self, event: str, data_for: Callable[[str], dict[str, Any]]
    ) -> None:
        """Send ``event`` to every subscription of every user, with data per user."""
        for user_id in list(self._listeners):
            self.publish({user_id}, event, data_for(user_id))

    def subscriber_count(self) -> int:
        """Number of live subscriptions (for tests and diagnostics)."""
        return sum(len(listeners) for listeners in self._listeners.values())


# The hub belongs to the run, like the WebSocket commands: open panels and
# extensions keep their live events (``lock_requested`` among them) when the
# entry reloads after an options change.
DATA_HUB: HassKey[SubscriptionHub] = HassKey(f"{DOMAIN}_hub")


@dataclass(slots=True)
class HaSecureKeyPassData:
    """State kept on ``entry.runtime_data``.

    It holds storage handles, locks and limits. It never holds plaintext
    secrets, master passwords or derived keys (invariant I1).
    """

    manager: VaultManager
    devices: DeviceRegistry
    sharing: SharingManager
    frontend_dir: Path
    hub: SubscriptionHub = field(default_factory=SubscriptionHub)
    rate_limiter: RateLimiter = field(default_factory=RateLimiter)
    integration_version: str = "0.0.0"
    frame_html: str | None = None
    shell_version: str = "0"
    # Cache-busting version of the Lovelace card module; "0" when missing.
    card_version: str = "0"


type HaSecureKeyPassConfigEntry = ConfigEntry[HaSecureKeyPassData]
