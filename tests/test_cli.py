"""The command line tool (M10, user decision 2A): ``cli/haskp.py``.

The tool runs for real against the integration on Home Assistant's test
server, in an executor thread (it is synchronous). Its keepassxc-cli is
``tests/fake_keepassxc.py``, which logs its arguments and writes prepared
files. With the real keepassxc-cli installed (CI sets
``HASKP_REQUIRE_KEEPASSXC=1``) one test merges two real changes.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
import contextlib
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import functools
import importlib.util
import ipaddress
import json
import logging
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
from types import ModuleType
from typing import Any
from urllib.parse import quote

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from homeassistant.auth.models import User
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
)

from custom_components.ha_secure_keypass import devices as devices_module
from custom_components.ha_secure_keypass.const import (
    API_BASE,
    EVENT_VAULT_UPDATED,
    KNOWN_CLIENTS,
)

from .conftest import fixture_bytes, sha256_hex

type ClientFactory = Callable[..., Awaitable[TestClient]]

ROOT = Path(__file__).resolve().parents[1]
FAKE_KEEPASSXC = Path(__file__).with_name("fake_keepassxc.py")
REAL_KEEPASSXC = shutil.which("keepassxc-cli")
# The synthetic fixture vaults' password (scripts/make-fixtures.mjs).
PASSWORD = "fixture-password"  # noqa: S105 - synthetic test vaults
EXTENSION_CLIENT_ID = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/"
# Home Assistant core logs each WebSocket message here at debug level, the
# sign-in with its access token included (SECURITY.md, known limits). pytest
# -v turns debug on, and the test server shares this process's output with
# the tool, whose own output is what these tests check.
WS_TRANSCRIPT_LOGGER = "homeassistant.components.websocket_api.http.connection"


def load_cli() -> ModuleType:
    """``cli/haskp.py`` is a script, not a package: load it from its path."""
    spec = importlib.util.spec_from_file_location(
        "haskp_cli", ROOT / "cli" / "haskp.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


haskp = load_cli()


def mode(path: Path) -> int:
    """The permission bits of a file or folder."""
    return path.stat().st_mode & 0o777


def variant(data: bytes, number: int) -> bytes:
    """Another file the server accepts: only the last byte of the payload differs.

    The server checks the outer header alone; the tool, the KDBX signature.
    """
    return data[:-1] + bytes([data[-1] ^ number])


@dataclass
class Result:
    """What one run of the tool returned and printed."""

    code: int
    out: str
    err: str


@dataclass
class World:
    """A vault on the test server and the command line tool pointed at it."""

    hass: HomeAssistant
    http: TestClient
    token: str
    vault_id: str
    folder: Path
    env: dict[str, str]
    capfd: pytest.CaptureFixture[str]

    async def run(self, *args: str, env: dict[str, str] | None = None) -> Result:
        self.capfd.readouterr()
        code = await self.hass.async_add_executor_job(
            haskp.main, list(args), self.env if env is None else env
        )
        out, err = self.capfd.readouterr()
        # The access token never reaches the screen (I6).
        assert self.token not in out + err
        return Result(code, out, err)

    def plan(self, *steps: dict[str, Any]) -> None:
        """What the fake keepassxc-cli does on its next runs, one step each."""
        (self.folder / "plan.json").write_text(json.dumps(steps), encoding="utf-8")

    def calls(self) -> list[dict[str, Any]]:
        """The fake keepassxc-cli's runs: arguments and file modes."""
        log = self.folder / "keepassxc.log"
        if not log.exists():
            return []
        lines = log.read_text(encoding="utf-8").splitlines()
        return [json.loads(line) for line in lines]

    def file(self, name: str, data: bytes) -> str:
        path = self.folder / name
        path.write_bytes(data)
        return str(path)

    async def blob(self) -> tuple[bytes, int]:
        response = await self.http.get(f"{API_BASE}/vaults/{self.vault_id}/blob")
        assert response.status == 200
        return await response.read(), int(response.headers["X-HASKP-Revision"])

    async def listing(self) -> dict[str, Any]:
        response = await self.http.get(f"{API_BASE}/vaults")
        assert response.status == 200
        return await response.json()

    async def record(self) -> dict[str, Any]:
        vaults = (await self.listing())["vaults"]
        return next(vault for vault in vaults if vault["vault_id"] == self.vault_id)


