"""HTTP API (PLAN.md §4.5).

Vault bodies travel as raw KDBX bytes; there is no field for plaintext, master
passwords or keys anywhere in this API (invariant I1). Shared vaults (M9) add
headers: the envelopes of a new vault key, sealed in the owner's browser
to each member's public key, and the id a new shared vault gets (the
envelopes name it). Every handler checks ownership with
``request["hass_user"]``. Only the frame page and the shell module are
public, because they are code, not data.
"""

from __future__ import annotations

import hashlib
import secrets
from typing import TYPE_CHECKING, Any, Final
from urllib.parse import unquote

from aiohttp import web
from homeassistant.components.http import (
    KEY_HASS_REFRESH_TOKEN_ID,
    KEY_HASS_USER,
    HomeAssistantView,
)
from homeassistant.core import HomeAssistant

from .const import (
    API_BASE,
    API_VERSION,
    DOMAIN,
    ERR_INVALID_REQUEST,
    ERR_NOT_FOUND,
    ERR_NOT_LOADED,
    ERR_PRECONDITION_REQUIRED,
    ERR_RATE_LIMITED,
    ERR_REVISION_CONFLICT,
    ERR_TOO_LARGE,
    FRAME_URL,
    HEADER_CLIENT,
    HEADER_CLIENT_VERSION,
    HEADER_CREDENTIALS_CHANGED,
    HEADER_DEVICE_NAME,
    HEADER_ENVELOPES,
    HEADER_LABEL,
    HEADER_REVISION,
    HEADER_SHA256,
    HEADER_VAULT_ID,
    MIN_CLIENT_VERSION,
    STATIC_BASE,
    VAULT_ID_RE,
    WRITES_PER_MINUTE,
)
from .envelopes import parse_envelopes_header
from .vault_manager import VaultError

if TYPE_CHECKING:
    from .models import HaSecureKeyPassData

NONCE_PLACEHOLDER: Final = "__HASKP_NONCE__"
READ_CHUNK: Final = 64 * 1024
# Files the static view may serve from the frontend folder: the panel shell
# and the Lovelace card (M6).
STATIC_FILES: Final = frozenset({"shell.js", "card.js"})

NO_STORE: Final = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}


def frame_csp(nonce: str) -> str:
    """Content-Security-Policy for the sandboxed frame (PLAN.md §4.7)."""
    return (
        "default-src 'none'; "
        f"script-src 'nonce-{nonce}' 'wasm-unsafe-eval'; "
        f"style-src 'nonce-{nonce}'; "
        "img-src data: blob:; font-src data:; worker-src blob:; "
        "connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; "
        "form-action 'none'"
    )


def runtime_data(hass: HomeAssistant) -> HaSecureKeyPassData:
    """Runtime data of the loaded entry, or a 503 ``not_loaded`` error."""
    for entry in hass.config_entries.async_loaded_entries(DOMAIN):
        return entry.runtime_data
    raise VaultError(ERR_NOT_LOADED, 503)


def error_response(err: VaultError) -> web.Response:
    """JSON error body ``{"code": ..., ...}`` with the error's status."""
    return web.json_response(
        {"code": err.code, **err.extra}, status=err.status, headers=NO_STORE
    )


def parse_revision_header(value: str | None) -> int | None:
    """Parse ``"7"``, ``7`` or ``W/"7"`` into 7; None when absent."""
    if value is None:
        return None
    text = value.strip().removeprefix("W/").strip('"')
    if not text.isdigit():
        raise VaultError(ERR_INVALID_REQUEST, 400, field="if_match")
    return int(text)


def require_if_match(value: str | None, current_revision: int) -> int:
    """``If-Match`` must be present (428) and current (412)."""
    if_match = parse_revision_header(value)
    if if_match is None:
        raise VaultError(ERR_PRECONDITION_REQUIRED, 428)
    if if_match != current_revision:
        raise VaultError(ERR_REVISION_CONFLICT, 412, current_revision=current_revision)
    return if_match


def parse_text_header(value: str | None, field: str) -> str:
    """Label and device name headers are percent-encoded UTF-8."""
    if value is None:
        raise VaultError(ERR_INVALID_REQUEST, 400, field=field)
    try:
        return unquote(value, errors="strict")
    except UnicodeDecodeError as err:
        raise VaultError(ERR_INVALID_REQUEST, 400, field=field) from err


def parse_label_header(value: str | None) -> str:
    """The vault label header."""
    return parse_text_header(value, "label")


