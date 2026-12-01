"""Reads the unencrypted outer header of a KDBX file.

The server never decrypts a vault (PLAN.md D1). It only looks at the outer
header, which KeePass leaves in the clear, to refuse uploads that are not KDBX
files and to record the encryption settings shown in the panel.

Layout (little endian), see KeePass ``KdbxFile`` and KeePassXC ``KeePass2``:

    uint32 signature1 = 0x9AA2D903
    uint32 signature2 = 0xB54BFB67
    uint16 version minor, uint16 version major
    header fields: uint8 id, length (uint16 in KDBX 3, uint32 in KDBX 4), data
    ... until field id 0 (end of header)
    KDBX 4 only: SHA-256 of the header bytes, then HMAC-SHA256 (needs the key)
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import struct
from typing import Final

SIGNATURE_1: Final = 0x9AA2D903
SIGNATURE_2: Final = 0xB54BFB67
# KeePass 1.x (.kdb) and the pre-release KeePass 2 format share signature 1.
SIGNATURE_2_KDB: Final = 0xB54BFB65

SUPPORTED_MAJOR_VERSIONS: Final = frozenset({3, 4})

# A real header is a few hundred bytes. Anything far beyond is not a vault.
MAX_HEADER_BYTES: Final = 64 * 1024

FIELD_END: Final = 0
FIELD_CIPHER_ID: Final = 2
FIELD_COMPRESSION: Final = 3
FIELD_TRANSFORM_ROUNDS: Final = 6
FIELD_KDF_PARAMETERS: Final = 11

CIPHERS: Final = {
    bytes.fromhex("31c1f2e6bf714350be5805216afc5aff"): "aes256",
    bytes.fromhex("d6038a2b8b6f4cb5a524339a31dbb59a"): "chacha20",
    bytes.fromhex("ad68f29f576f4bb9a36ad47af965346c"): "twofish",
}
KDFS: Final = {
    bytes.fromhex("c9d9f39a628a4460bf740d08c18a4fea"): "aes-kdf",
    bytes.fromhex("ef636ddf8c29444b91f7a9a403e30a0c"): "argon2d",
    bytes.fromhex("9e298b1956db4773b23dfc3ec6f0a1e6"): "argon2id",
}

# VarDictionary value types (KDBX 4).
VD_UINT32: Final = 0x04
VD_UINT64: Final = 0x05
VD_BOOL: Final = 0x08
VD_INT32: Final = 0x0C
VD_INT64: Final = 0x0D
VD_STRING: Final = 0x18
VD_BYTES: Final = 0x42


class KdbxHeaderError(ValueError):
    """The bytes are not a KDBX file this integration accepts."""


@dataclass(frozen=True, slots=True)
class KdbxHeaderInfo:
    """Encryption settings from the outer header. Contains no secrets."""

    version_major: int
    version_minor: int
    cipher: str
    kdf: str
    kdf_memory: int | None = None
    kdf_iterations: int | None = None
    kdf_parallelism: int | None = None

    @property
    def version(self) -> str:
        """Version as shown to users, e.g. ``4.0``."""
        return f"{self.version_major}.{self.version_minor}"

    def as_dict(self) -> dict[str, str | int | None]:
        """Serialisable form stored in the index."""
        return {
            "version": self.version,
            "cipher": self.cipher,
            "kdf": self.kdf,
            "kdf_memory": self.kdf_memory,
            "kdf_iterations": self.kdf_iterations,
            "kdf_parallelism": self.kdf_parallelism,
        }


class _Reader:
    """Bounds-checked little-endian reader."""

    def __init__(self, data: bytes, limit: int) -> None:
        self._data = data
        self._limit = min(len(data), limit)
        self.pos = 0

    def take(self, size: int) -> bytes:
        if size < 0 or self.pos + size > self._limit:
            raise KdbxHeaderError("truncated header")
        chunk = self._data[self.pos : self.pos + size]
        self.pos += size
        return chunk

    def u8(self) -> int:
        return self.take(1)[0]

    def u16(self) -> int:
        return int(struct.unpack("<H", self.take(2))[0])

    def u32(self) -> int:
        return int(struct.unpack("<I", self.take(4))[0])

    def i32(self) -> int:
        return int(struct.unpack("<i", self.take(4))[0])


MIN_FILE_BYTES: Final = 12
UUID_BYTES: Final = 16
UINT64_BYTES: Final = 8
SHA256_BYTES: Final = 32
KDBX4: Final = 4


def parse_kdbx_header(data: bytes) -> KdbxHeaderInfo:
    """Validate the outer header and return its encryption settings.

    Raises ``KdbxHeaderError`` for anything that is not a KDBX 3.x/4.x file.
    """
    if len(data) < MIN_FILE_BYTES:
        raise KdbxHeaderError("too short")
    reader = _Reader(data, MAX_HEADER_BYTES)
    version_major, version_minor = _read_signature_and_version(reader)
    kdbx4 = version_major >= KDBX4
    settings = _read_fields(reader, kdbx4)

    if kdbx4:
        header_end = reader.pos
        expected = reader.take(SHA256_BYTES)
        if hashlib.sha256(data[:header_end]).digest() != expected:
            raise KdbxHeaderError("header checksum mismatch")
        reader.take(SHA256_BYTES)  # HMAC: needs the key, which the server lacks.

    if settings["cipher"] == "unknown":
        raise KdbxHeaderError("missing or unknown cipher")
    return KdbxHeaderInfo(
        version_major=version_major,
        version_minor=version_minor,
        cipher=str(settings["cipher"]),
        kdf=str(settings["kdf"]),
        kdf_memory=_int_or_none(settings.get("kdf_memory")),
        kdf_iterations=_int_or_none(settings.get("kdf_iterations")),
        kdf_parallelism=_int_or_none(settings.get("kdf_parallelism")),
    )


def _read_signature_and_version(reader: _Reader) -> tuple[int, int]:
    signature_1 = reader.u32()
    signature_2 = reader.u32()
    if signature_1 != SIGNATURE_1:
        raise KdbxHeaderError("not a KeePass file")
    if signature_2 == SIGNATURE_2_KDB:
        raise KdbxHeaderError("KeePass 1.x files are not supported")
    if signature_2 != SIGNATURE_2:
        raise KdbxHeaderError("unknown KeePass signature")
    version_minor = reader.u16()
    version_major = reader.u16()
    if version_major not in SUPPORTED_MAJOR_VERSIONS:
        raise KdbxHeaderError(f"unsupported KDBX version {version_major}")
    return version_major, version_minor


def _read_fields(reader: _Reader, kdbx4: bool) -> dict[str, object]:
    """Walk the header fields up to the end marker."""
    settings: dict[str, object] = {"cipher": "unknown", "kdf": "unknown"}
    while True:
        field_id = reader.u8()
        size = reader.u32() if kdbx4 else reader.u16()
        value = reader.take(size)
        if field_id == FIELD_END:
            return settings
        if field_id == FIELD_CIPHER_ID:
            if size != UUID_BYTES:
                raise KdbxHeaderError("bad cipher id")
            settings["cipher"] = CIPHERS.get(value, "unknown")
        elif field_id == FIELD_TRANSFORM_ROUNDS and not kdbx4:
            if size != UINT64_BYTES:
                raise KdbxHeaderError("bad transform rounds")
            settings["kdf"] = "aes-kdf"
            settings["kdf_iterations"] = int(struct.unpack("<Q", value)[0])
        elif field_id == FIELD_KDF_PARAMETERS and kdbx4:
            settings.update(_kdf_settings(_parse_var_dictionary(value)))


def _kdf_settings(params: dict[str, int | bool | str | bytes]) -> dict[str, object]:
    uuid = params.get("$UUID")
    kdf = KDFS.get(uuid, "unknown") if isinstance(uuid, bytes) else "unknown"
    if kdf in ("argon2d", "argon2id"):
        return {
            "kdf": kdf,
            "kdf_memory": params.get("M"),
            "kdf_iterations": params.get("I"),
            "kdf_parallelism": params.get("P"),
        }
    if kdf == "aes-kdf":
        return {"kdf": kdf, "kdf_iterations": params.get("R")}
    return {"kdf": kdf}


def _int_or_none(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _parse_var_dictionary(data: bytes) -> dict[str, int | bool | str | bytes]:
    """Parse a KDBX 4 VarDictionary (KDF parameters)."""
    reader = _Reader(data, len(data))
    version = reader.u16()
    if version >> 8 != 1:
        raise KdbxHeaderError("unsupported VarDictionary version")
    result: dict[str, int | bool | str | bytes] = {}
    while True:
        value_type = reader.u8()
        if value_type == 0:
            return result
        key_length = reader.i32()
        try:
            key = reader.take(key_length).decode("utf-8")
        except UnicodeDecodeError as err:
            raise KdbxHeaderError("bad VarDictionary key") from err
        value_length = reader.i32()
        raw = reader.take(value_length)
        result[key] = _decode_var_value(value_type, raw)


def _decode_var_value(value_type: int, raw: bytes) -> int | bool | str | bytes:
    formats = {VD_UINT32: "<I", VD_UINT64: "<Q", VD_INT32: "<i", VD_INT64: "<q"}
    if value_type in formats:
        fmt = formats[value_type]
        if len(raw) != struct.calcsize(fmt):
            raise KdbxHeaderError("bad VarDictionary number")
        return int(struct.unpack(fmt, raw)[0])
    if value_type == VD_BOOL:
        if len(raw) != 1:
            raise KdbxHeaderError("bad VarDictionary bool")
        return raw != b"\x00"
    if value_type == VD_STRING:
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError as err:
            raise KdbxHeaderError("bad VarDictionary string") from err
    if value_type == VD_BYTES:
        return raw
    raise KdbxHeaderError("unknown VarDictionary type")
