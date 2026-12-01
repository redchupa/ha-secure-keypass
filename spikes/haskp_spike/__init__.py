"""Development-only helper for spike S2 (docs/spikes/S2.md). Never shipped.

Enable with ``haskp_spike:`` in configuration.yaml after ``npm run build:spike``.
It serves the single-file frame with a fresh CSP nonce per response and
registers a sidebar panel that hosts the frame in a sandboxed iframe, which is
the design M1 implements in the real integration (PLAN.md §4.7).
"""

from __future__ import annotations

import logging
from pathlib import Path
import secrets
from typing import Final

from aiohttp import web
from homeassistant.components import panel_custom
from homeassistant.components.http import HomeAssistantView, StaticPathConfig
from homeassistant.core import HomeAssistant
from homeassistant.helpers.typing import ConfigType

_LOGGER = logging.getLogger(__name__)

DOMAIN: Final = "haskp_spike"
WWW: Final = Path(__file__).parent / "www"
NONCE_PLACEHOLDER: Final = "__HASKP_NONCE__"


def frame_csp(nonce: str) -> str:
    """Content-Security-Policy for the frame (PLAN.md §4.7)."""
    return (
        "default-src 'none'; "
        f"script-src 'nonce-{nonce}' 'wasm-unsafe-eval'; "
        f"style-src 'nonce-{nonce}'; "
        "img-src data: blob:; font-src data:; worker-src blob:; "
        "connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; "
        "form-action 'none'"
    )


class SpikeFrameView(HomeAssistantView):
    """Serves frame.html; unauthenticated because the frame is public code."""

    url = "/haskp_spike/frame.html"
    name = "haskp_spike:frame"
    requires_auth = False

    def __init__(self, html: str) -> None:
        """Keep the built HTML in memory."""
        self._html = html

    async def get(self, request: web.Request) -> web.Response:
        """Return the frame with a per-response nonce."""
        nonce = secrets.token_urlsafe(18)
        return web.Response(
            text=self._html.replace(NONCE_PLACEHOLDER, nonce),
            content_type="text/html",
            headers={
                "Content-Security-Policy": frame_csp(nonce),
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Cache-Control": "no-store",
            },
        )


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the frame view and the spike panel."""
    frame_path = WWW / "frame.html"
    panel_path = WWW / "spike-panel.js"
    if not await hass.async_add_executor_job(frame_path.is_file):
        _LOGGER.error("Run `npm run build:spike` first: %s is missing", frame_path)
        return False

    html = await hass.async_add_executor_job(frame_path.read_text, "utf-8")
    hass.http.register_view(SpikeFrameView(html))
    await hass.http.async_register_static_paths(
        [StaticPathConfig("/haskp_spike/spike-panel.js", str(panel_path), False)]
    )
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path="haskp-spike",
        webcomponent_name="haskp-spike-panel",
        sidebar_title="KeyPass spike",
        sidebar_icon="mdi:flask-outline",
        module_url="/haskp_spike/spike-panel.js",
        require_admin=False,
        config={},
    )
    return True