def parse_vault_id_header(value: str | None) -> str | None:
    """A new shared vault's id chosen by the client (32 lowercase hex digits)."""
    if value is None:
        return None
    if not VAULT_ID_RE.fullmatch(value):
        raise VaultError(ERR_INVALID_REQUEST, 400, field="vault_id")
    return value


def parse_revision_path(value: str) -> int:
    """Backup revision from the URL."""
    if not value.isdigit():
        raise VaultError(ERR_NOT_FOUND, 404)
    return int(value)


async def read_limited_body(request: web.Request, max_bytes: int) -> bytes:
    """Stream the request body, failing with 413 past ``max_bytes``.

    ``request.read()`` would apply aiohttp's own body limit instead of ours.
    """
    length = request.content_length
    if length is not None and length > max_bytes:
        raise VaultError(ERR_TOO_LARGE, 413, max_bytes=max_bytes)
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.content.iter_chunked(READ_CHUNK):
        total += len(chunk)
        if total > max_bytes:
            raise VaultError(ERR_TOO_LARGE, 413, max_bytes=max_bytes)
        chunks.append(chunk)
    return b"".join(chunks)


def blob_response(revision: int, sha256: str, data: bytes) -> web.Response:
    """Binary vault response with revision ETag and no caching."""
    return web.Response(
        body=data,
        content_type="application/octet-stream",
        headers={
            **NO_STORE,
            "ETag": f'"{revision}"',
            HEADER_REVISION: str(revision),
            HEADER_SHA256: sha256,
        },
    )


def info_payload(data: HaSecureKeyPassData) -> dict[str, Any]:
    """Shared by the HTTP and WebSocket ``info`` calls."""
    limits = data.manager.limits
    return {
        "api_version": API_VERSION,
        "version": data.integration_version,
        "min_client_version": MIN_CLIENT_VERSION,
        "limits": {
            "max_vault_bytes": limits.max_vault_bytes,
            "max_vaults_per_user": limits.max_vaults_per_user,
            "writes_per_minute": WRITES_PER_MINUTE,
        },
        "features": {
            "backups": True,
            "restore_backup": True,
            # M10: vaults/restore_backup records the client that asks.
            "restore_client": True,
            "devices": True,
            "quick_unlock": True,
            "stats": True,
            "card": data.card_version != "0",
            "sharing": True,
        },
    }


def check_rate(data: HaSecureKeyPassData, user_id: str) -> None:
    """Apply the per-user write limit."""
    if not data.rate_limiter.allow(user_id):
        raise VaultError(ERR_RATE_LIMITED, 429, per_minute=WRITES_PER_MINUTE)


class _ApiView(HomeAssistantView):
    """Base class: authenticated API that turns ``VaultError`` into JSON."""

    requires_auth = True

    def __init__(self, hass: HomeAssistant) -> None:
        """Keep a reference to Home Assistant."""
        self.hass = hass

    @staticmethod
    def user_id(request: web.Request) -> str:
        """Id of the authenticated Home Assistant user."""
        return str(request[KEY_HASS_USER].id)

    @staticmethod
    def refresh_token_id(request: web.Request) -> str | None:
        """Id (not value) of the refresh token behind the request's access token."""
        value = request.get(KEY_HASS_REFRESH_TOKEN_ID)
        return str(value) if value else None

    @classmethod
    def device_id(cls, data: HaSecureKeyPassData, request: web.Request) -> str | None:
        """Registered device of this request, recorded as ``updated_by``."""
        device = data.devices.device_for_token(cls.refresh_token_id(request))
        return device.device_id if device else None


class InfoView(_ApiView):
    """``GET /api/ha_secure_keypass/info``."""

    url = f"{API_BASE}/info"
    name = "api:ha_secure_keypass:info"

    async def get(self, request: web.Request) -> web.Response:
        """API version, limits and feature flags."""
        try:
            data = runtime_data(self.hass)
        except VaultError as err:
            return error_response(err)
        return web.json_response(info_payload(data), headers=NO_STORE)


