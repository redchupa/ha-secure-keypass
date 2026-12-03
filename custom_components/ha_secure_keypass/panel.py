"""Sidebar panel, Lovelace card registration and the built frontend files.

The frontend (``shell.js``, ``card.js`` and ``frame.html``) is built by CI
into ``frontend/`` and shipped in the release zip; it is not kept in git (D10).

Both stay registered while the entry reloads (an options change): removing
the panel, even for a moment, sends every open panel to the default
dashboard and closes its vault. They go once the entry stays unloaded for
``UNREGISTER_DELAY`` seconds (disabled), or at once when it is deleted.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import hashlib
import logging
from pathlib import Path
from typing import Any, Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import CALLBACK_TYPE, HassJob, HomeAssistant, callback
from homeassistant.helpers.event import async_call_later
from homeassistant.util.hass_dict import HassKey

from .const import (
    API_VERSION,
    CONF_SHOW_IN_SIDEBAR,
    CONF_SIDEBAR_TITLE,
    DEFAULT_SHOW_IN_SIDEBAR,
    DEFAULT_SIDEBAR_TITLE,
    DOMAIN,
    FRAME_URL,
    PANEL_COMPONENT,
    PANEL_ICON,
    PANEL_URL_PATH,
    STATIC_BASE,
)
from .models import HaSecureKeyPassConfigEntry, HaSecureKeyPassData

_LOGGER = logging.getLogger(__name__)

# Seconds an unloaded entry keeps its panel and card (a reload sets up again
# within milliseconds).
UNREGISTER_DELAY: Final = 10

# Tests point this at a temporary folder before setting up the entry.
FRONTEND_DIR: Path = Path(__file__).parent / "frontend"
FRAME_FILE: Final = "frame.html"
SHELL_FILE: Final = "shell.js"
CARD_FILE: Final = "card.js"
MISSING_VERSION: Final = "0"


@dataclass(frozen=True, slots=True)
class FrontendFiles:
    """What setup needs from the built frontend."""

    frame_html: str | None
    shell_version: str
    card_version: str


@dataclass(slots=True)
class Registered:
    """What this integration registered with the frontend, for the whole run."""

    # The panel's registration arguments (compared on the next setup).
    panel: dict[str, Any] | None = None
    card_url: str | None = None
    cancel_unregister: CALLBACK_TYPE | None = None


DATA_REGISTERED: HassKey[Registered] = HassKey(f"{DOMAIN}_registered")


def _version(path: Path) -> str:
    """Short content hash for cache busting, or "0" when the file is missing."""
    if not path.is_file():
        return MISSING_VERSION
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def _read_frontend(frontend_dir: Path) -> FrontendFiles:
    """Blocking: the frame HTML (or None) and the module versions."""
    frame = frontend_dir / FRAME_FILE
    return FrontendFiles(
        frame_html=frame.read_text("utf-8") if frame.is_file() else None,
        shell_version=_version(frontend_dir / SHELL_FILE),
        card_version=_version(frontend_dir / CARD_FILE),
    )


async def async_load_frontend(hass: HomeAssistant, frontend_dir: Path) -> FrontendFiles:
    """Read the built frontend files once at setup."""
    files = await hass.async_add_executor_job(_read_frontend, frontend_dir)
    if files.frame_html is None or MISSING_VERSION in (
        files.shell_version,
        files.card_version,
    ):
        _LOGGER.warning(
            "Frontend files are missing in %s; the panel and the dashboard card "
            "will not work until the integration is reinstalled from a release "
            "(or built with npm run build)",
            frontend_dir,
        )
    return files


def _registered(hass: HomeAssistant) -> Registered:
    return hass.data.setdefault(DATA_REGISTERED, Registered())


def panel_arguments(
    entry: HaSecureKeyPassConfigEntry, data: HaSecureKeyPassData
) -> dict[str, Any]:
    """The sidebar panel's registration; every user gets their own vaults."""
    show = entry.options.get(CONF_SHOW_IN_SIDEBAR, DEFAULT_SHOW_IN_SIDEBAR)
    title = entry.options.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)
    return {
        "frontend_url_path": PANEL_URL_PATH,
        "webcomponent_name": PANEL_COMPONENT,
        "sidebar_title": title if show else None,
        "sidebar_icon": PANEL_ICON if show else None,
        "module_url": f"{STATIC_BASE}/{SHELL_FILE}?v={data.shell_version}",
        "require_admin": False,
        "config": {"frame_url": FRAME_URL, "api_version": API_VERSION},
    }


def card_url(data: HaSecureKeyPassData) -> str | None:
    """Address of the card module, or None when it was not built."""
    if data.card_version == MISSING_VERSION:
        return None
    return f"{STATIC_BASE}/{CARD_FILE}?v={data.card_version}"


async def async_register_frontend(
    hass: HomeAssistant,
    entry: HaSecureKeyPassConfigEntry,
    data: HaSecureKeyPassData,
) -> None:
    """Register the sidebar panel and load the Lovelace card module.

    The card module (PLAN.md §4.7) only defines ``custom:ha-secure-keypass-card``
    and its editor; vault data reaches a card through its own sandboxed frame.
    What a reload left registered stays as it is when nothing changed, so
    open panels keep their vault open.
    """
    registered = _registered(hass)
    if registered.cancel_unregister is not None:
        registered.cancel_unregister()
        registered.cancel_unregister = None

    arguments = panel_arguments(entry, data)
    if registered.panel != arguments:
        if registered.panel is not None:
            # Changed options: replace it without awaiting in between, so the
            # frontend never finds the panel missing.
            frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
        await panel_custom.async_register_panel(hass, **arguments)
        registered.panel = arguments

    url = card_url(data)
    if registered.card_url != url:
        if registered.card_url is not None:
            frontend.remove_extra_js_url(hass, registered.card_url)
        if url is not None:
            frontend.add_extra_js_url(hass, url)
        registered.card_url = url


@callback
def async_unregister_frontend(hass: HomeAssistant) -> None:
    """Remove the panel and stop loading the card module, now."""
    registered = _registered(hass)
    if registered.cancel_unregister is not None:
        registered.cancel_unregister()
        registered.cancel_unregister = None
    if registered.panel is not None:
        frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
        registered.panel = None
    if registered.card_url is not None:
        frontend.remove_extra_js_url(hass, registered.card_url)
        registered.card_url = None


@callback
def async_unregister_frontend_later(hass: HomeAssistant) -> None:
    """Unregister unless the entry is loaded again soon (a reload)."""
    registered = _registered(hass)
    if registered.cancel_unregister is not None:
        registered.cancel_unregister()

    @callback
    def unregister(_now: datetime) -> None:
        registered.cancel_unregister = None
        if not hass.config_entries.async_loaded_entries(DOMAIN):
            async_unregister_frontend(hass)

    registered.cancel_unregister = async_call_later(
        hass, UNREGISTER_DELAY, HassJob(unregister, cancel_on_shutdown=True)
    )
