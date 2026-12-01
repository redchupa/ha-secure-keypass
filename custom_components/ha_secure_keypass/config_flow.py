"""Config flow for HA Secure KeyPass: a single confirmation step."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN, NAME


class HaSecureKeyPassConfigFlow(ConfigFlow, domain=DOMAIN):
    """Handle the setup of HA Secure KeyPass.

    ``single_config_entry`` in the manifest makes Home Assistant abort a second
    setup with ``single_instance_allowed``.
    """

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Confirm the setup; there is nothing to configure yet."""
        if user_input is not None:
            return self.async_create_entry(title=NAME, data={})
        return self.async_show_form(step_id="user")