class VaultListView(_ApiView):
    """``GET/POST /api/ha_secure_keypass/vaults``."""

    url = f"{API_BASE}/vaults"
    name = "api:ha_secure_keypass:vaults"

    async def get(self, request: web.Request) -> web.Response:
        """Vault metadata the user may access, and the user's "lock all" count.

        The browser extension also gets what it needs to open shared vaults
        (M9): the user's own id (envelopes are bound to it) and the public
        half of their sharing key with the vault that keeps the private half.
        """
        try:
            data = runtime_data(self.hass)
        except VaultError as err:
            return error_response(err)
        user_id = self.user_id(request)
        index = data.manager.index
        vaults = [r.public(user_id) for r in index.vaults_for_user(user_id)]
        identity = data.sharing.identity(user_id)
        return web.json_response(
            {
                "vaults": vaults,
                "lock_seq": index.lock_seq_for(user_id),
                "user_id": user_id,
                "identity": identity.public() if identity is not None else None,
                # M11 step 4: the extension follows the account's look.
                "look": index.look_for_user(user_id),
            },
            headers=NO_STORE,
        )

    async def post(self, request: web.Request) -> web.Response:
        """Create a vault from KDBX bytes; label in ``X-HASKP-Label``."""
        try:
            return await self._create(request)
        except VaultError as err:
            return error_response(err)

    async def _create(self, request: web.Request) -> web.Response:
        data = runtime_data(self.hass)
        user_id = self.user_id(request)
        check_rate(data, user_id)
        label = parse_label_header(request.headers.get(HEADER_LABEL))
        envelopes = parse_envelopes_header(request.headers.get(HEADER_ENVELOPES))
        vault_id = parse_vault_id_header(request.headers.get(HEADER_VAULT_ID))
        if vault_id is not None and envelopes is None:
            # Only a shared vault needs to know its id before it exists.
            raise VaultError(ERR_INVALID_REQUEST, 400, field="vault_id")
        body = await read_limited_body(request, data.manager.limits.max_vault_bytes)
        record = await data.manager.create(
            user_id,
            label,
            body,
            sha256=request.headers.get(HEADER_SHA256),
            client=request.headers.get(HEADER_CLIENT),
            device_id=self.device_id(data, request),
            envelopes=envelopes,
            vault_id=vault_id,
        )
        return web.json_response(
            record.public(user_id),
            status=201,
            headers={**NO_STORE, "ETag": f'"{record.revision}"'},
        )


class VaultBlobView(_ApiView):
    """``GET/PUT /api/ha_secure_keypass/vaults/{vault_id}/blob``."""

    url = f"{API_BASE}/vaults/{{vault_id}}/blob"
    name = "api:ha_secure_keypass:vault_blob"

    async def get(self, request: web.Request, vault_id: str) -> web.Response:
        """Download the ciphertext; honours ``If-None-Match``."""
        try:
            return await self._download(request, vault_id)
        except VaultError as err:
            return error_response(err)

    async def put(self, request: web.Request, vault_id: str) -> web.Response:
        """Upload a new revision; ``If-Match: "<base revision>"`` is required."""
        try:
            return await self._upload(request, vault_id)
        except VaultError as err:
            return error_response(err)

    async def _download(self, request: web.Request, vault_id: str) -> web.Response:
        data = runtime_data(self.hass)
        user_id = self.user_id(request)
        record = data.manager.get_record(user_id, vault_id)
        known = parse_revision_header(request.headers.get("If-None-Match"))
        if known is not None and known == record.revision:
            return web.Response(
                status=304, headers={**NO_STORE, "ETag": f'"{record.revision}"'}
            )
        record, body = await data.manager.read_blob(user_id, vault_id)
        return blob_response(record.revision, record.sha256, body)

    async def _upload(self, request: web.Request, vault_id: str) -> web.Response:
        data = runtime_data(self.hass)
        user_id = self.user_id(request)
        record = data.manager.get_record(user_id, vault_id)
        # Fail fast (428/412) before reading a body that cannot be applied.
        if_match = require_if_match(request.headers.get("If-Match"), record.revision)
        check_rate(data, user_id)
        envelopes = parse_envelopes_header(request.headers.get(HEADER_ENVELOPES))
        body = await read_limited_body(request, data.manager.limits.max_vault_bytes)
        record = await data.manager.replace_blob(
            user_id,
            vault_id,
            if_match,
            body,
            sha256=request.headers.get(HEADER_SHA256),
            client=request.headers.get(HEADER_CLIENT),
            device_id=self.device_id(data, request),
            credentials_changed=request.headers.get(HEADER_CREDENTIALS_CHANGED) == "1",
            envelopes=envelopes,
        )
        return web.json_response(
            record.public(user_id),
            headers={**NO_STORE, "ETag": f'"{record.revision}"'},
        )


