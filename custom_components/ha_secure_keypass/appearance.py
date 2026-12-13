"""Checks for the panel's appearance settings (M11).

None of this is secret, but users share themes with each other, so the
server holds every saved theme to the same rules as the panel
(packages/core/src/theme): fifteen `#rrggbb` colours, a plain name, and the
WCAG AA contrast that the built-in themes meet.
"""

from __future__ import annotations

import re
from typing import Any

import voluptuous as vol

TOKEN_NAMES = (
    "bg",
    "surface",
    "surface2",
    "text",
    "muted",
    "outline",
    "accent",
    "onAccent",
    "accent2",
    "danger",
    "warning",
    "success",
    "heroFrom",
    "heroTo",
    "onHero",
)
HEX_COLOR = r"^#[0-9a-f]{6}$"
CUSTOM_ID = r"^[a-z0-9]{1,16}$"
CUSTOM_REF = r"^custom:[a-z0-9]{1,16}$"
CUSTOM_THEME_MAX = 10
CUSTOM_NAME_MAX = 40
AA_TEXT = 4.5
AA_LARGE = 3.0
TEXT_TOKENS = ("text", "muted", "accent", "danger", "warning", "success")
SURFACES = ("bg", "surface", "surface2")
SIDEBAR_SECTIONS = ("quick", "groups", "types", "tags", "searches", "bin")
# Control characters and bidirectional overrides have no place in a name.
# sRGB to linear light (WCAG 2 relative luminance).
SRGB_LINEAR_LIMIT = 0.04045
_BAD_NAME = re.compile("[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]")


def _luminance(hex_color: str) -> float:
    def linear(part: str) -> float:
        c = int(part, 16) / 255
        return c / 12.92 if c <= SRGB_LINEAR_LIMIT else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = hex_color[1:3], hex_color[3:5], hex_color[5:7]
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)


def contrast_ratio(a: str, b: str) -> float:
    """WCAG contrast ratio of two `#rrggbb` colours."""
    light, dark = sorted((_luminance(a), _luminance(b)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


def unreadable_pairs(tokens: dict[str, str]) -> list[tuple[str, str]]:
    """Token pairs below their minimum (`checkTokens` in the panel)."""
    needs = [(token, surface, AA_TEXT) for token in TEXT_TOKENS for surface in SURFACES]
    needs += [("outline", surface, AA_LARGE) for surface in SURFACES]
    needs += [
        ("onAccent", "accent", AA_TEXT),
        ("onHero", "heroFrom", AA_TEXT),
        ("onHero", "heroTo", AA_TEXT),
    ]
    return [
        (token, against)
        for token, against, minimum in needs
        if contrast_ratio(tokens[token], tokens[against]) < minimum
    ]


def _theme_name(value: Any) -> str:
    if (
        not isinstance(value, str)
        or value != value.strip()
        or not 1 <= len(value) <= CUSTOM_NAME_MAX
        or _BAD_NAME.search(value)
    ):
        raise vol.Invalid("bad theme name")
    return value


def _readable(theme: dict[str, Any]) -> dict[str, Any]:
    if unreadable_pairs(theme["tokens"]):
        raise vol.Invalid("theme text would be hard to read")
    return theme


def _unique_ids(themes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len({theme["id"] for theme in themes}) != len(themes):
        raise vol.Invalid("duplicate theme id")
    return themes


def _sections(value: list[str]) -> list[str]:
    if "groups" not in value:
        raise vol.Invalid("groups always show")
    return value


COLOR = vol.All(str, vol.Match(HEX_COLOR))

CUSTOM_THEME_SCHEMA = vol.All(
    vol.Schema(
        {
            vol.Required("id"): vol.All(str, vol.Match(CUSTOM_ID)),
            vol.Required("name"): _theme_name,
            vol.Required("dark"): vol.All(bool),
            vol.Required("tokens"): vol.Schema(
                {vol.Required(name): COLOR for name in TOKEN_NAMES}
            ),
        }
    ),
    _readable,
)

CUSTOM_THEMES = vol.All(
    [CUSTOM_THEME_SCHEMA], vol.Length(max=CUSTOM_THEME_MAX), _unique_ids
)

SIDEBAR = vol.All(
    [vol.In(SIDEBAR_SECTIONS)],
    vol.Length(min=1, max=len(SIDEBAR_SECTIONS)),
    vol.Unique(),
    _sections,
)
