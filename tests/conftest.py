"""Shared fixtures for HA Secure KeyPass tests."""

from __future__ import annotations

import hashlib
from pathlib import Path

from homeassistant.components import frontend
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass import panel
from custom_components.ha_secure_keypass.const import DOMAIN, NAME

FIXTURES = Path(__file__).parent / "fixtures"
FAKE_FRAME = (
    "<!doctype html><html><head>"
    '<style nonce="__HASKP_NONCE__">body{}</style></head><body>'
    '<script nonce="__HASKP_NONCE__">/* frame */</script></body></html>'
)
FAKE_SHELL = "export const shell = true;\n"
FAKE_CARD = "export const card = true;\n"


def fixture_bytes(name: str = "kdbx4-chacha20-argon2id.kdbx") -> bytes:
    """Synthetic KDBX file written by scripts/make-fixtures.mjs."""
    return (FIXTURES / name).read_bytes()


def sha256_hex(data: bytes) -> str:
    """Checksum header value."""
    return hashlib.sha256(data).hexdigest()


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations: None) -> None:
    """Let Home Assistant load integrations from custom_components/."""


@pytest.fixture(autouse=True)
def fake_frontend_component(hass: HomeAssistant) -> None:
    """Pretend the ``frontend`` component is loaded.

    The real one needs the ``home-assistant-frontend`` wheel, which the test
    stack does not ship. Panel registration only needs ``frontend_panels``,
    the card the list of extra modules (M6).
    """
    hass.config.components.add("frontend")
    hass.data.setdefault("frontend_panels", {})
    hass.data.setdefault(
        frontend.DATA_EXTRA_MODULE_URL, frontend.UrlManager(lambda *_: None, [])
    )


@pytest.fixture(autouse=True)
def isolated_config_dir(hass: HomeAssistant, tmp_path: Path) -> Path:
    """Write vault files under a temporary config folder."""
    config_dir = tmp_path / "config"
    config_dir.mkdir()
    hass.config.config_dir = str(config_dir)
    return config_dir


@pytest.fixture
def frontend_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """A fake built frontend: frame.html with nonce placeholders, shell.js and
    card.js."""
    folder = tmp_path / "frontend"
    folder.mkdir()
    (folder / "frame.html").write_text(FAKE_FRAME, encoding="utf-8")
    (folder / "shell.js").write_text(FAKE_SHELL, encoding="utf-8")
    (folder / "card.js").write_text(FAKE_CARD, encoding="utf-8")
    monkeypatch.setattr(panel, "FRONTEND_DIR", folder)
    return folder


@pytest.fixture
async def setup_entry(hass: HomeAssistant, frontend_dir: Path) -> MockConfigEntry:
    """Set up the integration with the fake frontend."""
    entry = MockConfigEntry(domain=DOMAIN, title=NAME)
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry
