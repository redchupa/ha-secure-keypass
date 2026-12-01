"""Generate the temporary brand images (a keyhole on a rounded blue square).

Pure standard library so it runs anywhere:

    python scripts/make_brand_icons.py

Writes icon.png (256), icon@2x.png (512), logo.png and logo@2x.png into
custom_components/ha_secure_keypass/brand/, and the extension's toolbar icons
(colour = unlocked, grey = locked or not connected) into
packages/extension/public/icons/. Replace with real artwork in M7.
"""

from __future__ import annotations

import math
from pathlib import Path
import struct
import zlib

OUT = (
    Path(__file__).resolve().parent.parent
    / "custom_components"
    / "ha_secure_keypass"
    / "brand"
)
EXTENSION_ICONS = (
    Path(__file__).resolve().parent.parent
    / "packages"
    / "extension"
    / "public"
    / "icons"
)
BACKGROUND = (0x1E, 0x6F, 0xD9)  # blue
GRAY = (0x80, 0x87, 0x90)
FOREGROUND = (0xFF, 0xFF, 0xFF)
SUPERSAMPLE = 3


def _in_rounded_square(x: float, y: float) -> bool:
    margin, radius = 0.04, 0.20
    lo, hi = margin, 1 - margin
    if not (lo <= x <= hi and lo <= y <= hi):
        return False
    cx = min(max(x, lo + radius), hi - radius)
    cy = min(max(y, lo + radius), hi - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius**2


def _in_keyhole(x: float, y: float) -> bool:
    if (x - 0.5) ** 2 + (y - 0.40) ** 2 <= 0.135**2:
        return True
    top, bottom = 0.44, 0.76
    if top <= y <= bottom:
        half_width = 0.055 + (y - top) / (bottom - top) * 0.045
        return abs(x - 0.5) <= half_width
    return False


def _pixel(
    px: int, py: int, size: int, background: tuple[int, int, int] = BACKGROUND
) -> tuple[int, int, int, int]:
    coverage = keyhole = 0
    for sy in range(SUPERSAMPLE):
        for sx in range(SUPERSAMPLE):
            x = (px + (sx + 0.5) / SUPERSAMPLE) / size
            y = (py + (sy + 0.5) / SUPERSAMPLE) / size
            if _in_rounded_square(x, y):
                coverage += 1
                keyhole += _in_keyhole(x, y)
    if coverage == 0:
        return (0, 0, 0, 0)
    mix = keyhole / coverage
    rgb = [
        round(b + (f - b) * mix) for b, f in zip(background, FOREGROUND, strict=True)
    ]
    return (*rgb, round(255 * coverage / SUPERSAMPLE**2))


def _png(size: int, background: tuple[int, int, int] = BACKGROUND) -> bytes:
    rows = bytearray()
    for py in range(size):
        rows.append(0)  # filter type: none
        for px in range(size):
            rows.extend(_pixel(px, py, size, background))

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(bytes(rows), 9))
        + chunk(b"IEND", b"")
    )


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size in (("icon.png", 256), ("icon@2x.png", 512)):
        data = _png(size)
        (OUT / name).write_bytes(data)
        (OUT / name.replace("icon", "logo")).write_bytes(data)
        print(f"{name}: {size}x{size}, {math.ceil(len(data) / 1024)} KiB")
    EXTENSION_ICONS.mkdir(parents=True, exist_ok=True)
    for prefix, background, sizes in (
        ("icon", BACKGROUND, (16, 32, 48, 128)),
        ("gray", GRAY, (16, 32)),
    ):
        for size in sizes:
            (EXTENSION_ICONS / f"{prefix}-{size}.png").write_bytes(
                _png(size, background)
            )
    print(f"extension icons: {EXTENSION_ICONS}")


if __name__ == "__main__":
    main()
