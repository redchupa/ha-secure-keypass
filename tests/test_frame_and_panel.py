"""Frame page, shell module and sidebar panel."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import timedelta
from pathlib import Path
import re

from aiohttp.test_utils import TestClient
from homeassistant.components import frontend
from homeassistant.const import EVENT_PANELS_UPDATED
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
    async_fire_time_changed,
)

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


def card_urls(hass: HomeAssistant) -> list[str]:
    """Card modules the frontend loads on every page."""
    urls = hass.data[frontend.DATA_EXTRA_MODULE_URL].urls
    return sorted(url for url in urls if url.startswith(f"{STATIC_BASE}/card.js"))


async def wait_past_unregister_delay(hass: HomeAssistant) -> None:
    """Let the time an unloaded entry keeps its panel and card run out."""
    async_fire_time_changed(
        hass, dt_util.utcnow() + timedelta(seconds=panel.UNREGISTER_DELAY + 1)
    )
    await hass.async_block_till_done()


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


async def test_reload_keeps_the_panel_and_card(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """An options change reloads the entry; open panels must not notice.

    Removing the panel even for a moment makes the frontend send every open
    panel to the default dashboard, which closes its vault.
    """
    panels = hass.data["frontend_panels"]
    before = panels[PANEL_URL_PATH]
    cards = card_urls(hass)
    assert len(cards) == 1
    updates = async_capture_events(hass, EVENT_PANELS_UPDATED)

    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()
    await wait_past_unregister_delay(hass)

    assert panels[PANEL_URL_PATH] is before
    assert card_urls(hass) == cards
    assert updates == []


async def test_changed_options_replace_the_panel_in_place(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """A new sidebar title replaces the panel with no gap the frontend sees."""
    found: list[bool] = []

    @callback
    def panels_updated(_event: Event) -> None:
        # The frontend asks for the panels once this event reaches it: on a
        # later turn of the event loop at the earliest.
        hass.loop.call_soon(
            lambda: found.append(PANEL_URL_PATH in hass.data["frontend_panels"])
        )

    hass.bus.async_listen(EVENT_PANELS_UPDATED, panels_updated)
    hass.config_entries.async_update_entry(
        setup_entry, options={**setup_entry.options, CONF_SIDEBAR_TITLE: "Vault"}
    )
    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()

    assert found
    assert all(found)
    assert hass.data["frontend_panels"][PANEL_URL_PATH].sidebar_title == "Vault"


async def test_rebuilt_frontend_replaces_the_modules(
    hass: HomeAssistant, setup_entry: MockConfigEntry, frontend_dir: Path
) -> None:
    """New files after a reload get new versions; the old card goes."""
    shell_before = hass.data["frontend_panels"][PANEL_URL_PATH].config["_panel_custom"][
        "module_url"
    ]
    cards_before = card_urls(hass)
    (frontend_dir / "shell.js").write_text("export const v2 = 1;\n", encoding="utf-8")
    (frontend_dir / "card.js").write_text("export const v2 = 1;\n", encoding="utf-8")

    assert await hass.config_entries.async_reload(setup_entry.entry_id)
    await hass.async_block_till_done()

    shell = hass.data["frontend_panels"][PANEL_URL_PATH].config["_panel_custom"][
        "module_url"
    ]
    assert shell != shell_before
    cards = card_urls(hass)
    assert len(cards) == 1
    assert cards != cards_before


async def test_unloaded_entry_unregisters_after_a_delay(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """An entry that stays unloaded (disabled) takes the panel and card away."""
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    await hass.async_block_till_done()
    # Still there: a reload sets the entry up again within milliseconds.
    assert PANEL_URL_PATH in hass.data["frontend_panels"]
    assert len(card_urls(hass)) == 1

    await wait_past_unregister_delay(hass)
    assert PANEL_URL_PATH not in hass.data["frontend_panels"]
    assert card_urls(hass) == []

    assert await hass.config_entries.async_setup(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert PANEL_URL_PATH in hass.data["frontend_panels"]
    assert len(card_urls(hass)) == 1


async def test_removed_entry_unregisters_at_once(
    hass: HomeAssistant, setup_entry: MockConfigEntry
) -> None:
    """Deleting the integration takes the panel and card away immediately."""
    await hass.config_entries.async_remove(setup_entry.entry_id)
    await hass.async_block_till_done()
    assert PANEL_URL_PATH not in hass.data["frontend_panels"]
    assert card_urls(hass) == []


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
