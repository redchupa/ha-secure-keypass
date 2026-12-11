"""Setup and unload: storage, runtime data and background housekeeping."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass.const import DOMAIN, NAME
from custom_components.ha_secure_keypass.models import HaSecureKeyPassData

# Read once at import, outside the event loop.
MANIFEST = Path(__file__).parents[1] / "custom_components" / DOMAIN / "manifest.json"
MANIFEST_VERSION = json.loads(MANIFEST.read_text(encoding="utf-8"))["version"]


async def test_setup_and_unload_entry(hass: HomeAssistant, frontend_dir: Path) -> None:
    """The entry loads, exposes typed runtime data and unloads cleanly."""
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)

    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.LOADED
    assert isinstance(entry.runtime_data, HaSecureKeyPassData)
    assert entry.runtime_data.frame_html is not None
    assert entry.runtime_data.integration_version == MANIFEST_VERSION

    assert await hass.config_entries.async_unload(entry.entry_id)
    await hass.async_block_till_done()
    assert entry.state is ConfigEntryState.NOT_LOADED


async def test_old_trash_is_purged_on_setup(
    hass: HomeAssistant, frontend_dir: Path, isolated_config_dir: Path
) -> None:
    """Trashed vaults older than 30 days are deleted; newer ones are kept."""
    trash = isolated_config_dir / "ha_secure_keypass" / "trash"
    now = datetime.now(tz=UTC)
    old = trash / f"{'a' * 32}-{int((now - timedelta(days=31)).timestamp())}"
    recent = trash / f"{'b' * 32}-{int((now - timedelta(days=2)).timestamp())}"
    for folder in (old, recent):
        folder.mkdir(parents=True)
        (folder / "current.kdbx").write_bytes(b"x")
    unrelated = trash / "not-a-vault"
    unrelated.mkdir()

    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()

    assert not old.exists()
    assert recent.exists()
    assert unrelated.exists()
    assert os.listdir(trash)