@pytest.fixture
async def world(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    *,
    hass_client: ClientFactory,
    hass_access_token: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capfd: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> World:
    """The owner's vault "Personal" (revision 1) and the tool's settings."""
    caplog.set_level(logging.INFO, logger=WS_TRANSCRIPT_LOGGER)
    http = await hass_client()
    server = str(http.make_url("/")).rstrip("/")
    data = fixture_bytes()
    response = await http.post(
        f"{API_BASE}/vaults",
        data=data,
        headers={
            "X-HASKP-Label": "Personal",
            "X-HASKP-SHA256": sha256_hex(data),
            "X-HASKP-Client": "panel",
        },
    )
    assert response.status == 201
    vault_id = (await response.json())["vault_id"]

    folder = tmp_path / "cli"
    folder.mkdir()
    launcher = folder / "keepassxc-cli"
    launcher.write_text(
        f'#!/bin/sh\nexec "{sys.executable}" "{FAKE_KEEPASSXC}" "$@"\n',
        encoding="utf-8",
    )
    launcher.chmod(0o755)
    (folder / "plan.json").write_text("[]", encoding="utf-8")
    fake = {
        "FAKE_KP_LOG": str(folder / "keepassxc.log"),
        "FAKE_KP_PLAN": str(folder / "plan.json"),
        "FAKE_KP_SERVER": server,
        "FAKE_KP_TOKEN": hass_access_token,
        "FAKE_KP_VAULT": vault_id,
    }
    for name, value in fake.items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv("FAKE_KP_REAL", raising=False)
    # Revoking waits a second for the browser to hear the event first.
    monkeypatch.setattr(devices_module, "REVOKE_EVENT_GRACE_SECONDS", 0)
    env = {
        "HASKP_SERVER": server,
        "HASKP_TOKEN": hass_access_token,
        "HASKP_CONFIG_DIR": str(tmp_path / "haskp-config"),
        "HASKP_KEEPASSXC_CLI": str(launcher),
        "HASKP_LANG": "en",
    }
    return World(hass, http, hass_access_token, vault_id, folder, env, capfd)


# --- Home Assistant without the master password -----------------------------


async def test_lists_vaults_and_downloads_the_encrypted_file(
    world: World, tmp_path: Path
) -> None:
    listed = await world.run("vaults")
    assert listed.code == 0
    header, row = listed.out.splitlines()
    assert header.split() == ["ID", "Revision", "Size", "Changed", "Name"]
    assert row.split()[:2] == [world.vault_id, "1"]
    assert row.endswith("Personal")
    as_json = json.loads((await world.run("vaults", "--json")).out)
    assert [vault["vault_id"] for vault in as_json] == [world.vault_id]
    info = await world.run("info")
    assert info.out.startswith("HA Secure KeyPass ")

    target = tmp_path / "copy.kdbx"
    # A name in any case, or the start of the id.
    assert (await world.run("pull", "personal", "-o", str(target))).code == 0
    assert target.read_bytes() == fixture_bytes()
    assert mode(target) == 0o600
    again = await world.run("pull", world.vault_id[:6], "-o", str(target))
    assert again.code == 1
    assert "exists already" in again.err
    forced = await world.run("pull", "Personal", "-o", str(target), "--force")
    assert forced.code == 0


async def test_backups_download_and_restore(
    world: World, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    base = fixture_bytes()
    world.plan({"write": world.file("changed.kdbx", variant(base, 1))})
    assert (await world.run("add", "Personal", "/Example")).code == 0

    listed = await world.run("backups", "Personal")
    header, *rows = listed.out.splitlines()
    assert header.split() == ["Revision", "Size", "Created"]
    assert [row.split()[0] for row in rows] == ["1"]
    backups = json.loads((await world.run("backups", "Personal", "--json")).out)
    assert [backup["revision"] for backup in backups] == [1]

    target = tmp_path / "r1.kdbx"
    got = await world.run("backup-get", "Personal", "1", "-o", str(target))
    assert got.code == 0
    assert target.read_bytes() == base

    monkeypatch.setattr("builtins.input", lambda _prompt="": "n")
    refused = await world.run("restore", "Personal", "1")
    assert refused.code == 1
    assert "Nothing was changed." in refused.out
    assert (await world.blob())[1] == 2

    restored = await world.run("restore", "Personal", "1", "--yes")
    assert restored.code == 0
    assert "now at revision 3" in restored.out
    assert await world.blob() == (base, 3)
    assert (await world.record())["updated_by"]["client"] == "cli"


async def test_restore_names_no_client_to_a_server_before_m10(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Before M10, vaults/restore_backup refused any field it did not know.
    world.plan({"write": world.file("changed.kdbx", variant(fixture_bytes(), 1))})
    assert (await world.run("add", "Personal", "/Example")).code == 0
    real_info = haskp.Api.info

    def info_before_m10(api: Any) -> dict[str, Any]:
        info = real_info(api)
        del info["features"]["restore_client"]
        return info

    monkeypatch.setattr(haskp.Api, "info", info_before_m10)
    assert (await world.run("restore", "Personal", "1", "--yes")).code == 0
    assert (await world.record())["updated_by"]["client"] == "panel"


async def test_lists_and_revokes_connected_browsers(
    world: World,
    hass: HomeAssistant,
    hass_admin_user: User,
    hass_client: ClientFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    refresh = await hass.auth.async_create_refresh_token(
        hass_admin_user, EXTENSION_CLIENT_ID
    )
    browser = await hass_client(hass.auth.async_create_access_token(refresh))
    response = await browser.post(
        f"{API_BASE}/devices",
        headers={
            "X-HASKP-Client": "extension",
            "X-HASKP-Client-Version": "1.0.0",
            "X-HASKP-Device-Name": quote("Work laptop"),
        },
    )
    assert response.status == 201
    device_id = (await response.json())["device_id"]

    listed = await world.run("devices")
    assert device_id in listed.out
    assert "extension 1.0.0" in listed.out
    assert "Work laptop" in listed.out

    # No answer is no.
    monkeypatch.setattr("builtins.input", lambda _prompt="": "")
    assert (await world.run("revoke", "work laptop")).code == 1
    assert hass.auth.async_get_refresh_token(refresh.id) is not None

    revoked = await world.run("revoke", device_id[:8], "--yes")
    assert revoked.code == 0
    assert "Work laptop is signed out." in revoked.out
    assert hass.auth.async_get_refresh_token(refresh.id) is None
    assert "No connected browsers." in (await world.run("devices")).out


async def test_lock_all_reaches_every_panel_and_browser(world: World) -> None:
    before = (await world.listing())["lock_seq"]
    result = await world.run("lock-all")
    assert result.code == 0
    assert "locked in every open panel and browser" in result.out
    assert (await world.listing())["lock_seq"] > before


async def test_login_saves_a_private_token_and_logout_deletes_it(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = {name: value for name, value in world.env.items() if name != "HASKP_TOKEN"}
    monkeypatch.setattr(haskp.getpass, "getpass", lambda _prompt="": world.token)
    missing = await world.run("vaults", env=env)
    assert missing.code == 1
    assert "No access token" in missing.err

    login = await world.run("login", env=env)
    assert login.code == 0
    assert "Signed in: HA Secure KeyPass" in login.out
    folder = Path(env["HASKP_CONFIG_DIR"])
    token_file = folder / "token"
    config = folder / "config.json"
    assert token_file.read_text(encoding="utf-8").strip() == world.token
    assert mode(token_file) == 0o600
    assert mode(config) == 0o600
    assert mode(folder) == 0o700
    saved = json.loads(config.read_text(encoding="utf-8"))
    assert saved == {"server": env["HASKP_SERVER"], "allow_http": False}

    # The saved address and token are enough from now on.
    bare = {name: value for name, value in env.items() if name != "HASKP_SERVER"}
    assert (await world.run("vaults", env=bare)).code == 0

    # A token file others can read is refused.
    token_file.chmod(0o644)
    opened = await world.run("vaults", env=bare)
    assert opened.code == 1
    assert "Other users can read" in opened.err
    token_file.chmod(0o600)

    assert "deleted" in (await world.run("logout", env=bare)).out
    assert not token_file.exists()
    assert "No saved token." in (await world.run("logout", env=bare)).out


async def test_a_refused_token_is_reported(world: World) -> None:
    env = {**world.env, "HASKP_TOKEN": "not-a-token"}
    for command in ("vaults", "devices"):
        result = await world.run(command, env=env)
        assert result.code == 1, command
        assert "refused the access token" in result.err, command


async def test_wrong_names_and_commands_are_explained(world: World) -> None:
    assert "No vault called Nope." in (await world.run("ls", "Nope")).err
    assert "only inside haskp open" in (await world.run("quit")).err
    assert "Unknown command: frobnicate" in (await world.run("frobnicate")).err
    assert "Wrong arguments" in (await world.run("ls")).err
    usage = await world.run("help")
    assert usage.code == 0
    assert usage.out.startswith(f"haskp {haskp.VERSION}:")
    assert (await world.run("--version")).out.strip() == f"haskp {haskp.VERSION}"
    assert world.calls() == []


# --- Entries through keepassxc-cli ------------------------------------------


async def test_a_changed_copy_is_uploaded_as_the_cli(world: World) -> None:
    events = async_capture_events(world.hass, EVENT_VAULT_UPDATED)
    changed = variant(fixture_bytes(), 1)
    world.plan({"write": world.file("changed.kdbx", changed)})

    result = await world.run("add", "Personal", "/Example", "-u", "alex")

    assert result.code == 0
    assert "Saved to Home Assistant: Personal, revision 2." in result.out
    assert await world.blob() == (changed, 2)
    assert [event.data["client"] for event in events] == ["cli"]
    (call,) = world.calls()
    local = Path(call["args"][1])
    assert call["args"] == ["add", str(local), "/Example", "-u", "alex"]
    assert local.name == "Personal.kdbx"
    # A private copy in a private folder, gone afterwards.
    assert call["mode"] == "0o600"
    assert call["folder_mode"] == "0o700"
    assert not local.parent.exists()


async def test_reading_uploads_nothing_and_passes_the_exit_code_on(
    world: World,
) -> None:
    events = async_capture_events(world.hass, EVENT_VAULT_UPDATED)
    world.plan({}, {"exit": 1})
    assert (await world.run("ls", "Personal")).code == 0
    assert (await world.run("show", "Personal", "/Missing")).code == 1
    assert [call["args"][0] for call in world.calls()] == ["ls", "show"]
    assert events == []
    assert (await world.blob())[1] == 1


async def test_a_conflict_is_merged_into_the_newest_revision(world: World) -> None:
    base = fixture_bytes()
    theirs, ours, merged = variant(base, 1), variant(base, 2), variant(base, 3)
    world.plan(
        {
            "race": world.file("theirs.kdbx", theirs),
            "write": world.file("ours.kdbx", ours),
        },
        {"write": world.file("merged.kdbx", merged)},
    )

    result = await world.run("add", "Personal", "/Example", "-k", "my.key")

    assert result.code == 0
    assert "changed on Home Assistant meanwhile (now revision 2)" in result.err
    assert "Saved to Home Assistant: Personal, revision 3." in result.out
    assert await world.blob() == (merged, 3)
    edit, merge = world.calls()
    local, newest = edit["args"][1], merge["args"][2]
    # The newest revision opens with the same key file.
    assert merge["args"] == ["merge", "-s", newest, local, "-k", "my.key"]
    assert Path(newest).name == "Personal.r2.kdbx"
    assert merge["mode"] == "0o600"


async def test_a_merge_that_changes_nothing_uploads_nothing(world: World) -> None:
    base = fixture_bytes()
    theirs = variant(base, 1)
    world.plan(
        {
            "race": world.file("theirs.kdbx", theirs),
            "write": world.file("ours.kdbx", variant(base, 2)),
        },
        {},
    )
    result = await world.run("edit", "Personal", "/Example", "-u", "alex")
    assert result.code == 0
    assert "already has these changes" in result.out
    assert await world.blob() == (theirs, 2)


async def test_a_failed_merge_keeps_the_changed_copy(world: World) -> None:
    base = fixture_bytes()
    theirs, ours, merged = variant(base, 1), variant(base, 2), variant(base, 3)
    world.plan(
        {
            "race": world.file("theirs.kdbx", theirs),
            "write": world.file("ours.kdbx", ours),
        },
        {"exit": 1},
    )

    result = await world.run("rm", "Personal", "/Example")

    assert result.code == 1
    assert "could not merge the two versions" in result.err
    (kept,) = (Path(world.env["HASKP_CONFIG_DIR"]) / "kept").glob("*.kdbx")
    assert kept.read_bytes() == ours
    assert mode(kept) == 0o600
    assert f'haskp merge "Personal" "{kept}"' in result.err
    assert await world.blob() == (theirs, 2)

    # The command the message gives brings the change back.
    world.plan({"write": world.file("merged.kdbx", merged)})
    again = await world.run("merge", "Personal", str(kept))
    assert again.code == 0
    assert world.calls()[-1]["args"][2:] == [str(kept)]
    assert await world.blob() == (merged, 3)


async def test_a_new_master_key_is_announced(world: World) -> None:
    base = fixture_bytes()
    epoch = (await world.record())["credentials_epoch"]
    world.plan({"write": world.file("rekeyed.kdbx", variant(base, 1))})
    assert (await world.run("db-edit", "Personal", "--set-password")).code == 0
    assert (await world.record())["credentials_epoch"] == epoch + 1

    # Changed meanwhile: the same db-edit runs again on the newest revision.
    final = variant(base, 4)
    world.plan(
        {
            "race": world.file("theirs.kdbx", variant(base, 2)),
            "write": world.file("rekeyed-2.kdbx", variant(base, 3)),
        },
        {"write": world.file("rekeyed-3.kdbx", final)},
    )
    result = await world.run("db-edit", "Personal", "-p")
    assert result.code == 0
    assert "same master key change on the newest revision" in result.err
    again = world.calls()[-1]["args"]
    assert again[0] == "db-edit"
    assert Path(again[1]).name == "Personal.r3.kdbx"
    assert again[2:] == ["-p"]
    assert await world.blob() == (final, 4)
    assert (await world.record())["credentials_epoch"] == epoch + 2


async def test_a_session_asks_whether_the_master_key_changed(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    base = fixture_bytes()
    epoch = (await world.record())["credentials_epoch"]
    answers = iter(["n", "y"])
    monkeypatch.setattr("builtins.input", lambda _prompt="": next(answers))
    world.plan(
        {"write": world.file("one.kdbx", variant(base, 1))},
        {"write": world.file("two.kdbx", variant(base, 2))},
    )
    assert (await world.run("open", "Personal")).code == 0
    assert (await world.record())["credentials_epoch"] == epoch
    assert (await world.run("open", "Personal")).code == 0
    assert (await world.record())["credentials_epoch"] == epoch + 1
    assert [call["args"][0] for call in world.calls()] == ["open", "open"]


async def test_a_session_key_change_meeting_a_conflict_keeps_the_newest_key(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    base = fixture_bytes()
    epoch = (await world.record())["credentials_epoch"]
    merged = variant(base, 3)
    monkeypatch.setattr("builtins.input", lambda _prompt="": "y")
    world.plan(
        {
            "race": world.file("theirs.kdbx", variant(base, 1)),
            "write": world.file("ours.kdbx", variant(base, 2)),
        },
        {"write": world.file("merged.kdbx", merged)},
    )

    result = await world.run("open", "Personal")

    assert result.code == 0
    assert 'haskp db-edit "Personal" --set-password' in result.err
    merge = world.calls()[-1]["args"]
    # Both keys are asked for: no --same-credentials.
    assert merge[0] == "merge"
    assert "-s" not in merge
    assert await world.blob() == (merged, 3)
    assert (await world.record())["credentials_epoch"] == epoch


async def test_new_vaults_are_made_by_keepassxc_cli(world: World) -> None:
    made = variant(fixture_bytes(), 5)
    world.plan(
        {"write": world.file("new.kdbx", made)},
        {"write": world.file("imported.kdbx", made), "target": 1},
    )
    created = await world.run("db-create", "Work")
    assert created.code == 0
    assert "Added Work to Home Assistant" in created.out
    imported = await world.run("import", "export.xml", "Home", "--set-password")
    assert imported.code == 0
    create, import_ = world.calls()
    # A password is asked for unless the options choose the credentials.
    assert create["args"][0] == "db-create"
    assert Path(create["args"][1]).name == "Work.kdbx"
    assert create["args"][2:] == ["-p"]
    assert import_["args"][:2] == ["import", "export.xml"]
    assert import_["args"][3:] == ["--set-password"]
    labels = {vault["label"] for vault in (await world.listing())["vaults"]}
    assert labels == {"Personal", "Work", "Home"}


def test_the_server_names_the_cli_as_a_known_client() -> None:
    assert haskp.CLIENT_NAME in KNOWN_CLIENTS


@pytest.mark.skipif(
    REAL_KEEPASSXC is None and os.environ.get("HASKP_REQUIRE_KEEPASSXC") != "1",
    reason="keepassxc-cli is not installed (CI installs it)",
)
async def test_real_keepassxc_cli_merges_a_change_made_meanwhile(
    world: World, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    assert REAL_KEEPASSXC, "HASKP_REQUIRE_KEEPASSXC=1, but keepassxc-cli is missing"
    monkeypatch.setenv("FAKE_KP_REAL", REAL_KEEPASSXC)
    # Another device adds /Theirs while keepassxc-cli adds /Mine.
    world.plan({"race_add": "/Theirs"}, {})

    result = await world.run("add", "Personal", "/Mine")

    assert result.code == 0, result.err
    assert "now revision 2" in result.err
    data, revision = await world.blob()
    assert revision == 3
    merged = tmp_path / "merged.kdbx"
    merged.write_bytes(data)
    listing = await world.hass.async_add_executor_job(
        functools.partial(
            subprocess.run,
            [REAL_KEEPASSXC, "ls", str(merged)],
            input=f"{PASSWORD}\n",
            capture_output=True,
            text=True,
            check=False,
        )
    )
    assert listing.returncode == 0, listing.stderr
    assert {"Mine", "Theirs"} <= set(listing.stdout.split())


# --- Transport ----------------------------------------------------------------


def private_tls(folder: Path) -> tuple[Path, ssl.SSLContext]:
    """A private certificate authority, and a server context for 127.0.0.1.

    Returns the authority's certificate file (for ``--cafile``).
    """
    now = datetime.now(UTC)
    authority_key = ec.generate_private_key(ec.SECP256R1())
    authority = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test CA")])
    authority_cert = (
        x509.CertificateBuilder()
        .subject_name(authority)
        .issuer_name(authority)
        .public_key(authority_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(authority_key.public_key()),
            critical=False,
        )
        .sign(authority_key, hashes.SHA256())
    )
    key = ec.generate_private_key(ec.SECP256R1())
    cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "test")]))
        .issuer_name(authority)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=5))
        .not_valid_after(now + timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName(
                [x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
            ),
            critical=False,
        )
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(
            x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
        )
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False
        )
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(
                authority_key.public_key()
            ),
            critical=False,
        )
        .sign(authority_key, hashes.SHA256())
    )
    authority_file = folder / "authority.pem"
    authority_file.write_bytes(authority_cert.public_bytes(serialization.Encoding.PEM))
    cert_file = folder / "server.pem"
    cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_file = folder / "server.key"
    key_file.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    context.load_cert_chain(cert_file, key_file)
    return authority_file, context


