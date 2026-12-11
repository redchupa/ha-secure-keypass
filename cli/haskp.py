#!/usr/bin/env python3
"""haskp: HA Secure KeyPass vaults on the command line (M10, PLAN.md section 6).

User decision 2A: the standard library only, and no cryptography here. The
program talks to the integration's HTTP API and WebSocket. Commands that read
or change entries run KeePassXC's own command line tool (``keepassxc-cli``) on
a private temporary copy of the encrypted vault file; KeePassXC asks for the
master password itself, so this program never sees it, a vault key or any
decrypted value (I1, I7).

- A changed copy is uploaded with ``If-Match``. When the vault changed on Home
  Assistant meanwhile (412), the newest revision is downloaded and
  ``keepassxc-cli merge`` combines both before the upload is tried again. A
  changed copy that cannot be uploaded is kept in the configuration folder,
  never dropped.
- Shared vaults (M9) are left to the panel and the browser extension: their
  key is sealed for each person.
- Sign-in: a Home Assistant long-lived access token from ``HASKP_TOKEN`` or a
  file only its owner can read (``haskp login`` writes it). Plain ``http://``
  is refused except on this computer unless ``--allow-http`` is given: the
  token would travel unencrypted.
- Messages come from ``cli/locales/<language>.json`` (``HASKP_LANG``, then the
  system language).

Run it from the repository: ``python3 cli/haskp.py help``.
"""

from __future__ import annotations

import base64
from collections.abc import Callable, Iterator, Mapping
import contextlib
from dataclasses import dataclass, field
from datetime import datetime
import getpass
import hashlib
from http import HTTPStatus
import http.client
import ipaddress
import json
import locale
import os
from pathlib import Path
import queue
import re
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

VERSION = "1.1.0"
API_BASE = "/api/ha_secure_keypass"
CLIENT_NAME = "cli"
LOCALES = Path(__file__).resolve().parent / "locales"
LANGUAGES = ("de", "en", "es", "fr", "it", "ja", "ko", "nl", "pt", "zh-Hans")

# Every KDBX file starts with two signatures (0x9AA2D903, 0xB54BFB67, little endian).
KDBX_SIGNATURE = bytes.fromhex("03d9a29a67fb4bb5")
VAULT_ID_PREFIX = re.compile(r"[0-9a-f]{4,32}")
MAX_UPLOAD_ATTEMPTS = 3
HTTP_TIMEOUT_SECONDS = 60
# RFC 8305 "Connection Attempt Delay": the next address of the server gets its
# turn after this long (see connect_tcp).
CONNECT_ATTEMPT_DELAY_SECONDS = 0.25

# keepassxc-cli commands that open one database: haskp COMMAND VAULT [arguments].
DATABASE_COMMANDS = frozenset(
    {
        "add",
        "analyze",
        "attachment-export",
        "attachment-import",
        "attachment-rm",
        "clip",
        "db-edit",
        "db-info",
        "edit",
        "export",
        "ls",
        "merge",
        "mkdir",
        "mv",
        "rm",
        "rmdir",
        "search",
        "show",
    }
)
# keepassxc-cli commands without a database, passed on as they are.
PLAIN_COMMANDS = frozenset({"diceware", "estimate", "generate"})
# keepassxc-cli commands that exist only inside ``haskp open``.
SESSION_COMMANDS = frozenset({"close", "exit", "quit"})
# db-edit options that give the database a new master key.
KEY_CHANGE_OPTIONS = frozenset(
    {"--set-password", "--set-key-file", "--unset-password", "--unset-key-file"}
)
# Options that unlock a database: key file and YubiKey slot take a value.
UNLOCK_VALUE_OPTIONS = frozenset({"--key-file", "--yubikey"})
UNLOCK_SHORT_VALUE_OPTIONS = "ky"


class CliError(Exception):
    """An error shown to the user as one translated message."""

    def __init__(self, key: str, **params: object) -> None:
        super().__init__(key)
        self.key = key
        self.params = params


class ApiError(CliError):
    """Home Assistant answered an HTTP request with an error status."""

    def __init__(self, status: int, code: str) -> None:
        key = {
            HTTPStatus.UNAUTHORIZED: "errors.token_refused",
            HTTPStatus.NOT_FOUND: "errors.not_found",
            HTTPStatus.REQUEST_ENTITY_TOO_LARGE: "errors.too_large",
            HTTPStatus.TOO_MANY_REQUESTS: "errors.rate_limited",
            HTTPStatus.SERVICE_UNAVAILABLE: "errors.not_loaded",
        }.get(status, "errors.http")
        if code == "quota_exceeded":
            key = "errors.quota"
        elif code == "forbidden":
            key = "errors.forbidden"
        super().__init__(key, status=status, code=code or "-")
        self.status = status
        self.code = code

    @classmethod
    def from_body(cls, status: int, body: bytes) -> ApiError:
        """Reads ``{"code": ...}`` from an error body (Home Assistant's are text)."""
        code = ""
        with contextlib.suppress(ValueError, AttributeError):
            code = str(json.loads(body.decode("utf-8")).get("code") or "")
        return cls(status, code)


class ChangesKeptError(CliError):
    """The vault changed locally but was not uploaded; the copy is on disk."""

    def __init__(self, cause: BaseException, path: Path, vault: str) -> None:
        super().__init__("errors.kept_copy", path=str(path), vault=vault)
        self.cause = cause


# --- Messages ---------------------------------------------------------------


def match_language(tag: str) -> str | None:
    """``ko_KR.UTF-8`` -> ``ko``; Chinese only as Simplified (as the panel)."""
    tag = tag.partition(".")[0].partition("@")[0].replace("_", "-").strip().lower()
    if tag in {"", "c", "posix"}:
        return None
    if tag.startswith("zh"):
        simplified = tag in {"zh", "zh-cn", "zh-sg"} or tag.startswith("zh-hans")
        return "zh-Hans" if simplified else None
    base = tag.split("-")[0]
    return base if base in LANGUAGES else None


