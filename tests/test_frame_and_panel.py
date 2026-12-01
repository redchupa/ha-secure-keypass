"""Frame page, shell module and sidebar panel."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from pathlib import Path
import re

from aiohttp.test_utils import TestClient
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass import panel
from custom_components.ha_secure_keypass.const import (
    CONF_SHOW_IN_SIDEBAR,
    CONF_SIDEBAR_TITLE,
    DOMAIN,
    FRAME_URL,
    NAME,
    PANEL_URL_PATH,
    STATIC_BASE,
)

type ClientFactory = Callable[..., Awaitable[TestClient]]


async def test_frame_served_with_fresh_nonce(
    setup_entry: MockConfigEntry, hass_client_no_auth: ClientFactory
) -> None:
    """The frame is public code with a strict CSP and a nonce per response."""
    client = await hass_client_no_auth()
    first = await client.get(FRAME_URL)
    second = await client.get(FRAME_URL)
    assert first.status == 200
    html = await first.text()
    assert "__HASKP_NONCE__" not in html
    nonce = re.search(r'nonce="([^"]+)"', html)
    assert nonce is not None
    csp = first.headers["Content-Security-Policy"]
    assert f"script-src 'nonce-{nonce.group(1)}' 'wasm-unsafe-eval'" in csp
    assert "connect-src 'none'" in csp
    assert "frame-ancestors 'self'" in csp
    assert "default-src 'none'" in csp
    assert "unsafe-inline" not in csp
    assert first.headers["Cache-Control"] == "no-store"
    assert first.headers["X-Content-Type-Options"] == "nosniff"
    assert first.headers["Referrer-Policy"] == "no-referrer"
    assert (
        first.headers["Content-Security-Policy"]
        != second.headers["Content-Security-Policy"]
    )


async def test_frame_missing_frontend(
    hass: HomeAssistant,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    hass_client_no_auth: ClientFactory,
) -> None:
    """Without built files the frame answers 503 instead of failing setup."""
    empty = tmp_path / "empty"
    empty.mkdir()
    monkeypatch.setattr(panel, "FRONTEND_DIR", empty)
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    client = await hass_client_no_auth()
    response = await client.get(FRAME_URL)
    assert response.status == 503


async def test_shell_module(
    setup_entry: MockConfigEntry, hass_client_no_auth: ClientFactory
) -> None:
    """Only allowlisted files are served from the frontend folder."""
    client = await hass_client_no_auth()
    response = await client.get(f"{STATIC_BASE}/shell.js")
    assert response.status == 200
    assert response.headers["Content-Type"].startswith("text/javascript")
    for name in ("frame.html", "other.js"):
        assert (await client.get(f"{STATIC_BASE}/{name}")).status == 404, name
    # Traversal attempts are stopped by Home Assistant's security filter.
    traversal = await client.get(f"{STATIC_BASE}/..%2Fmanifest.json")
    assert traversal.status in (400, 404)


async def test_panel_registered_for_all_users(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """Every user gets the panel (each sees only their own vaults)."""
    panels = hass.data["frontend_panels"]
    registered = panels[PANEL_URL_PATH]
    assert registered.require_admin is False
    assert registered.sidebar_title == "KeyPass"
    config = registered.config["_panel_custom"]
    assert config["name"] == "ha-secure-keypass-panel"
    assert config["module_url"].startswith(f"{STATIC_BASE}/shell.js?v=")
    assert config["module_url"] != f"{STATIC_BASE}/shell.js?v=0"

    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    assert PANEL_URL_PATH not in hass.data["frontend_panels"]


async def test_options_hide_panel_from_sidebar(
    hass: HomeAssistant, frontend_dir: Path
) -> None:
    """With the sidebar option off the panel exists but is not listed."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title=NAME,
        options={CONF_SHOW_IN_SIDEBAR: False, CONF_SIDEBAR_TITLE: "Vault"},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    registered = hass.data["frontend_panels"][PANEL_URL_PATH]
    assert registered.sidebar_title is None
