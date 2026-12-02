"""HTTP API: create, download, upload with If-Match, limits and ownership.

Covers the M1 acceptance list: other users get 403, a stale If-Match gets 412,
oversized uploads 413, non-KDBX uploads are refused, backups are created and
pruned.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from urllib.parse import quote

from aiohttp.test_utils import TestClient
from homeassistant.core import HomeAssistant
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.ha_secure_keypass.const import API_BASE, EVENT_VAULT_UPDATED
from custom_components.ha_secure_keypass.models import RateLimiter
from custom_components.ha_secure_keypass.vault_manager import Limits

from .conftest import fixture_bytes, sha256_hex

type ClientFactory = Callable[..., Awaitable[TestClient]]

VAULT_A = fixture_bytes("kdbx4-chacha20-argon2id.kdbx")
VAULT_B = fixture_bytes("kdbx4-aes-argon2d.kdbx")
VAULT_C = fixture_bytes("kdbx31-aes.kdbx")


async def create_vault(
    client: TestClient, data: bytes = VAULT_A, label: str = "Personal"
) -> dict[str, Any]:
    """POST a vault and return the record."""
    response = await client.post(
        f"{API_BASE}/vaults",
        data=data,
        headers={"X-HASKP-Label": quote(label), "X-HASKP-SHA256": sha256_hex(data)},
    )
    assert response.status == 201, await response.text()
    return await response.json()


async def put_blob(
    client: TestClient, vault_id: str, data: bytes, if_match: int | str | None
) -> Any:
    """PUT a new revision."""
    headers = {"X-HASKP-SHA256": sha256_hex(data), "X-HASKP-Client": "panel"}
    if if_match is not None:
        headers["If-Match"] = f'"{if_match}"' if isinstance(if_match, int) else if_match
    return await client.put(
        f"{API_BASE}/vaults/{vault_id}/blob", data=data, headers=headers
    )


@pytest.fixture
async def client(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_client: ClientFactory
) -> TestClient:
    """Client of the admin test user (owner in these tests)."""
    return await hass_client()


@pytest.fixture
async def other_client(
    setup_entry: MockConfigEntry,
    hass_client: ClientFactory,
    hass_read_only_access_token: str,
) -> TestClient:
    """Client of a second, non-admin user."""
    return await hass_client(hass_read_only_access_token)


async def test_info(client: TestClient) -> None:
    """Info reports the API version and limits."""
    response = await client.get(f"{API_BASE}/info")
    assert response.status == 200
    body = await response.json()
    assert body["api_version"] == 1
    assert body["limits"]["max_vault_bytes"] == 32 * 1024 * 1024
    assert body["limits"]["max_vaults_per_user"] == 10


async def test_requires_authentication(
    setup_entry: MockConfigEntry, hass_client_no_auth: ClientFactory
) -> None:
    """Every API route needs a Home Assistant token."""
    anonymous = await hass_client_no_auth()
    for path in ("/info", "/vaults", f"/vaults/{'0' * 32}/blob"):
        response = await anonymous.get(f"{API_BASE}{path}")
        assert response.status == 401, path


async def test_create_list_download(
    hass: HomeAssistant, client: TestClient, isolated_config_dir: Path
) -> None:
    """A created vault is listed and downloads byte-identical."""
    record = await create_vault(client, label="가족 금고")
    assert record["revision"] == 1
    assert record["label"] == "가족 금고"
    assert record["kdbx"]["cipher"] == "chacha20"
    assert record["kdbx"]["kdf"] == "argon2id"
    assert record["sha256"] == sha256_hex(VAULT_A)

    listing = await (await client.get(f"{API_BASE}/vaults")).json()
    assert [v["vault_id"] for v in listing["vaults"]] == [record["vault_id"]]

    response = await client.get(f"{API_BASE}/vaults/{record['vault_id']}/blob")
    assert response.status == 200
    assert response.headers["ETag"] == '"1"'
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers["X-HASKP-SHA256"] == sha256_hex(VAULT_A)
    assert await response.read() == VAULT_A

    # The file on disk is the uploaded ciphertext, nothing else (D1, I1).
    stored = (
        isolated_config_dir / "ha_secure_keypass" / "vaults" / record["vault_id"]
    ) / "current.kdbx"
    assert stored.read_bytes() == VAULT_A


async def test_if_none_match(client: TestClient) -> None:
    """Clients that already have the revision get 304."""
    record = await create_vault(client)
    response = await client.get(
        f"{API_BASE}/vaults/{record['vault_id']}/blob",
        headers={"If-None-Match": '"1"'},
    )
    assert response.status == 304


async def test_upload_with_if_match(hass: HomeAssistant, client: TestClient) -> None:
    """Upload with the current revision succeeds and fires an event without
    labels or contents."""
    events: list[Any] = []
    hass.bus.async_listen(EVENT_VAULT_UPDATED, events.append)
    record = await create_vault(client)
    vault_id = record["vault_id"]

    response = await put_blob(client, vault_id, VAULT_B, 1)
    assert response.status == 200, await response.text()
    body = await response.json()
    assert body["revision"] == 2
    assert response.headers["ETag"] == '"2"'

    download = await client.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert await download.read() == VAULT_B
    await hass.async_block_till_done()
    assert [event.data["revision"] for event in events] == [1, 2]
    assert set(events[-1].data) == {"vault_id", "revision", "user_id", "client"}


async def test_credentials_change_bumps_the_epoch(client: TestClient) -> None:
    """An upload that says it carries a new master key bumps credentials_epoch;
    ordinary uploads do not (M3 master key change, quick unlock in M5)."""
    record = await create_vault(client)
    vault_id = record["vault_id"]
    assert record["credentials_epoch"] == 0

    response = await put_blob(client, vault_id, VAULT_B, 1)
    assert (await response.json())["credentials_epoch"] == 0

    response = await client.put(
        f"{API_BASE}/vaults/{vault_id}/blob",
        data=VAULT_A,
        headers={
            "X-HASKP-SHA256": sha256_hex(VAULT_A),
            "If-Match": '"2"',
            "X-HASKP-Credentials-Changed": "1",
        },
    )
    assert response.status == 200, await response.text()
    assert (await response.json())["credentials_epoch"] == 1

    # A refused upload changes nothing.
    stale = await client.put(
        f"{API_BASE}/vaults/{vault_id}/blob",
        data=VAULT_B,
        headers={
            "X-HASKP-SHA256": sha256_hex(VAULT_B),
            "If-Match": '"1"',
            "X-HASKP-Credentials-Changed": "1",
        },
    )
    assert stale.status == 412
    listed = await client.get(f"{API_BASE}/vaults")
    [vault] = (await listed.json())["vaults"]
    assert vault["credentials_epoch"] == 1


async def test_stale_if_match_returns_412(client: TestClient) -> None:
    """A client that missed a revision must pull and merge first."""
    record = await create_vault(client)
    vault_id = record["vault_id"]
    assert (await put_blob(client, vault_id, VAULT_B, 1)).status == 200

    response = await put_blob(client, vault_id, VAULT_C, 1)
    assert response.status == 412
    assert await response.json() == {"code": "revision_conflict", "current_revision": 2}
    # Nothing changed.
    download = await client.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert await download.read() == VAULT_B


async def test_missing_if_match_returns_428(client: TestClient) -> None:
    """Blind overwrites are refused."""
    record = await create_vault(client)
    response = await put_blob(client, record["vault_id"], VAULT_B, None)
    assert response.status == 428
    assert (await response.json())["code"] == "precondition_required"


async def test_weak_and_unquoted_etags_are_accepted(client: TestClient) -> None:
    """``7`` and ``W/"7"`` mean revision 7."""
    record = await create_vault(client)
    assert (await put_blob(client, record["vault_id"], VAULT_B, "1")).status == 200
    assert (await put_blob(client, record["vault_id"], VAULT_C, 'W/"2"')).status == 200


@pytest.mark.parametrize(
    "body",
    [
        b'{"password": "hunter2", "title": "Bank"}',
        b"plain text secret",
        b"",
        fixture_bytes()[:30],
    ],
)
async def test_non_kdbx_upload_is_refused(client: TestClient, body: bytes) -> None:
    """Plaintext or broken files never reach the disk (I1)."""
    response = await client.post(
        f"{API_BASE}/vaults", data=body, headers={"X-HASKP-Label": "x"}
    )
    assert response.status == 400
    assert (await response.json())["code"] == "invalid_kdbx"
    listing = await (await client.get(f"{API_BASE}/vaults")).json()
    assert listing["vaults"] == []


async def test_non_kdbx_put_is_refused(client: TestClient) -> None:
    """A PUT with a non-KDBX body keeps the old revision."""
    record = await create_vault(client)
    response = await put_blob(client, record["vault_id"], b"not kdbx", 1)
    assert response.status == 400
    assert (await response.json())["code"] == "invalid_kdbx"


async def test_checksum_mismatch(client: TestClient) -> None:
    """A corrupted transfer is detected with the SHA-256 header."""
    response = await client.post(
        f"{API_BASE}/vaults",
        data=VAULT_A,
        headers={"X-HASKP-Label": "x", "X-HASKP-SHA256": "0" * 64},
    )
    assert response.status == 400
    assert (await response.json())["code"] == "checksum_mismatch"


async def test_size_limit(setup_entry: MockConfigEntry, client: TestClient) -> None:
    """Uploads above the configured maximum get 413 (create and update)."""
    manager = setup_entry.runtime_data.manager
    record = await create_vault(client)
    manager.limits = Limits(
        max_vault_bytes=len(VAULT_A) + 10,
        max_vaults_per_user=10,
        backup_keep_recent=20,
        backup_keep_days=30,
    )
    too_big = VAULT_A + b"\x00" * 100
    response = await client.post(
        f"{API_BASE}/vaults", data=too_big, headers={"X-HASKP-Label": "x"}
    )
    assert response.status == 413
    assert (await response.json())["code"] == "too_large"

    response = await put_blob(client, record["vault_id"], too_big, 1)
    assert response.status == 413


async def test_other_user_gets_403(
    client: TestClient, other_client: TestClient
) -> None:
    """Ownership isolation: another user cannot read, write or list a vault."""
    record = await create_vault(client)
    vault_id = record["vault_id"]

    response = await other_client.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert response.status == 403
    assert (await response.json())["code"] == "forbidden"

    response = await put_blob(other_client, vault_id, VAULT_B, 1)
    assert response.status == 403

    response = await other_client.get(f"{API_BASE}/vaults/{vault_id}/backups/1/blob")
    assert response.status == 403

    listing = await (await other_client.get(f"{API_BASE}/vaults")).json()
    assert listing["vaults"] == []

    # The owner still has revision 1 untouched.
    download = await client.get(f"{API_BASE}/vaults/{vault_id}/blob")
    assert download.headers["ETag"] == '"1"'


async def test_unknown_and_malformed_vault_ids(client: TestClient) -> None:
    """Unknown ids are 404; ids that are not 32 hex chars never touch the disk."""
    for vault_id in ("0" * 32, "ABCDEF" * 6, "0" * 31):
        response = await client.get(f"{API_BASE}/vaults/{vault_id}/blob")
        assert response.status == 404, vault_id
    # Traversal attempts are stopped by Home Assistant's security filter.
    response = await client.get(f"{API_BASE}/vaults/..%2F..%2Fsecrets/blob")
    assert response.status in (400, 404)


async def test_backup_created_before_overwrite(client: TestClient) -> None:
    """I8: every overwrite keeps the previous revision as a backup."""
    record = await create_vault(client)
    vault_id = record["vault_id"]
    assert (await put_blob(client, vault_id, VAULT_B, 1)).status == 200
    assert (await put_blob(client, vault_id, VAULT_C, 2)).status == 200

    first = await client.get(f"{API_BASE}/vaults/{vault_id}/backups/1/blob")
    assert first.status == 200
    assert await first.read() == VAULT_A
    second = await client.get(f"{API_BASE}/vaults/{vault_id}/backups/2/blob")
    assert await second.read() == VAULT_B
    missing = await client.get(f"{API_BASE}/vaults/{vault_id}/backups/3/blob")
    assert missing.status == 404


async def test_backups_are_pruned(
    setup_entry: MockConfigEntry, client: TestClient, isolated_config_dir: Path
) -> None:
    """Only the configured number of recent backups is kept."""
    manager = setup_entry.runtime_data.manager
    manager.limits = Limits(
        max_vault_bytes=1024 * 1024,
        max_vaults_per_user=10,
        backup_keep_recent=2,
        backup_keep_days=0,
    )
    record = await create_vault(client)
    vault_id = record["vault_id"]
    bodies = [VAULT_B, VAULT_C, VAULT_A, VAULT_B]
    for revision, body in enumerate(bodies, start=1):
        assert (await put_blob(client, vault_id, body, revision)).status == 200

    backup_dir = (
        isolated_config_dir / "ha_secure_keypass" / "vaults" / vault_id / "backups"
    )
    assert sorted(path.name for path in backup_dir.iterdir()) == [
        "3.kdbx",
        "4.kdbx",
    ]


async def test_write_rate_limit(
    setup_entry: MockConfigEntry, client: TestClient
) -> None:
    """Writes beyond the per-minute limit get 429."""
    setup_entry.runtime_data.rate_limiter = RateLimiter(per_minute=2)
    record = await create_vault(client)
    assert (await put_blob(client, record["vault_id"], VAULT_B, 1)).status == 200
    response = await put_blob(client, record["vault_id"], VAULT_C, 2)
    assert response.status == 429
    assert (await response.json())["code"] == "rate_limited"


async def test_vault_quota(setup_entry: MockConfigEntry, client: TestClient) -> None:
    """A user cannot own more than the allowed number of vaults."""
    setup_entry.runtime_data.manager.limits = Limits(
        max_vault_bytes=1024 * 1024,
        max_vaults_per_user=1,
        backup_keep_recent=20,
        backup_keep_days=30,
    )
    await create_vault(client)
    response = await client.post(
        f"{API_BASE}/vaults", data=VAULT_A, headers={"X-HASKP-Label": "Two"}
    )
    assert response.status == 403
    assert (await response.json())["code"] == "quota_exceeded"


@pytest.mark.parametrize("label", ["", "   ", "x" * 101, "bad\x07label"])
async def test_invalid_labels(client: TestClient, label: str) -> None:
    """Labels are trimmed, non-empty, at most 100 characters, no controls."""
    response = await client.post(
        f"{API_BASE}/vaults", data=VAULT_A, headers={"X-HASKP-Label": quote(label)}
    )
    assert response.status == 400
    assert (await response.json())["code"] == "invalid_request"


async def test_unloaded_entry_returns_503(
    hass: HomeAssistant, setup_entry: MockConfigEntry, client: TestClient
) -> None:
    """Routes stay registered but refuse to work while the entry is unloaded."""
    assert await hass.config_entries.async_unload(setup_entry.entry_id)
    response = await client.get(f"{API_BASE}/vaults")
    assert response.status == 503
    assert (await response.json())["code"] == "not_loaded"