@contextlib.asynccontextmanager
async def server_side_handshake_failure() -> AsyncIterator[None]:
    """Absorbs the test server's error about a handshake the client refused.

    Home Assistant's test harness fails a test on any error the event loop
    reports; here the refusal is the point.
    """
    loop = asyncio.get_running_loop()
    previous = loop.get_exception_handler()
    reported = asyncio.Event()

    def handler(event_loop: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
        if isinstance(context.get("exception"), (ssl.SSLError, ConnectionError)):
            reported.set()
        elif previous is not None:
            previous(event_loop, context)
        else:
            event_loop.default_exception_handler(context)

    loop.set_exception_handler(handler)
    try:
        yield
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(reported.wait(), 5)
    finally:
        loop.set_exception_handler(previous)


async def test_https_with_a_private_certificate_authority(
    world: World, hass: HomeAssistant, tmp_path: Path
) -> None:
    authority, context = await hass.async_add_executor_job(private_tls, tmp_path)
    server = TestServer(hass.http.app)
    await server.start_server(ssl=context)
    try:
        env = {**world.env, "HASKP_SERVER": f"https://127.0.0.1:{server.port}"}
        async with server_side_handshake_failure():
            refused = await world.run("vaults", env=env)
        assert refused.code == 1
        assert "is not trusted" in refused.err
        assert "--cafile" in refused.err

        trusted = {**env, "HASKP_CAFILE": str(authority)}
        assert (await world.run("vaults", env=trusted)).code == 0
        # The WebSocket goes over TLS too.
        assert (await world.run("lock-all", env=trusted)).code == 0
        changed = variant(fixture_bytes(), 1)
        world.plan({"write": world.file("changed.kdbx", changed)})
        assert (await world.run("add", "Personal", "/Example", env=trusted)).code == 0
        assert await world.blob() == (changed, 2)
    finally:
        await server.close()


async def test_redirects_are_not_followed(world: World) -> None:
    """A redirect would carry the access token to wherever it points."""
    reached: list[str] = []

    async def moved(_request: web.Request) -> web.Response:
        raise web.HTTPFound(location="/elsewhere")

    async def elsewhere(request: web.Request) -> web.Response:
        reached.append(request.headers.get("Authorization", ""))
        return web.json_response({"vaults": []})

    app = web.Application()
    app.router.add_get(f"{API_BASE}/vaults", moved)
    app.router.add_get("/elsewhere", elsewhere)
    server = TestServer(app)
    await server.start_server()
    try:
        env = {**world.env, "HASKP_SERVER": f"http://127.0.0.1:{server.port}"}
        result = await world.run("vaults", env=env)
    finally:
        await server.close()
    assert result.code == 1
    assert "answered 302" in result.err
    assert reached == []


# --- Connecting like a browser (RFC 8305) -------------------------------------

SILENT = (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::1", 8123, 0, 0))
ANSWERING = (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 8123))


async def test_http_and_the_websocket_try_addresses_like_browsers(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    used: list[tuple[str, int]] = []
    real = haskp.connect_tcp

    def recording(address: tuple[str, int], *args: Any) -> socket.socket:
        used.append(address)
        return real(address, *args)

    monkeypatch.setattr(haskp, "connect_tcp", recording)
    assert (await world.run("vaults")).code == 0  # HTTP
    http_connections = len(used)
    assert http_connections > 0
    assert (await world.run("lock-all")).code == 0  # the WebSocket
    assert len(used) > http_connections


def test_an_address_that_goes_nowhere_does_not_hold_up_the_next(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """IPv6 ``localhost`` that never answers costs a quarter second, not 21."""
    monkeypatch.setattr(
        haskp.socket, "getaddrinfo", lambda *_args, **_kwargs: [SILENT, ANSWERING]
    )
    released = threading.Event()
    late: list[socket.socket] = []
    attempts: list[tuple[Any, float | None]] = []

    def connect_one(info: Any, timeout: float | None, _source: Any) -> socket.socket:
        attempts.append((info[4], timeout))
        mine, theirs = socket.socketpair()
        theirs.close()
        if info is SILENT:
            released.wait(10)  # answers only after the other address won
            late.append(mine)
        return mine

    monkeypatch.setattr(haskp, "_connect_one", connect_one)
    started = time.monotonic()
    try:
        sock = haskp.connect_tcp(("localhost", 8123), 60)
    finally:
        released.set()
    elapsed = time.monotonic() - started
    sock.close()
    assert elapsed < 5
    assert attempts == [(SILENT[4], 60.0), (ANSWERING[4], 60.0)]
    # The connection that came too late is closed, not left open.
    for _ in range(200):
        if late and late[0].fileno() == -1:
            break
        time.sleep(0.01)
    assert late
    assert late[0].fileno() == -1


def test_a_failed_address_hands_over_at_once_and_the_last_error_is_raised(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        haskp.socket, "getaddrinfo", lambda *_args, **_kwargs: [SILENT, ANSWERING]
    )
    # A long delay: the second address may start only because the first failed.
    monkeypatch.setattr(haskp, "CONNECT_ATTEMPT_DELAY_SECONDS", 30)
    attempts: list[Any] = []

    def connect_one(info: Any, _timeout: float | None, _source: Any) -> socket.socket:
        attempts.append(info[4])
        raise ConnectionRefusedError(f"refused {len(attempts)}")

    monkeypatch.setattr(haskp, "_connect_one", connect_one)
    started = time.monotonic()
    with pytest.raises(ConnectionRefusedError, match="refused 2"):
        haskp.connect_tcp(("localhost", 8123), 60)
    assert time.monotonic() - started < 10
    assert attempts == [SILENT[4], ANSWERING[4]]


def test_connecting_gives_up_at_the_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        haskp.socket, "getaddrinfo", lambda *_args, **_kwargs: [SILENT, ANSWERING]
    )
    released = threading.Event()

    def connect_one(_info: Any, _timeout: float | None, _source: Any) -> socket.socket:
        released.wait(10)
        raise TimeoutError("timed out")

    monkeypatch.setattr(haskp, "_connect_one", connect_one)
    started = time.monotonic()
    try:
        with pytest.raises(TimeoutError):
            haskp.connect_tcp(("localhost", 8123), 0.5)
    finally:
        released.set()
    assert time.monotonic() - started < 5


def test_addresses_alternate_between_families() -> None:
    v6 = [(socket.AF_INET6, 0, 0, "", (f"2001:db8::{n}", 1, 0, 0)) for n in (1, 2)]
    v4 = [(socket.AF_INET, 0, 0, "", (f"192.0.2.{n}", 1)) for n in (1, 2, 3)]
    assert haskp.interleave_families([*v6, *v4]) == [v6[0], v4[0], v6[1], v4[1], v4[2]]
    assert haskp.interleave_families([v4[0], *v6]) == [v4[0], v6[0], v6[1]]


# --- Pure functions -----------------------------------------------------------


def test_shared_vaults_are_left_to_the_panel_and_extension() -> None:
    class Stub:
        def vaults(self) -> list[dict[str, Any]]:
            return [{"vault_id": "a" * 32, "label": "Family", "share": {"role": "x"}}]

    settings = haskp.Settings(
        folder=Path("unused"),
        server="https://ha.example.com",
        cafile=None,
        allow_http=False,
        keepassxc=None,
        env_token=None,
        token_path=Path("unused"),
    )
    context = haskp.Context(settings, haskp.Messages("en"), _api=Stub())
    with pytest.raises(haskp.CliError) as caught:
        haskp.own_vault(context, "Family")
    assert caught.value.key == "errors.shared_vault"


@pytest.mark.parametrize(
    ("value", "allow_http", "expected"),
    [
        ("https://ha.example.com", False, "https://ha.example.com"),
        (" https://ha.example.com:8123/ ", False, "https://ha.example.com:8123"),
        ("http://127.0.0.1:8123", False, "http://127.0.0.1:8123"),
        ("http://localhost:8123", False, "http://localhost:8123"),
        ("http://[::1]:8123", False, "http://[::1]:8123"),
        ("http://ha.example.com:8123", True, "http://ha.example.com:8123"),
    ],
)
def test_accepted_addresses(value: str, allow_http: bool, expected: str) -> None:
    assert haskp.normalise_server(value, allow_http=allow_http) == expected


@pytest.mark.parametrize(
    ("value", "key"),
    [
        ("http://ha.example.com:8123", "errors.plain_http"),
        ("ftp://ha.example.com", "errors.bad_server"),
        ("ha.example.com", "errors.bad_server"),
        ("https://alex@ha.example.com", "errors.bad_server"),
        ("https://ha.example.com/lovelace", "errors.bad_server"),
        ("https://ha.example.com/?next=1", "errors.bad_server"),
        ("https://ha.example.com:99999", "errors.bad_server"),
    ],
)
def test_refused_addresses(value: str, key: str) -> None:
    with pytest.raises(haskp.CliError) as caught:
        haskp.normalise_server(value, allow_http=False)
    assert caught.value.key == key


@pytest.mark.parametrize(
    ("command", "args", "expected"),
    [
        ("db-edit", ["--set-password"], True),
        ("db-edit", ["-p"], True),
        ("db-edit", ["-qp"], True),
        ("db-edit", ["--set-key-file", "new.key"], True),
        ("db-edit", ["--set-key-file=new.key"], True),
        ("db-edit", ["--unset-password"], True),
        ("db-edit", ["--unset-key-file"], True),
        ("db-edit", ["-k", "old.key"], False),
        # -k takes the rest as its value: the key file "p.key".
        ("db-edit", ["-kp.key"], False),
        ("db-edit", ["--", "--set-password"], False),
        # add's -p asks for the new entry's password.
        ("add", ["-p", "/Example"], False),
    ],
)
def test_master_key_changes(command: str, args: list[str], expected: bool) -> None:
    assert haskp.changes_master_key(command, args) is expected


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        (["/Example", "-u", "alex"], []),
        (["-k", "my.key", "/Example"], ["-k", "my.key"]),
        (["-kmy.key"], ["-k", "my.key"]),
        (["-qk", "my.key"], ["-k", "my.key"]),
        (["--key-file", "my.key"], ["--key-file", "my.key"]),
        (["--key-file=my.key"], ["--key-file", "my.key"]),
        (["--no-password", "-y", "2"], ["--no-password", "-y", "2"]),
        (["--", "-k", "my.key"], []),
    ],
)
def test_unlock_options(args: list[str], expected: list[str]) -> None:
    assert haskp.unlock_options(args) == expected


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        ([], False),
        (["-t", "2000"], False),
        (["-t2000"], False),
        (["-p"], True),
        (["-qp"], True),
        (["--set-password"], True),
        (["--set-key-file", "new.key"], True),
        (["-k", "new.key"], True),
    ],
)
def test_chosen_credentials(args: list[str], expected: bool) -> None:
    assert haskp.sets_credentials(args) is expected


