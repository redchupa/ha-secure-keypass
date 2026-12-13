"""WebSocket commands ``ha_secure_keypass/...`` (PLAN.md §4.5).

Commands carry metadata only. No schema below has a field for plaintext
secrets, master passwords or keys (invariant I1); ``tests/test_invariants.py``
pins the allowed field names. Shared vaults (M9) add public keys and
envelopes: vault keys sealed in the browser, which the server cannot open.
"""

from __future__ import annotations

from contextlib import nullcontext
from typing import Any

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .appearance import CUSTOM_REF, CUSTOM_THEMES, SIDEBAR
from .const import (
    CREDENTIAL_ID_RE,
    DOMAIN,
    ERR_NOT_LOADED,
    KNOWN_CLIENTS,
    MAX_STAT_COUNT,
    PRF_SALT_RE,
    QUICK_UNLOCK_BUNDLE_RE,
    SCORE_MAX,
    STAT_COUNTS,
    STAT_SCORE,
    WS_EVENT_LOCK_REQUESTED,
    WS_EVENT_LOCK_STATE,
    WS_EVENT_PREFS_UPDATED,
)
from .envelopes import ENVELOPE_SCHEMA, KEY_ID, PUBLIC_KEY, USER_ID
from .http_views import check_rate, info_payload, runtime_data
from .models import HaSecureKeyPassData
from .vault_manager import VaultError

# The panel's UI languages (PLAN.md A-7, locales/*.json) and "auto" (HA's).
SUPPORTED_LANGUAGES = (
    "auto",
    "en",
    "ko",
    "de",
    "es",
    "fr",
    "it",
    "ja",
    "nl",
    "pt",
    "zh-Hans",
)

VAULT_ID = vol.All(str, vol.Match(r"^[0-9a-f]{32}$"))
DEVICE_ID = vol.All(str, vol.Match(r"^[0-9a-f]{32}$"))
REVISION = vol.All(int, vol.Range(min=1))
CREDENTIAL_ID = vol.All(str, vol.Match(CREDENTIAL_ID_RE))
PRF_SALT = vol.All(str, vol.Match(PRF_SALT_RE))
QUICK_UNLOCK_BUNDLE = vol.All(str, vol.Match(QUICK_UNLOCK_BUNDLE_RE))
EPOCH = vol.All(int, vol.Range(min=0, max=0xFFFFFFFF))
# Longest ISO 8601 time the statistics report accepts (with microseconds and
# a zone it is 32 characters).
MAX_TIME_LENGTH = 40


