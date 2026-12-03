"""Config flow (one confirmation step) and options flow for HA Secure KeyPass."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import (
    ConfigEntry,
    ConfigFlow,
    ConfigFlowResult,
    OptionsFlowWithReload,
)
from homeassistant.core import callback
from homeassistant.helpers import selector
import voluptuous as vol

from .const import (
    CONF_BACKUP_KEEP_DAYS,
    CONF_BACKUP_KEEP_RECENT,
    CONF_MAX_VAULT_MB,
    CONF_SHOW_IN_SIDEBAR,
    CONF_SIDEBAR_TITLE,
    CONF_STATS_SENSORS,
    DEFAULT_BACKUP_KEEP_DAYS,
    DEFAULT_BACKUP_KEEP_RECENT,
    DEFAULT_MAX_VAULT_MB,
    DEFAULT_SHOW_IN_SIDEBAR,
    DEFAULT_SIDEBAR_TITLE,
    DEFAULT_STATS_SENSORS,
    DOMAIN,
    NAME,
    SIDEBAR_TITLE_MAX_LENGTH,
)


def _number(minimum: int, maximum: int, unit: str | None = None) -> selector.Selector:
    config = selector.NumberSelectorConfig(
        min=minimum, max=maximum, step=1, mode=selector.NumberSelectorMode.BOX
    )
    if unit is not None:
        config["unit_of_measurement"] = unit
    return selector.NumberSelector(config)


def options_schema(options: dict[str, Any]) -> vol.Schema:
    """Options form with the current values as defaults."""
    return vol.Schema(
        {
            vol.Required(
                CONF_MAX_VAULT_MB,
                default=options.get(CONF_MAX_VAULT_MB, DEFAULT_MAX_VAULT_MB),
            ): _number(1, 256, "MiB"),
            vol.Required(
                CONF_BACKUP_KEEP_RECENT,
                default=options.get(
                    CONF_BACKUP_KEEP_RECENT, DEFAULT_BACKUP_KEEP_RECENT
                ),
            ): _number(1, 200),
            vol.Required(
                CONF_BACKUP_KEEP_DAYS,
                default=options.get(CONF_BACKUP_KEEP_DAYS, DEFAULT_BACKUP_KEEP_DAYS),
            ): _number(0, 365),
            vol.Required(
                CONF_SHOW_IN_SIDEBAR,
                default=options.get(CONF_SHOW_IN_SIDEBAR, DEFAULT_SHOW_IN_SIDEBAR),
            ): selector.BooleanSelector(),
            vol.Required(
                CONF_SIDEBAR_TITLE,
                default=options.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE),
            ): selector.TextSelector(),
            vol.Required(
                CONF_STATS_SENSORS,
                default=options.get(CONF_STATS_SENSORS, DEFAULT_STATS_SENSORS),
            ): selector.BooleanSelector(),
        }
    )


class HaSecureKeyPassConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the setup of HA Secure KeyPass.

    ``single_config_entry`` in the manifest makes Home Assistant abort a second
    setup with ``single_instance_allowed``.
    """

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Confirm the setup; everything else lives in the options."""
        if user_input is not None:
            return self.async_create_entry(title=NAME, data={})
        return self.async_show_form(step_id="user")

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlowHandler:
        """Return the options flow."""
        return OptionsFlowHandler()


class OptionsFlowHandler(OptionsFlowWithReload):
    """Limits, backups, sidebar and statistics sensors; reloads the entry."""

    async def async_step_init(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Show or save the options."""
        errors: dict[str, str] = {}
        if user_input is not None:
            title = str(user_input.get(CONF_SIDEBAR_TITLE, "")).strip()
            if not title or len(title) > SIDEBAR_TITLE_MAX_LENGTH:
                errors[CONF_SIDEBAR_TITLE] = "invalid_title"
            else:
                return self.async_create_entry(
                    data={
                        CONF_MAX_VAULT_MB: int(user_input[CONF_MAX_VAULT_MB]),
                        CONF_BACKUP_KEEP_RECENT: int(
                            user_input[CONF_BACKUP_KEEP_RECENT]
                        ),
                        CONF_BACKUP_KEEP_DAYS: int(user_input[CONF_BACKUP_KEEP_DAYS]),
                        CONF_SHOW_IN_SIDEBAR: bool(user_input[CONF_SHOW_IN_SIDEBAR]),
                        CONF_SIDEBAR_TITLE: title,
                        CONF_STATS_SENSORS: bool(user_input[CONF_STATS_SENSORS]),
                    }
                )
        current = user_input if user_input is not None else self.config_entry.options
        return self.async_show_form(
            step_id="init", data_schema=options_schema(dict(current)), errors=errors
        )