def test_vaults_by_id_name_or_start_of_id() -> None:
    vaults = [
        {"vault_id": "0123456789abcdef0123456789abcdef", "label": "Personal"},
        {"vault_id": "0123ffff89abcdef0123456789abcdef", "label": "Work"},
        {"vault_id": "fedcba9876543210fedcba9876543210", "label": "Work"},
    ]
    assert haskp.find_vault(vaults, "personal") is vaults[0]
    assert haskp.find_vault(vaults, vaults[1]["vault_id"].upper()) is vaults[1]
    assert haskp.find_vault(vaults, "fedcba98") is vaults[2]
    for ref, key in (("WORK", "errors.ambiguous_vault"), ("0123", "errors.no_vault")):
        with pytest.raises(haskp.CliError) as caught:
            haskp.find_vault(vaults, ref)
        assert caught.value.key == key
    with pytest.raises(haskp.CliError) as caught:
        haskp.find_vault(vaults, "WORK")
    assert vaults[2]["vault_id"] in str(caught.value.params["ids"])


def test_file_names_are_safe() -> None:
    assert haskp.file_name("Personal") == "Personal.kdbx"
    assert haskp.file_name("a/b:c*?", "r2") == "a_b_c_.r2.kdbx"
    assert haskp.file_name("con") == "_con.kdbx"
    assert haskp.file_name("...") == "vault.kdbx"
    assert len(haskp.file_name("x" * 200)) == len("x" * 60 + ".kdbx")


