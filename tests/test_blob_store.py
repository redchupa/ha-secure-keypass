"""File storage: atomic writes, permissions and the backup retention policy."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import os
from pathlib import Path
import stat
import sys

import pytest

from custom_components.ha_secure_keypass.blob_store import (
    BackupInfo,
    BlobStore,
    backups_to_keep,
    check_vault_id,
)

VAULT_ID = "0123456789abcdef0123456789abcdef"
NOW = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)


def test_rejects_path_like_vault_ids(tmp_path: Path) -> None:
    """Only 32 lowercase hex characters may become a folder name."""
    store = BlobStore(tmp_path)
    for bad in ("../etc", "A" * 32, "0" * 31, "0" * 33, "", "0" * 31 + "/"):
        with pytest.raises(ValueError, match="invalid vault id"):
            store.vault_dir(bad)
    assert check_vault_id(VAULT_ID) == VAULT_ID


def test_write_backup_read(tmp_path: Path) -> None:
    """The live file and its backup are written and read back."""
    store = BlobStore(tmp_path)
    store.write_current(VAULT_ID, b"one")
    store.backup_current(VAULT_ID, 1)
    store.write_current(VAULT_ID, b"two")
    assert store.read_current(VAULT_ID) == b"two"
    assert store.read_backup(VAULT_ID, 1) == b"one"
    assert [b.revision for b in store.list_backups(VAULT_ID)] == [1]
    # No temporary files are left behind.
    assert sorted(p.name for p in store.vault_dir(VAULT_ID).iterdir()) == [
        "backups",
        "current.kdbx",
    ]


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX permissions")
def test_permissions(tmp_path: Path) -> None:
    """Vault files are 0600 and folders 0700."""
    store = BlobStore(tmp_path)
    store.write_current(VAULT_ID, b"secret ciphertext")
    store.backup_current(VAULT_ID, 1)
    assert stat.S_IMODE(os.stat(store.current_path(VAULT_ID)).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(store.backup_path(VAULT_ID, 1)).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(store.vault_dir(VAULT_ID)).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(store.backup_dir(VAULT_ID)).st_mode) == 0o700


def test_list_backups_ignores_foreign_files(tmp_path: Path) -> None:
    """Only ``<revision>.kdbx`` files count as backups."""
    store = BlobStore(tmp_path)
    store.write_current(VAULT_ID, b"x")
    store.backup_current(VAULT_ID, 3)
    folder = store.backup_dir(VAULT_ID)
    (folder / "notes.txt").write_text("x")
    (folder / "abc.kdbx").write_bytes(b"x")
    assert [b.revision for b in store.list_backups(VAULT_ID)] == [3]


def _backup(revision: int, age: timedelta) -> BackupInfo:
    return BackupInfo(revision=revision, size=1, created_at=NOW - age)


def test_retention_keeps_recent_and_one_per_day() -> None:
    """Newest N, plus the newest backup of each day inside the window."""
    backups = [
        _backup(10, timedelta(minutes=1)),
        _backup(9, timedelta(minutes=2)),
        _backup(8, timedelta(minutes=3)),
        _backup(7, timedelta(days=1, minutes=1)),
        _backup(6, timedelta(days=1, minutes=5)),
        _backup(5, timedelta(days=3)),
        _backup(4, timedelta(days=40)),
    ]
    keep = backups_to_keep(backups, keep_recent=2, keep_days=30, now=NOW)
    # 10, 9 recent; 10 also newest of today; 7 newest of yesterday; 5 of day -3.
    assert keep == {10, 9, 7, 5}


def test_retention_without_daily_window() -> None:
    """``keep_days = 0`` keeps only the recent ones."""
    backups = [_backup(r, timedelta(days=r)) for r in range(1, 6)]
    assert backups_to_keep(backups, keep_recent=2, keep_days=0, now=NOW) == {5, 4}


def test_prune_and_trash(tmp_path: Path) -> None:
    """Pruning deletes files; trashing moves the whole folder."""
    store = BlobStore(tmp_path)
    store.write_current(VAULT_ID, b"x")
    for revision in range(1, 5):
        store.backup_current(VAULT_ID, revision)
    removed = store.prune_backups(VAULT_ID, keep_recent=1, keep_days=0, now=NOW)
    assert sorted(removed) == [1, 2, 3]
    assert [b.revision for b in store.list_backups(VAULT_ID)] == [4]

    target = store.move_to_trash(VAULT_ID, NOW)
    assert target is not None
    assert not store.vault_dir(VAULT_ID).exists()
    assert (target / "current.kdbx").read_bytes() == b"x"
    assert store.purge_trash(NOW + timedelta(days=29), 30) == []
    assert store.purge_trash(NOW + timedelta(days=31), 30) == [target.name]
