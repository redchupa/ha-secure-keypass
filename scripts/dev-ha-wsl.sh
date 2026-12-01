#!/usr/bin/env bash
# Run a throwaway Home Assistant for development without Docker (Linux / WSL2).
#
#   scripts/dev-ha-wsl.sh            # set up (first run) and start HA on :8123
#
# Environment:
#   HASKP_HA_VERSION   Home Assistant version (default 2026.11.3)
#   HASKP_DEV_HOME     where the venv and config live (default ~/haskp-dev)
#
# The config folder lives on the Linux filesystem; the integration is
# symlinked from this checkout, so edits apply on restart. Build the frontend
# first on Windows (`npm run build`). From Windows, open
# http://localhost:8123 (WSL2 forwards localhost).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${HASKP_HA_VERSION:-2026.11.3}"
DEV_HOME="${HASKP_DEV_HOME:-$HOME/haskp-dev}"
VENV="$DEV_HOME/venv-$VERSION"
CONFIG="$DEV_HOME/config"

command -v uv >/dev/null || { echo "uv is required: https://docs.astral.sh/uv/"; exit 1; }

if [ ! -x "$VENV/bin/hass" ]; then
  uv venv --python 3.14 "$VENV"
  uv pip install --python "$VENV/bin/python" "homeassistant==$VERSION"
fi

mkdir -p "$CONFIG/custom_components"
[ -f "$CONFIG/configuration.yaml" ] || cp "$REPO/dev/configuration.example.yaml" "$CONFIG/configuration.yaml"
ln -sfn "$REPO/custom_components/ha_secure_keypass" "$CONFIG/custom_components/ha_secure_keypass"
# The M0 spike helper was retired in M1; drop a stale link if present.
rm -f "$CONFIG/custom_components/haskp_spike"

exec "$VENV/bin/hass" --config "$CONFIG"