@pytest.mark.parametrize(
    ("tag", "expected"),
    [
        ("ko_KR.UTF-8", "ko"),
        ("de_DE@euro", "de"),
        ("pt_BR", "pt"),
        ("zh_CN.UTF-8", "zh-Hans"),
        ("zh-Hans-SG", "zh-Hans"),
        ("zh_TW", None),
        ("C", None),
        ("POSIX", None),
        ("xx_XX", None),
    ],
)
def test_languages(tag: str, expected: str | None) -> None:
    assert haskp.match_language(tag) == expected


def test_language_order() -> None:
    assert haskp.pick_language({"HASKP_LANG": "ja", "LANG": "ko_KR.UTF-8"}) == "ja"
    assert haskp.pick_language({"LANG": "C.UTF-8", "LANGUAGE": "fr:en"}) == "fr"
    assert haskp.pick_language({"LC_ALL": "nl_NL.UTF-8", "LANG": "de_DE"}) == "nl"


def placeholders(text: str) -> list[str]:
    return sorted(set(re.findall(r"\{(\w+)\}", text)))


def test_every_language_has_every_message() -> None:
    folder = ROOT / "cli" / "locales"
    english = haskp.flatten(
        json.loads((folder / "en.json").read_text(encoding="utf-8"))
    )
    assert sorted(path.stem for path in folder.glob("*.json")) == sorted(
        haskp.LANGUAGES
    )
    for language in haskp.LANGUAGES:
        catalog = haskp.flatten(
            json.loads((folder / f"{language}.json").read_text(encoding="utf-8"))
        )
        assert catalog.keys() == english.keys(), language
        for key, text in catalog.items():
            assert text.strip(), (language, key)
            assert placeholders(text) == placeholders(english[key]), (language, key)


def test_every_message_the_code_uses_exists() -> None:
    source = (ROOT / "cli" / "haskp.py").read_text(encoding="utf-8")
    english = haskp.flatten(
        json.loads((ROOT / "cli" / "locales" / "en.json").read_text(encoding="utf-8"))
    )
    used = set(
        re.findall(
            r"[\"']((?:errors|sync|login|logout|info|vaults|backups|devices|restore"
            r"|revoke|lock_all|create)\.\w+)[\"']",
            source,
        )
    )
    used |= {"usage", "cancelled", "saved_file"}
    for columns in re.findall(r"table\(context, \[([^\]]*)\]", source):
        used |= {f"columns.{name}" for name in re.findall(r"\"(\w+)\"", columns)}
    assert used == set(english)
