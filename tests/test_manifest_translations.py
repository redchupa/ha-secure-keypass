"""Static checks on the manifest and the backend translation files."""

from __future__ import annotations

import json
from pathlib import Path
import re
from typing import Any

import pytest

COMPONENT = (
    Path(__file__).resolve().parent.parent / "custom_components" / "ha_secure_keypass"
)
PLACEHOLDER = re.compile(r"\{(\w+)\}")
# Every UI language must be complete (PLAN.md §4.11, A-7). HA has no
# region fallback for integration strings, so Brazilian Portuguese ("pt-BR")
# gets a copy of the Portuguese file.
REQUIRED_LANGUAGES = ("en", "ko", "de", "es", "fr", "it", "ja", "nl", "pt", "zh-Hans")
ALIASES = {"pt-BR": "pt"}


def _load(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _flatten(tree: dict[str, Any], prefix: str = "") -> dict[str, str]:
    flat: dict[str, str] = {}
    for key, value in tree.items():
        path = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            flat.update(_flatten(value, path))
        else:
            flat[path] = value
    return flat


def test_manifest_has_no_runtime_requirements() -> None:
    """D8: the server side ships with zero third-party Python packages."""
    manifest = _load(COMPONENT / "manifest.json")
    assert manifest["requirements"] == []
    assert manifest["domain"] == "ha_secure_keypass"
    assert manifest["single_config_entry"] is True
    assert list(manifest)[:2] == ["domain", "name"]
    assert list(manifest)[2:] == sorted(list(manifest)[2:])


def test_english_translation_matches_strings() -> None:
    """translations/en.json is what custom integrations load at runtime."""
    assert _load(COMPONENT / "translations" / "en.json") == _load(
        COMPONENT / "strings.json"
    )


@pytest.mark.parametrize("language", REQUIRED_LANGUAGES)
def test_required_languages_are_complete(language: str) -> None:
    """Same keys, same placeholders and no empty values as strings.json."""
    source = _flatten(_load(COMPONENT / "strings.json"))
    target = _flatten(_load(COMPONENT / "translations" / f"{language}.json"))
    assert set(target) == set(source)
    for key, text in source.items():
        assert target[key].strip(), key
        assert set(PLACEHOLDER.findall(target[key])) == set(
            PLACEHOLDER.findall(text)
        ), key
        assert "://" not in target[key], f"hassfest rejects URLs in {key}"


def test_translation_files_are_the_ui_languages() -> None:
    """One file per UI language plus the aliases, nothing else."""
    files = sorted(path.stem for path in (COMPONENT / "translations").glob("*.json"))
    assert files == sorted([*REQUIRED_LANGUAGES, *ALIASES])


@pytest.mark.parametrize(("alias", "language"), sorted(ALIASES.items()))
def test_aliases_copy_their_language(alias: str, language: str) -> None:
    translations = COMPONENT / "translations"
    assert _load(translations / f"{alias}.json") == _load(
        translations / f"{language}.json"
    )


@pytest.mark.parametrize(
    "language", [code for code in REQUIRED_LANGUAGES if code != "en"]
)
def test_languages_are_translated(language: str) -> None:
    """A catalog that is mostly English was copied, not translated."""
    source = _flatten(_load(COMPONENT / "strings.json"))
    target = _flatten(_load(COMPONENT / "translations" / f"{language}.json"))
    same = [key for key, text in source.items() if target.get(key) == text]
    assert len(same) / len(source) < 0.15, same
