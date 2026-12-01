"""Sidebar panel registration and the built frontend files.

The frontend (``shell.js`` and ``frame.html``) is built by CI into
``frontend/`` and shipped in the release zip; it is not kept in git (D10).
"""

from __future__ import annotations

import hashlib
import logging
from pathlib import Path
from typing import Final

from homeassistant.components import frontend, panel_custom
from homeassistant.core import HomeAssistant, callback

from .const import (
    API_VERSION,
    CONF_SHOW_IN_SIDEBAR,
    CONF_SIDEBAR_TITLE,
    DEFAULT_SHOW_IN_SIDEBAR,
    DEFAULT_SIDEBAR_TITLE,
    FRAME_URL,
    PANEL_COMPONENT,
    PANEL_ICON,
    PANEL_URL_PATH,
    STATIC_BASE,
)
from .models import HaSecureKeyPassConfigEntry, HaSecureKeyPassData

_LOGGER = logging.getLogger(__name__)

# Tests point this at a temporary folder before setting up the entry.
FRONTEND_DIR: Path = Path(__file__).parent / "frontend"
FRAME_FILE: Final = "frame.html"
SHELL_FILE: Final = "shell.js"


def _read_frontend(frontend_dir: Path) -> tuple[str | None, str]:
    """Blocking: frame HTML (or None) and a cache-busting shell version."""
    frame = frontend_dir / FRAME_FILE
    shell = frontend_dir / SHELL_FILE
    frame_html = frame.read_text("utf-8") if frame.is_file() else None
    shell_version = (
        hashlib.sha256(shell.read_bytes()).hexdigest()[:12] if shell.is_file() else "0"
    )
    return frame_html, shell_version


async def async_load_frontend(
    hass: HomeAssistant, frontend_dir: Path
) -> tuple[str | None, str]:
    """Read the built frontend files once at setup."""
    frame_html, shell_version = await hass.async_add_executor_job(
        _read_frontend, frontend_dir
    )
    if frame_html is None or shell_version == "0":
        _LOGGER.warning(
            "Frontend files are missing in %s; the panel will not work until the "
            "integration is reinstalled from a release (or built with npm run build)",
            frontend_dir,
        )
    return frame_html, shell_version


async def async_register_panel(
    hass: HomeAssistant,
    entry: HaSecureKeyPassConfigEntry,
    data: HaSecureKeyPassData,
) -> None:
    """Register the sidebar panel; every user gets their own vaults."""
    show = entry.options.get(CONF_SHOW_IN_SIDEBAR, DEFAULT_SHOW_IN_SIDEBAR)
    title = entry.options.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_COMPONENT,
        sidebar_title=title if show else None,
        sidebar_icon=PANEL_ICON if show else None,
        module_url=f"{STATIC_BASE}/{SHELL_FILE}?v={data.shell_version}",
        require_admin=False,
        config={"frame_url": FRAME_URL, "api_version": API_VERSION},
    )


@callback
def async_remove_panel(hass: HomeAssistant) -> None:
    """Remove the sidebar panel."""
    frontend.async_remove_panel(hass, PANEL_URL_PATH, warn_if_unknown=False)
