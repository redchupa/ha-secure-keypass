"""Vault files on disk: current ciphertext, backups and trash.

Layout under ``<config>/ha_secure_keypass/`` (PLAN.md §4.5)::

    vaults/<vault_id>/current.kdbx
    vaults/<vault_id>/backups/<revision>.kdbx
    trash/<vault_id>-<unix time>/          deleted vaults, purged after 30 days

Every method here is blocking and must run in the executor. Writes go to a
temporary file in the same folder, are flushed with ``fsync`` and moved into
place with ``os.replace``, so a crash leaves either the old or the new file.
Files are created ``0600`` and folders ``0700``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import os
from pathlib import Path
import secrets
import shutil
from typing import Final

from .const import VAULT_ID_RE

CURRENT_NAME: Final = "current.kdbx"
BACKUP_SUFFIX: Final = ".kdbx"
FILE_MODE: Final = 0o600
DIR_MODE: Final = 0o700


@dataclass(frozen=True, slots=True)
class BackupInfo:
    """One backup file. ``created_at`` is the file's modification time."""

    revision: int
    size: int
    created_at: datetime

    def as_dict(self) -> dict[str, int | str]:
        """Serialisable form for the WebSocket API."""
        return {
            "revision": self.revision,
            "size": self.size,
            "created_at": self.created_at.isoformat(),
        }


def check_vault_id(vault_id: str) -> str:
    """Return ``vault_id`` if it is a server generated id, else raise."""
    if not VAULT_ID_RE.fullmatch(vault_id):
        raise ValueError("invalid vault id")
    return vault_id


class BlobStore:
    """Blocking file operations for vault ciphertext."""

    def __init__(self, root: Path) -> None:
        """Use ``root`` (``<config>/ha_secure_keypass``) as the base folder."""
        self.root = root

    # ------------------------------------------------------------------ paths

    def vault_dir(self, vault_id: str) -> Path:
        """Folder of one vault."""
        return self.root / "vaults" / check_vault_id(vault_id)

    def current_path(self, vault_id: str) -> Path:
        """Path of the live vault file."""
        return self.vault_dir(vault_id) / CURRENT_NAME

    def backup_dir(self, vault_id: str) -> Path:
        """Folder holding the backup ring of one vault."""
        return self.vault_dir(vault_id) / "backups"

    def backup_path(self, vault_id: str, revision: int) -> Path:
        """Path of the backup taken from ``revision``."""
        if revision < 1:
            raise ValueError("invalid revision")
        return self.backup_dir(vault_id) / f"{revision}{BACKUP_SUFFIX}"

    # ------------------------------------------------------------- operations

    def write_current(self, vault_id: str, data: bytes) -> None:
        """Atomically replace the live vault file."""
        _ensure_dir(self.vault_dir(vault_id))
        _atomic_write(self.current_path(vault_id), data)

    def read_current(self, vault_id: str) -> bytes:
        """Read the live vault file."""
        return self.current_path(vault_id).read_bytes()

    def exists(self, vault_id: str) -> bool:
        """Whether the live vault file exists."""
        return self.current_path(vault_id).is_file()

    def backup_current(self, vault_id: str, revision: int) -> bool:
        """Copy the live file to ``backups/<revision>.kdbx`` (invariant I8).

        Returns False when there is no live file to copy.
        """
        source = self.current_path(vault_id)
        if not source.is_file():
            return False
        _ensure_dir(self.backup_dir(vault_id))
        _atomic_write(self.backup_path(vault_id, revision), source.read_bytes())
        return True

    def read_backup(self, vault_id: str, revision: int) -> bytes:
        """Read one backup."""
        return self.backup_path(vault_id, revision).read_bytes()

    def list_backups(self, vault_id: str) -> list[BackupInfo]:
        """Backups of a vault, newest revision first."""
        folder = self.backup_dir(vault_id)
        if not folder.is_dir():
            return []
        backups: list[BackupInfo] = []
        for path in folder.iterdir():
            stem = path.name.removesuffix(BACKUP_SUFFIX)
            if not path.is_file() or path.suffix != BACKUP_SUFFIX or not stem.isdigit():
                continue
            stat = path.stat()
            backups.append(
                BackupInfo(
                    revision=int(stem),
                    size=stat.st_size,
                    created_at=datetime.fromtimestamp(stat.st_mtime, tz=UTC),
                )
            )
        backups.sort(key=lambda backup: backup.revision, reverse=True)
        return backups

    def prune_backups(
        self, vault_id: str, keep_recent: int, keep_days: int, now: datetime
    ) -> list[int]:
        """Apply the retention policy and return the deleted revisions."""
        backups = self.list_backups(vault_id)
        keep = backups_to_keep(backups, keep_recent, keep_days, now)
        removed: list[int] = []
        for backup in backups:
            if backup.revision not in keep:
                self.backup_path(vault_id, backup.revision).unlink(missing_ok=True)
                removed.append(backup.revision)
        return removed

    def move_to_trash(self, vault_id: str, now: datetime) -> Path | None:
        """Move a whole vault folder to the trash and return its new path."""
        source = self.vault_dir(vault_id)
        if not source.is_dir():
            return None
        trash = self.root / "trash"
        _ensure_dir(trash)
        target = trash / f"{vault_id}-{int(now.timestamp())}"
        source.rename(target)
        return target

    def purge_trash(self, now: datetime, retention_days: int) -> list[str]:
        """Delete trashed vaults older than ``retention_days``."""
        trash = self.root / "trash"
        if not trash.is_dir():
            return []
        cutoff = now - timedelta(days=retention_days)
        purged: list[str] = []
        for path in trash.iterdir():
            vault_id, _, stamp = path.name.partition("-")
            if not path.is_dir() or not VAULT_ID_RE.fullmatch(vault_id):
                continue
            if not stamp.isdigit():
                continue
            if datetime.fromtimestamp(int(stamp), tz=UTC) < cutoff:
                shutil.rmtree(path)
                purged.append(path.name)
        return purged


def backups_to_keep(
    backups: list[BackupInfo], keep_recent: int, keep_days: int, now: datetime
) -> set[int]:
    """Retention: the newest ``keep_recent`` backups plus the newest backup of
    each of the last ``keep_days`` days (PLAN.md §4.5)."""
    newest_first = sorted(backups, key=lambda backup: backup.revision, reverse=True)
    keep = {backup.revision for backup in newest_first[: max(keep_recent, 0)]}
    if keep_days > 0:
        cutoff = now - timedelta(days=keep_days)
        days_seen: set[str] = set()
        for backup in newest_first:
            if backup.created_at < cutoff:
                continue
            day = backup.created_at.date().isoformat()
            if day not in days_seen:
                days_seen.add(day)
                keep.add(backup.revision)
    return keep


def _ensure_dir(path: Path) -> None:
    path.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
    # mkdir honours the umask; make the mode explicit for the vault folders.
    path.chmod(DIR_MODE)


def _atomic_write(path: Path, data: bytes) -> None:
    temp = path.with_name(f".{path.name}.{secrets.token_hex(6)}.tmp")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, FILE_MODE)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    _fsync_dir(path.parent)


def _fsync_dir(path: Path) -> None:
    """Persist the rename itself; not available on every platform."""
    if not hasattr(os, "O_DIRECTORY"):
        return
    try:
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)