def stat_count(value: Any) -> int:
    """A statistics count (M6): a whole number, never a boolean or text."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise vol.Invalid("expected a whole number")
    if not 0 <= value <= MAX_STAT_COUNT:
        raise vol.Invalid("count out of range")
    return value


def utc_time(value: Any) -> str:
    """An ISO 8601 time with a zone, returned in UTC."""
    if not isinstance(value, str) or len(value) > MAX_TIME_LENGTH:
        raise vol.Invalid("expected an ISO 8601 time")
    parsed = dt_util.parse_datetime(value)
    if parsed is None or parsed.tzinfo is None:
        raise vol.Invalid("expected an ISO 8601 time with a zone")
    return dt_util.as_utc(parsed).isoformat()


# Entry table columns the panel can show (KeePassXC EntryModel).
TABLE_COLUMNS = (
    "group",
    "title",
    "userName",
    "password",
    "url",
    "notes",
    "tags",
    "expires",
    "created",
    "modified",
    "accessed",
    "attachments",
    "size",
    "totp",
    "strength",
)
STRICT_BOOL = vol.All(bool)

# M11 appearance (packages/core/src/theme): not secrets, but only these values.
FIXED_THEMES = (
    "midnight",
    "aurora",
    "neon",
    "graphite",
    "forest",
    "paper",
    "glacier",
    "sakura",
    "contrast",
)
THEMES = ("ha", "auto", *FIXED_THEMES)
MODE_THEMES = ("ha", *FIXED_THEMES)
# M11 step 4: one of the user's own themes (`custom_themes`), by id.
THEME = vol.All(str, vol.Any(vol.In(THEMES), vol.Match(CUSTOM_REF)))
MODE_THEME = vol.All(str, vol.Any(vol.In(MODE_THEMES), vol.Match(CUSTOM_REF)))
HEX_COLOR = r"^#[0-9a-f]{6}$"

SHORT_TEXT = vol.All(str, vol.Length(max=128))

GENERATOR_SCHEMA = vol.Schema(
    {
        vol.Required("type"): vol.In(("password", "passphrase")),
        vol.Required("length"): vol.All(int, vol.Range(min=1, max=128)),
        vol.Required("lower"): STRICT_BOOL,
        vol.Required("upper"): STRICT_BOOL,
        vol.Required("numbers"): STRICT_BOOL,
        vol.Required("special"): STRICT_BOOL,
        vol.Required("eascii"): STRICT_BOOL,
        vol.Required("advanced"): STRICT_BOOL,
        vol.Required("braces"): STRICT_BOOL,
        vol.Required("punctuation"): STRICT_BOOL,
        vol.Required("quotes"): STRICT_BOOL,
        vol.Required("dashes"): STRICT_BOOL,
        vol.Required("math"): STRICT_BOOL,
        vol.Required("logograms"): STRICT_BOOL,
        vol.Required("additional"): SHORT_TEXT,
        vol.Required("excluded"): SHORT_TEXT,
        vol.Required("exclude_look_alike"): STRICT_BOOL,
        vol.Required("every_group"): STRICT_BOOL,
        vol.Required("word_count"): vol.All(int, vol.Range(min=1, max=40)),
        vol.Required("separator"): vol.All(str, vol.Length(max=8)),
        vol.Required("word_case"): vol.In(("lower", "upper", "title", "mixed")),
    }
)

PREFS_SCHEMA = vol.Schema(
    {
        vol.Optional("language"): vol.In(SUPPORTED_LANGUAGES),
        vol.Optional("auto_lock_minutes"): vol.All(int, vol.Range(min=1, max=240)),
        vol.Optional("lock_on_hidden_minutes"): vol.All(
            int, vol.Range(min=-1, max=120)
        ),
        vol.Optional("clipboard_clear_seconds"): vol.All(
            int, vol.Range(min=0, max=600)
        ),
        vol.Optional("table_columns"): vol.All(
            [vol.In(TABLE_COLUMNS)],
            vol.Length(min=1, max=len(TABLE_COLUMNS)),
            vol.Unique(),
        ),
        vol.Optional("show_preview"): STRICT_BOOL,
        vol.Optional("hide_usernames"): STRICT_BOOL,
        vol.Optional("hide_notes"): STRICT_BOOL,
        vol.Optional("hide_password_preview"): STRICT_BOOL,
        vol.Optional("hide_totp_preview"): STRICT_BOOL,
        vol.Optional("copy_on_double_click"): STRICT_BOOL,
        vol.Optional("confirm_recycle"): STRICT_BOOL,
        vol.Optional("clear_search_minutes"): vol.All(int, vol.Range(min=0, max=1440)),
        vol.Optional("expiring_days"): vol.All(int, vol.Range(min=-1, max=365)),
        vol.Optional("autogenerate_password"): STRICT_BOOL,
        vol.Optional("autocomplete_usernames"): STRICT_BOOL,
        vol.Optional("generator"): GENERATOR_SCHEMA,
        vol.Optional("compact"): STRICT_BOOL,
        vol.Optional("hide_when_inactive"): STRICT_BOOL,
        vol.Optional("theme"): THEME,
        vol.Optional("theme_light"): MODE_THEME,
        vol.Optional("theme_dark"): MODE_THEME,
        vol.Optional("accent"): vol.All(str, vol.Any("", vol.Match(HEX_COLOR))),
        vol.Optional("radius"): vol.All(str, vol.In(("sharp", "normal", "round"))),
        vol.Optional("density"): vol.All(
            str, vol.In(("compact", "normal", "comfortable"))
        ),
        vol.Optional("font_scale"): vol.All(int, vol.In((90, 100, 110, 125))),
        vol.Optional("list_style"): vol.All(str, vol.In(("rows", "cards"))),
        vol.Optional("animations"): STRICT_BOOL,
        vol.Optional("hero_style"): vol.All(str, vol.In(("gradient", "solid", "none"))),
        vol.Optional("glass"): STRICT_BOOL,
        vol.Optional("sidebar_sections"): SIDEBAR,
        vol.Optional("custom_themes"): CUSTOM_THEMES,
    }
)


@callback
def async_register_commands(hass: HomeAssistant) -> None:
    """Register every command; safe to call more than once."""
    for command in (
        ws_info,
        ws_vaults_list,
        ws_vaults_update,
        ws_vaults_delete,
        ws_vaults_backups,
        ws_vaults_restore_backup,
        ws_prefs_get,
        ws_prefs_set,
        ws_lock_all,
        ws_subscribe,
        ws_devices_list,
        ws_devices_rename,
        ws_devices_revoke,
        ws_quick_unlock_list,
        ws_quick_unlock_put,
        ws_quick_unlock_delete,
        ws_stats_report,
        ws_sharing_identity_get,
        ws_sharing_identity_set,
        ws_sharing_identity_delete,
        ws_sharing_directory,
        ws_vaults_members_list,
        ws_vaults_members_add,
        ws_vaults_members_remove,
    ):
        websocket_api.async_register_command(hass, command)


def _data_or_error(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg_id: int
) -> HaSecureKeyPassData | None:
    try:
        return runtime_data(hass)
    except VaultError:
        connection.send_error(msg_id, ERR_NOT_LOADED, "Integration not loaded")
        return None


def _clearable(msg: dict[str, Any], key: str) -> str | None:
    """Absent → None (keep); null or "" → "" (clear); else the value."""
    if key not in msg:
        return None
    return msg[key] or ""


def _send_vault_error(
    connection: websocket_api.ActiveConnection, msg_id: int, err: VaultError
) -> None:
    # ActiveConnection.send_error takes no extra fields; clients re-read state.
    connection.send_error(msg_id, err.code, err.code)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/info"})
@callback
def ws_info(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """API version, limits and feature flags."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    connection.send_result(msg["id"], info_payload(data))


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/vaults/list"})
@callback
def ws_vaults_list(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Metadata of the vaults the user may access."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    user_id = connection.user.id
    vaults = data.manager.index.vaults_for_user(user_id)
    connection.send_result(
        msg["id"], {"vaults": [record.public(user_id) for record in vaults]}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/update",
        vol.Required("vault_id"): VAULT_ID,
        vol.Optional("label"): str,
        vol.Optional("color"): vol.Any(None, str),
        vol.Optional("icon"): vol.Any(None, str),
        vol.Optional("publish_stats"): STRICT_BOOL,
    }
)
@websocket_api.async_response
async def ws_vaults_update(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Rename a vault, change its color/icon or publish its statistics (owner)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        record = await data.manager.update_meta(
            connection.user.id,
            msg["vault_id"],
            label=msg.get("label"),
            color=_clearable(msg, "color"),
            icon=_clearable(msg, "icon"),
            publish_stats=msg.get("publish_stats"),
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], record.public(connection.user.id))


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/delete",
        vol.Required("vault_id"): VAULT_ID,
    }
)
@websocket_api.async_response
async def ws_vaults_delete(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Move a vault to the trash (owner only, kept 30 days)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        await data.manager.delete(connection.user.id, msg["vault_id"])
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], {"vault_id": msg["vault_id"]})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/backups",
        vol.Required("vault_id"): VAULT_ID,
    }
)
@websocket_api.async_response
async def ws_vaults_backups(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """List the backup ring of a vault."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        backups = await data.manager.list_backups(connection.user.id, msg["vault_id"])
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(
        msg["id"], {"backups": [backup.as_dict() for backup in backups]}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/restore_backup",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("revision"): REVISION,
        vol.Required("base_revision"): REVISION,
        # Recorded as the new revision's ``updated_by`` client (M10: the
        # command line tool restores too).
        vol.Optional("client", default="panel"): vol.In(
            sorted(KNOWN_CLIENTS - {"unknown"})
        ),
    }
)
@websocket_api.async_response
async def ws_vaults_restore_backup(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Make a backup the newest revision (owner only)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        record = await data.manager.restore_backup(
            connection.user.id,
            msg["vault_id"],
            msg["revision"],
            msg["base_revision"],
            client=msg["client"],
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], record.public(connection.user.id))


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/prefs/get"})
@callback
def ws_prefs_get(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Per-user preferences (language, auto-lock, clipboard)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    connection.send_result(
        msg["id"], {"prefs": data.manager.index.prefs_for_user(connection.user.id)}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/prefs/set",
        vol.Required("prefs"): PREFS_SCHEMA,
    }
)
@websocket_api.async_response
async def ws_prefs_set(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Store preferences and tell the user's other open clients."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    user_id = connection.user.id
    try:
        check_rate(data, user_id)
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    index = data.manager.index
    index.prefs[user_id] = {**index.prefs.get(user_id, {}), **msg["prefs"]}
    await index.async_save()
    prefs = index.prefs_for_user(user_id)
    connection.send_result(msg["id"], {"prefs": prefs})
    data.hub.publish({user_id}, WS_EVENT_PREFS_UPDATED, {"prefs": prefs})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/lock_all"})
@websocket_api.async_response
async def ws_lock_all(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Ask every open panel and extension of this user to lock.

    Counted in the index as well, for the ones not connected right now.
    """
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    user_id = connection.user.id
    index = data.manager.index
    index.count_lock_request(user_id)
    connection.send_result(msg["id"], {})
    data.hub.publish(
        {user_id}, WS_EVENT_LOCK_REQUESTED, {"lock_seq": index.lock_seq_for(user_id)}
    )
    await index.async_save()


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def ws_subscribe(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Stream ``vault_updated``, ``vault_deleted``, ``lock_requested`` and
    ``prefs_updated`` events for the user's vaults.

    The first event is ``lock_state``, the user's "lock all" count right
    now: a client that missed a request while it was not connected sees a
    count it does not know and locks (docs/PROTOCOL.md §7).
    """
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    msg_id = msg["id"]
    user_id = connection.user.id

    @callback
    def forward(event: str, payload: dict[str, Any]) -> None:
        connection.send_message(
            websocket_api.event_message(msg_id, {"event": event, **payload})
        )

    connection.subscriptions[msg_id] = data.hub.add(user_id, forward)
    connection.send_result(msg_id)
    forward(WS_EVENT_LOCK_STATE, {"lock_seq": data.manager.index.lock_seq_for(user_id)})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/devices/list"})
@websocket_api.async_response
async def ws_devices_list(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Browsers connected as this user (names and dates, no tokens)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    records = await data.devices.list(connection.user.id)
    connection.send_result(
        msg["id"],
        {
            "devices": [
                data.devices.public(record, connection.refresh_token_id)
                for record in records
            ]
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/devices/rename",
        vol.Required("device_id"): DEVICE_ID,
        vol.Required("name"): str,
    }
)
@websocket_api.async_response
async def ws_devices_rename(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Rename one of the user's browsers."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        record = await data.devices.rename(
            connection.user.id, msg["device_id"], msg["name"]
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(
        msg["id"], data.devices.public(record, connection.refresh_token_id)
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/devices/revoke",
        vol.Required("device_id"): DEVICE_ID,
    }
)
@websocket_api.async_response
async def ws_devices_revoke(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Disconnect a browser: delete its record and its refresh token."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    user_id = connection.user.id
    try:
        check_rate(data, user_id)
        record = data.devices.get_owned(user_id, msg["device_id"])
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    result = {"device_id": record.device_id}
    own = record.refresh_token_id == connection.refresh_token_id
    # Revoking our own token closes this socket. Home Assistant 2026.11+ can
    # hold the close until we answered; older versions may drop the answer.
    defer = getattr(connection, "async_defer_auth_close", None)
    if own and defer is None:
        connection.send_result(msg["id"], result)
        await data.devices.revoke(user_id, record.device_id)
        return
    with defer() if own and defer is not None else nullcontext():
        await data.devices.revoke(user_id, record.device_id)
        connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/quick_unlock/list",
        vol.Optional("vault_id"): VAULT_ID,
    }
)
@callback
def ws_quick_unlock_list(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """The user's panel quick-unlock bundles (opaque ciphertext, M5)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        records = data.manager.list_quick_unlock(
            connection.user.id, msg.get("vault_id")
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(
        msg["id"], {"passkeys": [record.public() for record in records]}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/quick_unlock/put",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("credential_id"): CREDENTIAL_ID,
        vol.Required("label"): str,
        vol.Required("prf_salt"): PRF_SALT,
        vol.Required("epoch"): EPOCH,
        vol.Required("bundle"): QUICK_UNLOCK_BUNDLE,
    }
)
@websocket_api.async_response
async def ws_quick_unlock_put(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Store a bundle sealed in the panel frame for one passkey."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        record = await data.manager.put_quick_unlock(
            connection.user.id,
            msg["vault_id"],
            credential_id=msg["credential_id"],
            label=msg["label"],
            prf_salt=msg["prf_salt"],
            epoch=msg["epoch"],
            bundle=msg["bundle"],
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], record.public())


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/quick_unlock/delete",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("credential_id"): CREDENTIAL_ID,
    }
)
@websocket_api.async_response
async def ws_quick_unlock_delete(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Forget the bundle of one passkey."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        await data.manager.delete_quick_unlock(
            connection.user.id, msg["vault_id"], msg["credential_id"]
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], {})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/stats/report",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("revision"): REVISION,
        **{vol.Required(key): stat_count for key in STAT_COUNTS},
        vol.Required("next_expiry"): vol.Any(None, utc_time),
        # M11; older panels leave it out.
        vol.Optional(STAT_SCORE): vol.Any(
            None, vol.All(stat_count, vol.Range(min=0, max=SCORE_MAX))
        ),
    }
)
@websocket_api.async_response
async def ws_stats_report(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Statistics the panel computed from a vault it opened, for the sensors.

    Counts and the next expiry only; nothing names an entry (invariant I6).
    Accepted while the owner publishes the vault's statistics (M6).
    """
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        accepted = await data.manager.report_stats(
            connection.user.id,
            msg["vault_id"],
            revision=msg["revision"],
            counts={key: msg[key] for key in STAT_COUNTS},
            next_expiry=msg["next_expiry"],
            score=msg.get(STAT_SCORE),
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], {"accepted": accepted})


# ------------------------------------------------------------ shared vaults (M9)


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/sharing/identity/get"}
)
@callback
def ws_sharing_identity_get(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """The public half of the user's sharing key and the vault keeping it."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    record = data.sharing.identity(connection.user.id)
    connection.send_result(
        msg["id"], {"identity": record.public() if record is not None else None}
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/sharing/identity/set",
        vol.Required("key_id"): KEY_ID,
        vol.Required("public_key"): PUBLIC_KEY,
        vol.Required("vault_id"): VAULT_ID,
        vol.Optional("replace", default=False): STRICT_BOOL,
    }
)
@websocket_api.async_response
async def ws_sharing_identity_set(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Register the public half of a sharing key made in the user's browser.

    The private half stays in the user's own vault ``vault_id``; registering
    puts the user's name in the directory other users share with.
    """
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        record = await data.sharing.set_identity(
            connection.user.id,
            key_id=msg["key_id"],
            public_key=msg["public_key"],
            vault_id=msg["vault_id"],
            replace=msg["replace"],
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], {"identity": record.public()})


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/sharing/identity/delete"}
)
@websocket_api.async_response
async def ws_sharing_identity_delete(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Forget the user's sharing key (they leave the directory)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    await data.sharing.delete_identity(connection.user.id)
    connection.send_result(msg["id"], {})


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/sharing/directory"})
@websocket_api.async_response
async def ws_sharing_directory(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Other people with a sharing key: names and public keys."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    users = await data.sharing.directory(connection.user.id)
    connection.send_result(msg["id"], {"users": users})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/members/list",
        vol.Required("vault_id"): VAULT_ID,
    }
)
@websocket_api.async_response
async def ws_vaults_members_list(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """The owner and members of a shared vault."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        result = await data.sharing.members(connection.user.id, msg["vault_id"])
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/members/add",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("user_id"): USER_ID,
        vol.Required("envelope"): ENVELOPE_SCHEMA,
    }
)
@websocket_api.async_response
async def ws_vaults_members_add(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Add a member with the vault key sealed to them in the owner's browser."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    user_id = connection.user.id
    try:
        check_rate(data, user_id)
        await data.sharing.add_member(
            user_id, msg["vault_id"], msg["user_id"], msg["envelope"]
        )
        result = await data.sharing.members(user_id, msg["vault_id"])
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/vaults/members/remove",
        vol.Required("vault_id"): VAULT_ID,
        vol.Required("user_id"): USER_ID,
    }
)
@websocket_api.async_response
async def ws_vaults_members_remove(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Remove a member (owner), or leave a vault shared with you (member)."""
    if (data := _data_or_error(hass, connection, msg["id"])) is None:
        return
    try:
        check_rate(data, connection.user.id)
        rotation_needed = await data.sharing.remove_member(
            connection.user.id, msg["vault_id"], msg["user_id"]
        )
    except VaultError as err:
        _send_vault_error(connection, msg["id"], err)
        return
    connection.send_result(
        msg["id"], {"vault_id": msg["vault_id"], "rotation_needed": rotation_needed}
    )