def system_language() -> str | None:
    """The user's language on Windows, where no LANG variable is set."""
    if os.name != "nt":
        return None
    with contextlib.suppress(AttributeError, OSError):
        import ctypes  # noqa: PLC0415 - Windows only

        lcid = ctypes.windll.kernel32.GetUserDefaultUILanguage()
        return locale.windows_locale.get(lcid)
    return None


def pick_language(environ: Mapping[str, str]) -> str:
    """HASKP_LANG, then the usual locale variables, then English."""
    for name in ("HASKP_LANG", "LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"):
        for value in environ.get(name, "").split(":"):
            if language := match_language(value):
                return language
    return match_language(system_language() or "") or "en"


def flatten(catalog: Mapping[str, Any], prefix: str = "") -> dict[str, str]:
    """``{"a": {"b": "x"}}`` -> ``{"a.b": "x"}``."""
    flat: dict[str, str] = {}
    for key, value in catalog.items():
        if isinstance(value, Mapping):
            flat.update(flatten(value, f"{prefix}{key}."))
        else:
            flat[f"{prefix}{key}"] = str(value)
    return flat


class Messages:
    """Translated messages: the language's catalog over the English one."""

    def __init__(self, language: str) -> None:
        self.language = language
        self.catalog = flatten(load_catalog("en"))
        if language != "en":
            self.catalog.update(flatten(load_catalog(language)))

    def __call__(self, key: str, **params: object) -> str:
        text = self.catalog.get(key, key)
        return re.sub(
            r"\{(\w+)\}",
            lambda match: str(params.get(match.group(1), match.group(0))),
            text,
        )


def load_catalog(language: str) -> dict[str, Any]:
    """``cli/locales/<language>.json``."""
    path = LOCALES / f"{language}.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        sys.exit(f"haskp: {path} is missing; run haskp from the repository.")


# --- Settings ---------------------------------------------------------------


@dataclass
class Flags:
    """Options given before the command."""

    server: str | None = None
    cafile: str | None = None
    allow_http: bool = False
    keepassxc: str | None = None


@dataclass
class Settings:
    """Flags, then environment variables, then the saved configuration."""

    folder: Path
    server: str | None
    cafile: str | None
    allow_http: bool
    keepassxc: str | None
    env_token: str | None
    token_path: Path

    @classmethod
    def load(cls, flags: Flags, environ: Mapping[str, str]) -> Settings:
        folder = Path(environ.get("HASKP_CONFIG_DIR") or default_folder(environ))
        saved = read_json(folder / "config.json")
        return cls(
            folder=folder,
            server=flags.server or environ.get("HASKP_SERVER") or saved.get("server"),
            cafile=flags.cafile or environ.get("HASKP_CAFILE") or saved.get("cafile"),
            allow_http=flags.allow_http
            or environ.get("HASKP_ALLOW_HTTP") == "1"
            or saved.get("allow_http") is True,
            keepassxc=flags.keepassxc
            or environ.get("HASKP_KEEPASSXC_CLI")
            or saved.get("keepassxc_cli"),
            env_token=(environ.get("HASKP_TOKEN") or "").strip() or None,
            token_path=Path(environ.get("HASKP_TOKEN_FILE") or folder / "token"),
        )


def default_folder(environ: Mapping[str, str]) -> Path:
    """``%APPDATA%\\haskp`` on Windows, ``~/.config/haskp`` elsewhere."""
    if os.name == "nt":
        base = environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    else:
        base = environ.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "haskp"