class VaultBackupBlobView(_ApiView):
    """``GET /api/ha_secure_keypass/vaults/{vault_id}/backups/{revision}/blob``."""

    url = f"{API_BASE}/vaults/{{vault_id}}/backups/{{revision}}/blob"
    name = "api:ha_secure_keypass:vault_backup_blob"

    async def get(
        self, request: web.Request, vault_id: str, revision: str
    ) -> web.Response:
        """Download one backup's ciphertext."""
        try:
            data = runtime_data(self.hass)
            number = parse_revision_path(revision)
            body = await data.manager.read_backup(
                self.user_id(request), vault_id, number
            )
        except VaultError as err:
            return error_response(err)
        return blob_response(number, hashlib.sha256(body).hexdigest(), body)


class DeviceRegisterView(_ApiView):
    """``POST /api/ha_secure_keypass/devices``: name the browser behind this token.

    The device is bound to the refresh token of the request itself, so a
    client can only ever register (and later be revoked as) itself. The body
    is ignored; the name travels percent-encoded in ``X-HASKP-Device-Name``.
    """

    url = f"{API_BASE}/devices"
    name = "api:ha_secure_keypass:devices"

    async def post(self, request: web.Request) -> web.Response:
        """Create (201) or update (200) the device of this refresh token."""
        try:
            data = runtime_data(self.hass)
            user_id = self.user_id(request)
            check_rate(data, user_id)
            token_id = self.refresh_token_id(request)
            record, created = await data.devices.register(
                user_id,
                token_id,
                parse_text_header(request.headers.get(HEADER_DEVICE_NAME), "name"),
                client=request.headers.get(HEADER_CLIENT),
                client_version=request.headers.get(HEADER_CLIENT_VERSION),
            )
        except VaultError as err:
            return error_response(err)
        return web.json_response(
            data.devices.public(record, token_id),
            status=201 if created else 200,
            headers=NO_STORE,
        )


class FrameView(HomeAssistantView):
    """``GET /ha_secure_keypass/frame.html``: the sandboxed vault frame.

    Public because it is code. A fresh CSP nonce is put into every response.
    """

    url = FRAME_URL
    name = "ha_secure_keypass:frame"
    requires_auth = False

    def __init__(self, hass: HomeAssistant) -> None:
        """Keep a reference to Home Assistant."""
        self.hass = hass

    async def get(self, request: web.Request) -> web.Response:
        """Return the frame with a per-response nonce."""
        try:
            data = runtime_data(self.hass)
        except VaultError:
            return web.Response(status=503, text="Not loaded", headers=NO_STORE)
        if data.frame_html is None:
            return web.Response(
                status=503,
                text="HA Secure KeyPass frontend files are missing.",
                headers=NO_STORE,
            )
        nonce = secrets.token_urlsafe(18)
        response = web.Response(
            text=data.frame_html.replace(NONCE_PLACEHOLDER, nonce),
            content_type="text/html",
            headers={
                **NO_STORE,
                "Content-Security-Policy": frame_csp(nonce),
                "Referrer-Policy": "no-referrer",
                "X-Frame-Options": "SAMEORIGIN",
            },
        )
        # The frame embeds WASM and password dictionaries; compress it.
        response.enable_compression()
        return response


class ShellStaticView(HomeAssistantView):
    """``GET /ha_secure_keypass/static/{filename}``: the shell and card modules."""

    url = f"{STATIC_BASE}/{{filename}}"
    name = "ha_secure_keypass:static"
    requires_auth = False

    def __init__(self, hass: HomeAssistant) -> None:
        """Keep a reference to Home Assistant."""
        self.hass = hass

    async def get(self, request: web.Request, filename: str) -> web.StreamResponse:
        """Serve an allowlisted file from the frontend folder."""
        if filename not in STATIC_FILES:
            return web.Response(status=404, headers=NO_STORE)
        try:
            data = runtime_data(self.hass)
        except VaultError:
            return web.Response(status=503, headers=NO_STORE)
        path = data.frontend_dir / filename
        if not await self.hass.async_add_executor_job(path.is_file):
            return web.Response(status=404, headers=NO_STORE)
        return web.FileResponse(
            path,
            headers={
                "Content-Type": "text/javascript; charset=utf-8",
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )


def async_register_views(hass: HomeAssistant) -> None:
    """Register every view once per Home Assistant run."""
    for view in (
        InfoView(hass),
        VaultListView(hass),
        VaultBlobView(hass),
        VaultBackupBlobView(hass),
        DeviceRegisterView(hass),
        FrameView(hass),
        ShellStaticView(hass),
    ):
        hass.http.register_view(view)
