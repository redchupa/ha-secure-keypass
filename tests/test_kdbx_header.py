"""Outer KDBX header checks: real files are accepted, anything else is refused."""

from __future__ import annotations

import hashlib
import struct

import pytest

from custom_components.ha_secure_keypass.kdbx_header import (
    KdbxHeaderError,
    parse_kdbx_header,
)

from .conftest import fixture_bytes


def test_kdbx4_chacha20_argon2id() -> None:
    """The project default: KDBX 4, ChaCha20, Argon2id with its parameters."""
    info = parse_kdbx_header(fixture_bytes("kdbx4-chacha20-argon2id.kdbx"))
    assert info.version_major == 4
    assert info.cipher == "chacha20"
    assert info.kdf == "argon2id"
    assert info.kdf_memory == 1024 * 1024
    assert info.kdf_iterations == 2
    assert info.kdf_parallelism == 1


def test_kdbx4_aes_argon2d() -> None:
    """AES-256 with Argon2d (KeePassXC's older default)."""
    info = parse_kdbx_header(fixture_bytes("kdbx4-aes-argon2d.kdbx"))
    assert (info.cipher, info.kdf) == ("aes256", "argon2d")


def test_kdbx4_aes_kdf() -> None:
    """KDBX 4 with AES-KDF reports its rounds as iterations."""
    info = parse_kdbx_header(fixture_bytes("kdbx4-aes-aeskdf.kdbx"))
    assert (info.cipher, info.kdf, info.kdf_iterations) == ("aes256", "aes-kdf", 1000)
    assert info.kdf_memory is None


def test_kdbx31() -> None:
    """KDBX 3.1 (keepassxc-cli db-create still writes it) is accepted."""
    info = parse_kdbx_header(fixture_bytes("kdbx31-aes.kdbx"))
    assert info.version == "3.1"
    assert (info.cipher, info.kdf, info.kdf_iterations) == ("aes256", "aes-kdf", 1000)


def test_as_dict_has_no_secret_material() -> None:
    """Only encryption settings end up in the index."""
    info = parse_kdbx_header(fixture_bytes())
    assert set(info.as_dict()) == {
        "version",
        "cipher",
        "kdf",
        "kdf_memory",
        "kdf_iterations",
        "kdf_parallelism",
    }


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"not a vault at all",
        b'{"password": "hunter2"}',
        b"PK\x03\x04" + b"\x00" * 64,
        # KeePass 1.x signature
        struct.pack("<II", 0x9AA2D903, 0xB54BFB65) + b"\x00" * 64,
        # Unknown second signature
        struct.pack("<II", 0x9AA2D903, 0x12345678) + b"\x00" * 64,
        # KDBX 5 (unknown major version)
        struct.pack("<IIHH", 0x9AA2D903, 0xB54BFB67, 0, 5) + b"\x00" * 64,
    ],
)
def test_rejects_non_kdbx(data: bytes) -> None:
    """Uploads that are not KDBX 3/4 files are refused."""
    with pytest.raises(KdbxHeaderError):
        parse_kdbx_header(data)


def test_rejects_truncated_header() -> None:
    """A file cut inside the header is refused."""
    data = fixture_bytes()
    with pytest.raises(KdbxHeaderError):
        parse_kdbx_header(data[:40])


def test_rejects_header_checksum_mismatch() -> None:
    """KDBX 4 stores SHA-256 of the header; a flipped byte is detected."""
    data = bytearray(fixture_bytes())
    data[20] ^= 0xFF
    with pytest.raises(KdbxHeaderError):
        parse_kdbx_header(bytes(data))


def test_rejects_oversized_header_field() -> None:
    """A field length beyond the data is refused instead of over-reading."""
    header = struct.pack("<IIHH", 0x9AA2D903, 0xB54BFB67, 0, 4)
    header += struct.pack("<BI", 2, 0xFFFFFFF0)
    with pytest.raises(KdbxHeaderError):
        parse_kdbx_header(header + b"\x00" * 32)


def test_rejects_missing_cipher() -> None:
    """A syntactically valid header without a cipher id is refused."""
    header = struct.pack("<IIHH", 0x9AA2D903, 0xB54BFB67, 0, 4)
    header += struct.pack("<BI", 0, 4) + b"\r\n\r\n"
    data = header + hashlib.sha256(header).digest() + b"\x00" * 32
    with pytest.raises(KdbxHeaderError):
        parse_kdbx_header(data)