def read_json(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def write_private(path: Path, data: bytes, *, replace: bool = False) -> None:
    """Writes a file only its owner can read (0600)."""
    flags = os.O_WRONLY | os.O_CREAT | getattr(os, "O_BINARY", 0)
    flags |= os.O_TRUNC if replace else os.O_EXCL
    descriptor = os.open(path, flags, 0o600)
    with os.fdopen(descriptor, "wb") as file:
        file.write(data)
    if os.name == "posix":
        # O_TRUNC keeps the mode an existing file had.
        path.chmod(0o600)


def private_folder(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        path.chmod(0o700)
    return path


def read_token(settings: Settings) -> str:
    """HASKP_TOKEN, or the token file, which nobody else may read."""
    if settings.env_token:
        return settings.env_token
    path = settings.token_path
    try:
        mode = path.stat().st_mode
    except FileNotFoundError:
        raise CliError("errors.no_token") from None
    if os.name == "posix" and mode & 0o077:
        raise CliError("errors.token_file_open", path=str(path))
    token = path.read_text(encoding="utf-8").strip()
    if not token:
        raise CliError("errors.no_token")
    return token


def is_loopback(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def normalise_server(value: str, *, allow_http: bool) -> str:
    """The origin of a Home Assistant address; https unless on this computer."""
    try:
        url = urllib.parse.urlsplit(value.strip())
        host = url.hostname
        _port = url.port  # raises on a malformed port
    except ValueError:
        raise CliError("errors.bad_server", server=value) from None
    if (
        url.scheme not in {"http", "https"}
        or not host
        or url.username is not None
        or url.query
        or url.fragment
        or url.path not in {"", "/"}
    ):
        raise CliError("errors.bad_server", server=value)
    origin = f"{url.scheme}://{url.netloc}"
    if url.scheme == "http" and not allow_http and not is_loopback(host):
        raise CliError("errors.plain_http", server=origin)
    return origin


def tls_context(cafile: str | None) -> ssl.SSLContext:
    """Certificate checks always on; ``--cafile`` trusts a private CA instead."""
    try:
        return ssl.create_default_context(cafile=cafile)
    except (OSError, ssl.SSLError) as error:
        raise CliError("errors.cafile", path=str(cafile), reason=str(error)) from None


# --- Home Assistant: connecting ---------------------------------------------


def interleave_families(infos: list[Any]) -> list[Any]:
    """Alternates the address families of ``getaddrinfo`` results.

    Each family keeps its order and the first family stays first (RFC 8305
    section 4): IPv6, IPv4, IPv6, ... when IPv6 came first.
    """
    groups: dict[int, list[Any]] = {}
    for info in infos:
        groups.setdefault(info[0], []).append(info)
    ordered: list[Any] = []
    while any(groups.values()):
        ordered.extend(group.pop(0) for group in groups.values() if group)
    return ordered


def _connect_one(
    info: Any, timeout: float | None, source_address: Any
) -> socket.socket:
    """One blocking connection attempt to one ``getaddrinfo`` result."""
    family, kind, proto, _name, target = info
    sock = socket.socket(family, kind, proto)
    try:
        if timeout is not None:
            sock.settimeout(timeout)
        if source_address:
            sock.bind(source_address)
        sock.connect(target)
    except BaseException:
        sock.close()
        raise
    return sock


def connect_tcp(
    address: tuple[str, int], timeout: object = None, source_address: Any = None
) -> socket.socket:
    """``socket.create_connection`` that tries the addresses as browsers do.

    Python waits out one address after another. When a name has an IPv6 and
    an IPv4 address and IPv6 goes nowhere (``localhost`` on Windows next to
    WSL, ``homeassistant.local`` with a link-local address), every request then
    waits for the operating system's whole connect timeout, 21 seconds on
    Windows. Browsers and Node start the next address when the previous one
    has failed or not connected within 250 ms and take the first connection
    (Happy Eyeballs, RFC 8305). So does this; the losing attempts are closed.
    """
    host, port = address
    limit = float(timeout) if isinstance(timeout, (int, float)) else None
    candidates = interleave_families(
        socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    )
    if not candidates:
        raise OSError(f"no address for {host}")
    outcomes: queue.SimpleQueue[socket.socket | Exception] = queue.SimpleQueue()
    lock = threading.Lock()
    settled = threading.Event()

    def attempt(info: Any) -> None:
        try:
            sock = _connect_one(info, limit, source_address)
        except Exception as error:  # noqa: BLE001 - every attempt must report back
            outcomes.put(error)
            return
        with lock:
            if settled.is_set():
                sock.close()  # another address won meanwhile
            else:
                outcomes.put(sock)

    def settle() -> None:
        with lock:
            settled.set()
            while not outcomes.empty():
                late = outcomes.get_nowait()
                if isinstance(late, socket.socket):
                    late.close()

    deadline = None if limit is None else time.monotonic() + limit
    started = finished = 0
    error: Exception = TimeoutError(f"timed out connecting to {host}")
    while finished < len(candidates):
        if started < len(candidates):
            threading.Thread(
                target=attempt, args=(candidates[started],), daemon=True
            ).start()
            started += 1
        wait = CONNECT_ATTEMPT_DELAY_SECONDS if started < len(candidates) else None
        if deadline is not None:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            wait = remaining if wait is None else min(wait, remaining)
        try:
            outcome = outcomes.get(timeout=wait)
        except queue.Empty:
            continue  # the next address, or the deadline
        finished += 1
        if isinstance(outcome, socket.socket):
            settle()
            return outcome
        error = outcome  # and the next address starts now
    settle()
    raise error


class _HTTPConnection(http.client.HTTPConnection):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        # http.client keeps the connect function on the instance to be replaced.
        self._create_connection = connect_tcp


class _HTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = connect_tcp


class _HTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        return self.do_open(_HTTPConnection, req)


class _HTTPSHandler(urllib.request.HTTPSHandler):
    def __init__(self, context: ssl.SSLContext) -> None:
        super().__init__(context=context)
        self._tls = context

    def https_open(self, req: urllib.request.Request) -> http.client.HTTPResponse:
        return self.do_open(_HTTPSConnection, req, context=self._tls)


# --- Home Assistant: HTTP ---------------------------------------------------


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: requests carry the access token."""

    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class Api:
    """The integration's HTTP API (docs/PROTOCOL.md section 1)."""

    def __init__(self, server: str, token: str, context: ssl.SSLContext) -> None:
        self.server = server
        self._token = token
        self._opener = urllib.request.build_opener(
            _NoRedirect(), _HTTPHandler(), _HTTPSHandler(context)
        )

    def send(
        self,
        method: str,
        path: str,
        body: bytes | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> tuple[Mapping[str, str], bytes]:
        # The scheme is http or https: normalise_server checked the address.
        request = urllib.request.Request(  # noqa: S310
            f"{self.server}{API_BASE}{path}", data=body, method=method
        )
        request.add_header("Authorization", f"Bearer {self._token}")
        for name, value in (headers or {}).items():
            request.add_header(name, value)
        try:
            with self._opener.open(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
                return response.headers, response.read()
        except urllib.error.HTTPError as error:
            try:
                body = error.read()
            finally:
                error.close()
            raise ApiError.from_body(error.code, body) from None
        except urllib.error.URLError as error:
            raise unreachable(self.server, error.reason) from None
        except OSError as error:
            raise unreachable(self.server, error) from None

    def json(self, method: str, path: str, **kwargs: Any) -> Any:
        _headers, body = self.send(method, path, **kwargs)
        return json.loads(body.decode("utf-8"))

    def info(self) -> dict[str, Any]:
        return self.json("GET", "/info")

    def vaults(self) -> list[dict[str, Any]]:
        return self.json("GET", "/vaults")["vaults"]

    def download(self, vault_id: str) -> tuple[bytes, int]:
        """The current ciphertext and its revision, checked against its SHA-256."""
        headers, body = self.send("GET", f"/vaults/{vault_id}/blob")
        expected = (headers.get("X-HASKP-SHA256") or "").lower()
        if expected and hashlib.sha256(body).hexdigest() != expected:
            raise CliError("errors.checksum")
        return body, int(headers.get("X-HASKP-Revision") or 0)

    def backup(self, vault_id: str, revision: int) -> bytes:
        _headers, body = self.send("GET", f"/vaults/{vault_id}/backups/{revision}/blob")
        return body

    def upload(
        self, vault_id: str, data: bytes, base: int, *, credentials_changed: bool
    ) -> dict[str, Any]:
        headers = {
            "If-Match": f'"{base}"',
            "X-HASKP-SHA256": hashlib.sha256(data).hexdigest(),
            "X-HASKP-Client": CLIENT_NAME,
            "Content-Type": "application/octet-stream",
        }
        if credentials_changed:
            headers["X-HASKP-Credentials-Changed"] = "1"
        return self.json("PUT", f"/vaults/{vault_id}/blob", body=data, headers=headers)

    def create(self, label: str, data: bytes) -> dict[str, Any]:
        headers = {
            "X-HASKP-Label": urllib.parse.quote(label, safe=""),
            "X-HASKP-SHA256": hashlib.sha256(data).hexdigest(),
            "X-HASKP-Client": CLIENT_NAME,
            "Content-Type": "application/octet-stream",
        }
        return self.json("POST", "/vaults", body=data, headers=headers)


def unreachable(server: str, reason: object) -> CliError:
    if isinstance(reason, ssl.SSLCertVerificationError):
        return CliError("errors.certificate", server=server, reason=str(reason))
    return CliError("errors.unreachable", server=server, reason=str(reason))


# --- Home Assistant: WebSocket ----------------------------------------------


class WebSocket:
    """A minimal RFC 6455 client for Home Assistant's ``/api/websocket``.

    Text frames only, no extensions; enough for request and answer.
    """

    GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    OP_CONTINUATION, OP_TEXT, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x8, 0x9, 0xA
    MAX_MESSAGE_BYTES = 16 * 1024 * 1024
    SHORT_LENGTH, LONG_LENGTH = 126, 127

    def __init__(self, server: str, token: str, context: ssl.SSLContext) -> None:
        url = urllib.parse.urlsplit(server)
        secure = url.scheme == "https"
        host = url.hostname or ""
        port = url.port or (443 if secure else 80)
        self._next_id = 1
        self._buffer = b""
        try:
            self._sock = connect_tcp((host, port), HTTP_TIMEOUT_SECONDS)
        except OSError as error:
            raise unreachable(server, error) from None
        try:
            if secure:
                self._sock = context.wrap_socket(self._sock, server_hostname=host)
            self._handshake(url.netloc, host)
            self._authenticate(token)
        except OSError as error:
            self._sock.close()
            raise unreachable(server, error) from None
        except BaseException:
            self._sock.close()
            raise

    def _authenticate(self, token: str) -> None:
        if self.receive().get("type") != "auth_required":
            raise CliError("errors.protocol", detail="auth_required")
        self.send({"type": "auth", "access_token": token})
        if self.receive().get("type") != "auth_ok":
            raise CliError("errors.token_refused")

    def _handshake(self, netloc: str, host: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        authority = netloc.rsplit("@", 1)[-1] or host
        request = (
            "GET /api/websocket HTTP/1.1\r\n"
            f"Host: {authority}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        )
        self._sock.sendall(request.encode("ascii"))
        head = self._read_until(b"\r\n\r\n")
        status, *lines = head.decode("iso-8859-1").split("\r\n")
        headers = {
            name.strip().lower(): value.strip()
            for name, _, value in (line.partition(":") for line in lines)
        }
        accept = base64.b64encode(
            hashlib.sha1(  # the handshake's own check, not for security
                (key + self.GUID).encode("ascii"), usedforsecurity=False
            ).digest()
        ).decode("ascii")
        if " 101 " not in f"{status} " or headers.get("sec-websocket-accept") != accept:
            raise CliError("errors.protocol", detail=status)

    def _read_until(self, marker: bytes, limit: int = 65536) -> bytes:
        while marker not in self._buffer:
            if len(self._buffer) > limit:
                raise CliError("errors.protocol", detail="headers")
            self._fill()
        head, _, self._buffer = self._buffer.partition(marker)
        return head

    def _fill(self) -> None:
        chunk = self._sock.recv(65536)
        if not chunk:
            raise CliError("errors.protocol", detail="closed")
        self._buffer += chunk

    def _read(self, count: int) -> bytes:
        while len(self._buffer) < count:
            self._fill()
        data, self._buffer = self._buffer[:count], self._buffer[count:]
        return data

    def _frame(self) -> tuple[bool, int, bytes]:
        first, second = self._read(2)
        length = second & 0x7F
        if length == self.SHORT_LENGTH:
            (length,) = struct.unpack("!H", self._read(2))
        elif length == self.LONG_LENGTH:
            (length,) = struct.unpack("!Q", self._read(8))
        if length > self.MAX_MESSAGE_BYTES:
            raise CliError("errors.protocol", detail="size")
        mask = self._read(4) if second & 0x80 else b""
        payload = self._read(length)
        if mask:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        return bool(first & 0x80), first & 0x0F, payload

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        header = bytearray([0x80 | opcode])
        if len(payload) < self.SHORT_LENGTH:
            header.append(0x80 | len(payload))
        elif len(payload) < 1 << 16:
            header.append(0x80 | self.SHORT_LENGTH)
            header += struct.pack("!H", len(payload))
        else:
            header.append(0x80 | self.LONG_LENGTH)
            header += struct.pack("!Q", len(payload))
        mask = os.urandom(4)
        header += mask
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self._sock.sendall(bytes(header) + masked)

    def send(self, message: Mapping[str, Any]) -> None:
        self._send_frame(self.OP_TEXT, json.dumps(message).encode("utf-8"))

    def receive(self) -> dict[str, Any]:
        parts: list[bytes] = []
        while True:
            final, opcode, payload = self._frame()
            if opcode == self.OP_PING:
                self._send_frame(self.OP_PONG, payload)
            elif opcode == self.OP_CLOSE:
                raise CliError("errors.protocol", detail="closed")
            elif opcode in {self.OP_TEXT, self.OP_CONTINUATION}:
                parts.append(payload)
                if final:
                    return json.loads(b"".join(parts).decode("utf-8"))
            elif opcode != self.OP_PONG:
                raise CliError("errors.protocol", detail=f"opcode {opcode}")

    def command(self, kind: str, **fields: Any) -> Any:
        """Sends ``ha_secure_keypass/<kind>`` and returns its result."""
        message_id = self._next_id
        self._next_id += 1
        self.send({"id": message_id, "type": f"ha_secure_keypass/{kind}", **fields})
        while True:
            reply = self.receive()
            if reply.get("id") != message_id or reply.get("type") != "result":
                continue
            if reply.get("success"):
                return reply.get("result")
            error = reply.get("error") or {}
            raise CliError(
                "errors.ws",
                code=error.get("code", "-"),
                message=error.get("message", ""),
            )

    def close(self) -> None:
        with contextlib.suppress(OSError):
            self._send_frame(self.OP_CLOSE, struct.pack("!H", 1000))
        self._sock.close()


# --- keepassxc-cli ----------------------------------------------------------


def find_keepassxc(configured: str | None) -> str:
    """The keepassxc-cli program: the configured one, the PATH, the usual places."""
    if configured:
        if Path(configured).is_file():
            return configured
        raise CliError("errors.keepassxc_missing")
    if found := shutil.which("keepassxc-cli"):
        return found
    usual = [
        Path(os.environ.get("PROGRAMFILES", r"C:\Program Files"))
        / "KeePassXC"
        / "keepassxc-cli.exe",
        Path("/Applications/KeePassXC.app/Contents/MacOS/keepassxc-cli"),
    ]
    for path in usual:
        if path.is_file():
            return str(path)
    raise CliError("errors.keepassxc_missing")


def run_keepassxc(program: str, args: list[str]) -> int:
    """Runs keepassxc-cli in this terminal; it reads the master password itself.

    Ctrl+C goes to keepassxc-cli alone, so what it saved before is still
    uploaded afterwards.
    """
    main_thread = threading.current_thread() is threading.main_thread()
    previous = signal.signal(signal.SIGINT, lambda *_: None) if main_thread else None
    try:
        # Our own argument list, no shell.
        return subprocess.run([program, *args], check=False).returncode  # noqa: S603
    finally:
        if previous is not None:
            signal.signal(signal.SIGINT, previous)


def changes_master_key(command: str, args: list[str]) -> bool:
    """True when ``db-edit`` sets or removes the password or the key file."""
    if command != "db-edit":
        return False
    for arg in args:
        if arg == "--":
            break
        if arg.startswith("--"):
            if arg.split("=", 1)[0] in KEY_CHANGE_OPTIONS:
                return True
            continue
        if arg.startswith("-"):
            for letter in arg[1:]:
                if letter == "p":
                    return True
                if letter in UNLOCK_SHORT_VALUE_OPTIONS:
                    break  # the rest is that option's value
    return False


def unlock_options(args: list[str]) -> list[str]:
    """The options of a command line that unlock its database.

    ``-k/--key-file``, ``--no-password`` and ``-y/--yubikey``: a merge after a
    conflict opens the newer revision with the same ones.
    """
    found: list[str] = []
    index = 0
    while index < len(args):
        arg = args[index]
        if arg == "--":
            break
        if arg.startswith("--"):
            name, equals, value = arg.partition("=")
            if name in UNLOCK_VALUE_OPTIONS:
                if not equals:
                    index += 1
                    value = args[index] if index < len(args) else ""
                found += [name, value]
            elif name == "--no-password":
                found.append(name)
        elif arg.startswith("-") and len(arg) > 1:
            for position, letter in enumerate(arg[1:], start=1):
                if letter in UNLOCK_SHORT_VALUE_OPTIONS:
                    value = arg[position + 1 :]
                    if not value:
                        index += 1
                        value = args[index] if index < len(args) else ""
                    found += [f"-{letter}", value]
                    break
        index += 1
    return found


def sets_credentials(args: list[str]) -> bool:
    """True when db-create or import options already choose a password or key file."""
    for arg in args:
        if arg == "--":
            break
        name = arg.split("=", 1)[0]
        if name in {"--set-password", "--set-key-file"}:
            return True
        if arg.startswith("-") and not arg.startswith("--"):
            letters = arg[1:]
            for letter in letters:
                if letter in "pk":
                    return True
                if letter == "t":
                    break  # --decryption-time takes a value
    return False


def file_name(label: str, suffix: str = "") -> str:
    """A file name keepassxc-cli shows in its password prompt."""
    stem = re.sub(r"[^\w .-]+", "_", label).strip(" .")[:60] or "vault"
    if stem.split(".")[0].upper() in {"CON", "PRN", "AUX", "NUL", "COM1", "LPT1"}:
        stem = f"_{stem}"
    return f"{stem}.{suffix}.kdbx" if suffix else f"{stem}.kdbx"


@contextlib.contextmanager
def private_directory() -> Iterator[Path]:
    """A temporary folder only this user can open (mkdtemp makes it 0700)."""
    path = Path(tempfile.mkdtemp(prefix="haskp-"))
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


# --- The program ------------------------------------------------------------


@dataclass
class Context:
    """What every command needs; the connection is opened on first use."""

    settings: Settings
    t: Messages
    out: Callable[[str], None] = field(default=print)
    _api: Api | None = None

    def say(self, key: str, **params: object) -> None:
        self.out(self.t(key, **params))

    def note(self, key: str, **params: object) -> None:
        print(self.t(key, **params), file=sys.stderr)

    def server(self) -> str:
        if not self.settings.server:
            raise CliError("errors.no_server")
        return normalise_server(
            self.settings.server, allow_http=self.settings.allow_http
        )

    def api(self) -> Api:
        if self._api is None:
            self._api = Api(
                self.server(),
                read_token(self.settings),
                tls_context(self.settings.cafile),
            )
        return self._api

    @contextlib.contextmanager
    def websocket(self) -> Iterator[WebSocket]:
        connection = WebSocket(
            self.server(), read_token(self.settings), tls_context(self.settings.cafile)
        )
        try:
            yield connection
        finally:
            connection.close()

    def keepassxc(self) -> str:
        return find_keepassxc(self.settings.keepassxc)

    def confirm(self, key: str, yes: bool, **params: object) -> bool:
        """``--yes``, or a y/N answer typed here."""
        if yes:
            return True
        try:
            answer = input(self.t(key, **params))
        except EOFError:
            answer = ""
        return answer.strip().lower() in {"y", "yes"}


def find_vault(vaults: list[dict[str, Any]], ref: str) -> dict[str, Any]:
    """A vault by id, by name (any case) or by a unique start of its id."""
    wanted = ref.strip()
    for vault in vaults:
        if vault["vault_id"] == wanted.lower():
            return vault
    named = [
        v for v in vaults if str(v.get("label", "")).casefold() == wanted.casefold()
    ]
    if len(named) == 1:
        return named[0]
    if named:
        ids = ", ".join(vault["vault_id"] for vault in named)
        raise CliError("errors.ambiguous_vault", name=wanted, ids=ids)
    if VAULT_ID_PREFIX.fullmatch(wanted.lower()):
        prefixed = [v for v in vaults if v["vault_id"].startswith(wanted.lower())]
        if len(prefixed) == 1:
            return prefixed[0]
    raise CliError("errors.no_vault", name=wanted)


def own_vault(context: Context, ref: str) -> dict[str, Any]:
    """A vault keepassxc-cli can open: not a shared one (M9)."""
    vault = find_vault(context.api().vaults(), ref)
    if vault.get("share"):
        raise CliError("errors.shared_vault", name=vault["label"])
    return vault


def keep_copy(context: Context, vault: Mapping[str, Any], data: bytes) -> Path:
    """Keeps a changed vault file that could not be uploaded (encrypted)."""
    folder = private_folder(context.settings.folder / "kept")
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    for attempt in range(100):
        suffix = f"-{attempt}" if attempt else ""
        path = folder / f"{file_name(vault['label'])[:-5]}-{stamp}{suffix}.kdbx"
        with contextlib.suppress(FileExistsError):
            write_private(path, data)
            return path
    raise CliError("errors.os", reason=str(folder))


def edit_vault(
    context: Context, ref: str, command: str, args: list[str], *, session: bool = False
) -> int:
    """Runs a keepassxc-cli command on a copy of the vault; uploads what changed."""
    api = context.api()
    vault = own_vault(context, ref)
    program = context.keepassxc()
    original, base = api.download(vault["vault_id"])
    with private_directory() as work:
        local = work / file_name(vault["label"])
        write_private(local, original)
        code = run_keepassxc(program, [command, str(local), *args])
        changed = local.read_bytes()
        if changed == original:
            return code
        key_change = changes_master_key(command, args) or (
            session and context.confirm("sync.key_question", yes=False)
        )
        try:
            save_changes(
                context,
                Upload(vault, work, local, base, key_change, command, args, program),
            )
        except BaseException as error:
            # Whatever stopped the upload, the change is kept, never dropped.
            kept = keep_copy(context, vault, changed)
            raise ChangesKeptError(error, kept, vault["label"]) from error
    return code


@dataclass
class Upload:
    """A changed copy on its way to Home Assistant."""

    vault: dict[str, Any]
    work: Path
    ours: Path
    base: int
    key_change: bool
    command: str
    args: list[str]
    program: str


def save_changes(context: Context, upload: Upload) -> None:
    """Uploads with If-Match; on 412 merges into the newest revision and retries."""
    api = context.api()
    name = upload.vault["label"]
    data = upload.ours.read_bytes()
    for _attempt in range(MAX_UPLOAD_ATTEMPTS):
        if not data.startswith(KDBX_SIGNATURE):
            raise CliError("errors.not_kdbx")
        try:
            record = api.upload(
                upload.vault["vault_id"],
                data,
                upload.base,
                credentials_changed=upload.key_change,
            )
        except ApiError as error:
            if error.status != HTTPStatus.PRECONDITION_FAILED:
                raise
        else:
            context.say("sync.uploaded", name=name, revision=record["revision"])
            return
        latest, upload.base = api.download(upload.vault["vault_id"])
        context.note("sync.conflict", name=name, revision=upload.base)
        newest = upload.work / file_name(name, f"r{upload.base}")
        write_private(newest, latest, replace=True)
        code = merge_into_newest(context, upload, newest)
        if code != 0:
            raise CliError("errors.merge_failed")
        merged = newest.read_bytes()
        if merged == latest:
            context.say("sync.already", name=name)
            return
        upload.ours, data = newest, merged
    raise CliError("errors.too_many_conflicts")


def merge_into_newest(context: Context, upload: Upload, newest: Path) -> int:
    """Brings the local change onto the newest revision with keepassxc-cli."""
    if upload.key_change and upload.command == "db-edit":
        # The change was the master key alone: make it again on the newest one.
        context.note("sync.key_again", name=upload.vault["label"])
        return run_keepassxc(upload.program, ["db-edit", str(newest), *upload.args])
    if upload.key_change:
        # Changed in a session along with entries: the entries are merged into
        # the newest revision, whose key stays. Both keys are asked for.
        upload.key_change = False
        code = run_keepassxc(
            upload.program,
            ["merge", str(newest), str(upload.ours), *unlock_options(upload.args)],
        )
        if code == 0:
            context.note("sync.key_not_kept", vault=upload.vault["label"])
        return code
    return run_keepassxc(
        upload.program,
        ["merge", "-s", str(newest), str(upload.ours), *unlock_options(upload.args)],
    )


def create_vault(context: Context, label: str, kp_args: list[str], new: Path) -> int:
    """Runs db-create or import into ``new`` and adds the result to Home Assistant."""
    api = context.api()
    code = run_keepassxc(context.keepassxc(), kp_args)
    if code != 0 or not new.is_file():
        return code or 1
    data = new.read_bytes()
    if not data.startswith(KDBX_SIGNATURE):
        raise CliError("errors.not_kdbx")
    record = api.create(label, data)
    context.say("create.done", name=record["label"], id=record["vault_id"])
    return 0


# --- Output -----------------------------------------------------------------


def human_size(size: float) -> str:
    for unit in ("B", "KiB", "MiB"):
        if size < 1024:  # noqa: PLR2004 - bytes per kibibyte
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} GiB"


def local_time(value: object) -> str:
    """An ISO time from the server in this computer's time zone."""
    try:
        moment = datetime.fromisoformat(str(value))
    except ValueError:
        return str(value or "")
    if moment.tzinfo is None:
        return moment.strftime("%Y-%m-%d %H:%M")
    return moment.astimezone().strftime("%Y-%m-%d %H:%M")


def table(context: Context, headers: list[str], rows: list[list[str]]) -> None:
    titles = [context.t(f"columns.{name}") for name in headers]
    widths = [
        max(len(cell) for cell in column) for column in zip(titles, *rows, strict=False)
    ]
    for row in [titles, *rows]:
        context.out(
            "  ".join(
                cell.ljust(width) for cell, width in zip(row, widths, strict=True)
            ).rstrip()
        )


def print_json(context: Context, value: object) -> None:
    context.out(json.dumps(value, ensure_ascii=False, indent=2))


# --- Commands ---------------------------------------------------------------


@dataclass
class Args:
    """A command's own arguments: positionals and the few flags it takes."""

    positional: list[str]
    output: str | None = None
    json: bool = False
    yes: bool = False
    force: bool = False


def parse_args(args: list[str], count: int) -> Args:
    """``count`` positionals and the flags -o FILE, --json, --yes, --force."""
    parsed = Args(positional=[])
    index = 0
    while index < len(args):
        arg = args[index]
        if arg in {"-o", "--output"} and index + 1 < len(args):
            parsed.output = args[index + 1]
            index += 1
        elif arg == "--json":
            parsed.json = True
        elif arg in {"-y", "--yes"}:
            parsed.yes = True
        elif arg in {"-f", "--force"}:
            parsed.force = True
        elif arg.startswith("-") and arg != "-":
            raise CliError("errors.usage")
        else:
            parsed.positional.append(arg)
        index += 1
    if len(parsed.positional) != count:
        raise CliError("errors.usage")
    return parsed


def save_file(context: Context, parsed: Args, default: str, data: bytes) -> None:
    path = Path(parsed.output or default)
    try:
        write_private(path, data, replace=parsed.force)
    except FileExistsError:
        raise CliError("errors.file_exists", path=str(path)) from None
    context.say("saved_file", path=str(path))


def cmd_login(context: Context, args: list[str]) -> int:
    parse_args(args, 0)
    settings = context.settings
    raw = settings.server or input(context.t("login.server_prompt"))
    server = normalise_server(raw, allow_http=settings.allow_http)
    context.note("login.token_hint")
    token = getpass.getpass(context.t("login.token_prompt")).strip()
    if not token:
        raise CliError("errors.no_token")
    info = Api(server, token, tls_context(settings.cafile)).info()
    folder = private_folder(settings.folder)
    saved = read_json(folder / "config.json")
    saved.update({"server": server, "allow_http": settings.allow_http})
    if settings.cafile:
        saved["cafile"] = str(Path(settings.cafile).resolve())
    write_private(
        folder / "config.json", json.dumps(saved, indent=2).encode(), replace=True
    )
    private_folder(settings.token_path.parent)
    write_private(settings.token_path, f"{token}\n".encode(), replace=True)
    context.say("login.saved", version=info.get("version", "?"), server=server)
    return 0


def cmd_logout(context: Context, args: list[str]) -> int:
    parse_args(args, 0)
    try:
        context.settings.token_path.unlink()
    except FileNotFoundError:
        context.say("logout.nothing")
        return 0
    context.say("logout.done")
    return 0


def cmd_info(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 0)
    info = context.api().info()
    if parsed.json:
        print_json(context, info)
        return 0
    limits = info.get("limits", {})
    context.say(
        "info.line",
        version=info.get("version", "?"),
        api=info.get("api_version", "?"),
        vaults=limits.get("max_vaults_per_user", "?"),
        size=human_size(limits.get("max_vault_bytes", 0)),
    )
    return 0


def cmd_vaults(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 0)
    vaults = context.api().vaults()
    if parsed.json:
        print_json(context, vaults)
        return 0
    if not vaults:
        context.say("vaults.none")
        return 0
    rows = [
        [
            vault["vault_id"],
            str(vault.get("revision", "")),
            human_size(vault.get("size", 0)),
            local_time(vault.get("updated_at")),
            vault.get("label", "")
            + (f" ({context.t('vaults.shared')})" if vault.get("share") else ""),
        ]
        for vault in vaults
    ]
    table(context, ["id", "revision", "size", "updated", "name"], rows)
    return 0


def cmd_pull(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 1)
    vault = find_vault(context.api().vaults(), parsed.positional[0])
    data, _revision = context.api().download(vault["vault_id"])
    save_file(context, parsed, file_name(vault["label"]), data)
    return 0


def cmd_backups(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 1)
    vault = find_vault(context.api().vaults(), parsed.positional[0])
    with context.websocket() as ws:
        backups = ws.command("vaults/backups", vault_id=vault["vault_id"])["backups"]
    if parsed.json:
        print_json(context, backups)
        return 0
    if not backups:
        context.say("backups.none")
        return 0
    rows = [
        [
            str(b["revision"]),
            human_size(b.get("size", 0)),
            local_time(b.get("created_at")),
        ]
        for b in backups
    ]
    table(context, ["revision", "size", "created"], rows)
    return 0


def revision_of(value: str) -> int:
    if not value.isdigit():
        raise CliError("errors.usage")
    return int(value)


def cmd_backup_get(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 2)
    vault = find_vault(context.api().vaults(), parsed.positional[0])
    revision = revision_of(parsed.positional[1])
    data = context.api().backup(vault["vault_id"], revision)
    save_file(context, parsed, file_name(vault["label"], f"r{revision}"), data)
    return 0


def cmd_restore(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 2)
    vault = find_vault(context.api().vaults(), parsed.positional[0])
    revision = revision_of(parsed.positional[1])
    if not context.confirm(
        "restore.confirm", parsed.yes, revision=revision, name=vault["label"]
    ):
        context.say("cancelled")
        return 1
    request: dict[str, Any] = {
        "vault_id": vault["vault_id"],
        "revision": revision,
        "base_revision": vault["revision"],
    }
    if context.api().info().get("features", {}).get("restore_client"):
        # The new revision names this tool; before M10 the server took no
        # client here and recorded the panel.
        request["client"] = CLIENT_NAME
    with context.websocket() as ws:
        record = ws.command("vaults/restore_backup", **request)
    context.say("restore.done", revision=revision, new=record.get("revision", "?"))
    return 0


def find_device(devices: list[dict[str, Any]], ref: str) -> dict[str, Any]:
    wanted = ref.strip()
    for device in devices:
        if device["device_id"] == wanted.lower():
            return device
    named = [
        d for d in devices if str(d.get("name", "")).casefold() == wanted.casefold()
    ]
    if len(named) == 1:
        return named[0]
    if VAULT_ID_PREFIX.fullmatch(wanted.lower()):
        prefixed = [d for d in devices if d["device_id"].startswith(wanted.lower())]
        if len(prefixed) == 1:
            return prefixed[0]
    raise CliError("errors.no_device", name=wanted)


def cmd_devices(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 0)
    with context.websocket() as ws:
        devices = ws.command("devices/list")["devices"]
    if parsed.json:
        print_json(context, devices)
        return 0
    if not devices:
        context.say("devices.none")
        return 0
    rows = [
        [
            device["device_id"],
            local_time(device.get("last_used_at")),
            f"{device.get('client', '')} {device.get('client_version') or ''}".strip(),
            device.get("name", ""),
        ]
        for device in devices
    ]
    table(context, ["id", "last_used", "client", "name"], rows)
    return 0


def cmd_revoke(context: Context, args: list[str]) -> int:
    parsed = parse_args(args, 1)
    with context.websocket() as ws:
        device = find_device(
            ws.command("devices/list")["devices"], parsed.positional[0]
        )
        if not context.confirm("revoke.confirm", parsed.yes, name=device["name"]):
            context.say("cancelled")
            return 1
        ws.command("devices/revoke", device_id=device["device_id"])
    context.say("revoke.done", name=device["name"])
    return 0


def cmd_lock_all(context: Context, args: list[str]) -> int:
    parse_args(args, 0)
    with context.websocket() as ws:
        ws.command("lock_all")
    context.say("lock_all.done")
    return 0


def cmd_db_create(context: Context, args: list[str]) -> int:
    if not args or args[0].startswith("-"):
        raise CliError("errors.usage")
    label, rest = args[0], args[1:]
    options = rest if sets_credentials(rest) else ["-p", *rest]
    with private_directory() as work:
        new = work / file_name(label)
        return create_vault(context, label, ["db-create", str(new), *options], new)


def cmd_import(context: Context, args: list[str]) -> int:
    if len(args) < 2 or args[0].startswith("-") or args[1].startswith("-"):  # noqa: PLR2004 - XML file and name
        raise CliError("errors.usage")
    xml, label, rest = args[0], args[1], args[2:]
    options = rest if sets_credentials(rest) else ["-p", *rest]
    with private_directory() as work:
        new = work / file_name(label)
        return create_vault(context, label, ["import", xml, str(new), *options], new)


def cmd_open(context: Context, args: list[str]) -> int:
    if not args or args[0].startswith("-"):
        raise CliError("errors.usage")
    return edit_vault(context, args[0], "open", args[1:], session=True)


def cmd_help(context: Context, args: list[str]) -> int:
    if args and (args[0] in DATABASE_COMMANDS or args[0] in PLAIN_COMMANDS):
        return run_keepassxc(context.keepassxc(), [args[0], "--help"])
    context.out(context.t("usage", version=VERSION))
    return 0


COMMANDS: dict[str, Callable[[Context, list[str]], int]] = {
    "login": cmd_login,
    "logout": cmd_logout,
    "info": cmd_info,
    "vaults": cmd_vaults,
    "pull": cmd_pull,
    "backups": cmd_backups,
    "backup-get": cmd_backup_get,
    "restore": cmd_restore,
    "devices": cmd_devices,
    "revoke": cmd_revoke,
    "lock-all": cmd_lock_all,
    "db-create": cmd_db_create,
    "import": cmd_import,
    "open": cmd_open,
    "help": cmd_help,
}


def parse_flags(argv: list[str]) -> tuple[Flags, list[str]]:
    """The options before the command."""
    flags = Flags()
    index = 0
    while index < len(argv):
        arg = argv[index]
        name, equals, value = arg.partition("=")
        if name in {"--server", "--cafile", "--keepassxc-cli"}:
            if not equals:
                index += 1
                if index >= len(argv):
                    raise CliError("errors.usage")
                value = argv[index]
            setattr(flags, {"--keepassxc-cli": "keepassxc"}.get(name, name[2:]), value)
        elif arg == "--allow-http":
            flags.allow_http = True
        else:
            break
        index += 1
    return flags, argv[index:]


def dispatch(context: Context, rest: list[str]) -> int:
    if not rest or rest[0] in {"-h", "--help"}:
        return cmd_help(context, [])
    command, args = rest[0], rest[1:]
    if command in {"-V", "--version"}:
        context.out(f"haskp {VERSION}")
        return 0
    if command in COMMANDS:
        return COMMANDS[command](context, args)
    if command in DATABASE_COMMANDS:
        if not args or args[0].startswith("-"):
            raise CliError("errors.usage")
        return edit_vault(context, args[0], command, args[1:])
    if command in PLAIN_COMMANDS:
        return run_keepassxc(context.keepassxc(), [command, *args])
    if command in SESSION_COMMANDS:
        raise CliError("errors.session_only", command=command)
    raise CliError("errors.unknown_command", command=command)


def describe(messages: Messages, error: BaseException) -> str:
    if isinstance(error, CliError):
        return messages(error.key, **error.params)
    if isinstance(error, KeyboardInterrupt):
        return messages("cancelled")
    return messages("errors.os", reason=str(error))


def main(
    argv: list[str] | None = None, environ: Mapping[str, str] | None = None
) -> int:
    environ = os.environ if environ is None else environ
    for stream in (sys.stdout, sys.stderr):
        # A vault name the console cannot show must not stop the program.
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(errors="replace")
    messages = Messages(pick_language(environ))
    try:
        flags, rest = parse_flags(sys.argv[1:] if argv is None else argv)
        context = Context(Settings.load(flags, environ), messages)
        return dispatch(context, rest)
    except ChangesKeptError as kept:
        print(describe(messages, kept.cause), file=sys.stderr)
        print(describe(messages, kept), file=sys.stderr)
        return 1
    except (CliError, OSError, KeyboardInterrupt) as error:
        print(describe(messages, error), file=sys.stderr)
        return 130 if isinstance(error, KeyboardInterrupt) else 1


if __name__ == "__main__":
    if sys.version_info < (3, 10):  # noqa: UP036 - the check users of old Pythons see
        sys.exit("haskp needs Python 3.10 or newer.")
    sys.exit(main())
