"""Generate the brand and toolbar images: a house with a keyhole.

Pure standard library so it runs anywhere:

    python scripts/make_brand_icons.py

Writes into custom_components/ha_secure_keypass/brand/:
    icon.png (256), icon@2x.png (512), logo.png, logo@2x.png (the same tile)
and into packages/extension/public/icons/:
    icon-{16,32,48,128}.png   blue tile (vault open)
    gray-{16,32}.png          grey tile (locked, signed out, not set up)
    mono-{black,white}[-off]-{16,32}.png
                              one-colour glyphs for the monochrome toolbar
                              icon (M7); "-off" is the locked look

The shapes are drawn analytically and supersampled, so every size is sharp.
"""

from __future__ import annotations

from collections.abc import Callable
import math
from pathlib import Path
import struct
import zlib

ROOT = Path(__file__).resolve().parent.parent
BRAND = ROOT / "custom_components" / "ha_secure_keypass" / "brand"
EXTENSION_ICONS = ROOT / "packages" / "extension" / "public" / "icons"

RGB = tuple[int, int, int]
BLUE_TOP: RGB = (0x2F, 0x86, 0xF0)
BLUE_BOTTOM: RGB = (0x15, 0x55, 0xB5)
GRAY_TOP: RGB = (0x8E, 0x95, 0x9E)
GRAY_BOTTOM: RGB = (0x6A, 0x71, 0x7A)
WHITE: RGB = (0xFF, 0xFF, 0xFF)
BLACK: RGB = (0x1F, 0x1F, 0x1F)
OFF_ALPHA = 0.45
SUPERSAMPLE = 4

# A sample is (r, g, b, alpha 0..1) or None for transparent.
Sample = tuple[int, int, int, float] | None


# ---------------------------------------------------------------- shapes


def _in_rounded_rect(
    x: float, y: float, box: tuple[float, float, float, float], radius: float
) -> bool:
    left, top, right, bottom = box
    if not (left <= x <= right and top <= y <= bottom):
        return False
    cx = min(max(x, left + radius), right - radius)
    cy = min(max(y, top + radius), bottom - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius**2


def _in_polygon(x: float, y: float, points: list[tuple[float, float]]) -> bool:
    inside = False
    for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1], strict=True):
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


# The glyph fills the unit square: a roof over a body, a keyhole in the body.
ROOF = [(0.5, 0.04), (0.98, 0.47), (0.02, 0.47)]
BODY = (0.15, 0.40, 0.85, 0.96)
BODY_RADIUS = 0.07


def _in_house(x: float, y: float) -> bool:
    return _in_polygon(x, y, ROOF) or _in_rounded_rect(x, y, BODY, BODY_RADIUS)


def _in_keyhole(x: float, y: float) -> bool:
    if (x - 0.5) ** 2 + (y - 0.60) ** 2 <= 0.115**2:
        return True
    top, bottom = 0.62, 0.86
    if top <= y <= bottom:
        half_width = 0.045 + (y - top) / (bottom - top) * 0.04
        return abs(x - 0.5) <= half_width
    return False


def _in_glyph(x: float, y: float) -> bool:
    return _in_house(x, y) and not _in_keyhole(x, y)


# ------------------------------------------------------------- pictures


def _mix(a: RGB, b: RGB, t: float) -> RGB:
    return tuple(round(p + (q - p) * t) for p, q in zip(a, b, strict=True))  # type: ignore[return-value]


def tile(top: RGB, bottom: RGB) -> Callable[[float, float], Sample]:
    """The glyph in white on a rounded square with a vertical gradient."""
    scale, centre_y = 0.64, 0.53

    def sample(x: float, y: float) -> Sample:
        if not _in_rounded_rect(x, y, (0.0, 0.0, 1.0, 1.0), 0.22):
            return None
        gx = (x - 0.5) / scale + 0.5
        gy = (y - centre_y) / scale + 0.5
        if _in_glyph(gx, gy):
            return (*WHITE, 1.0)
        return (*_mix(top, bottom, y), 1.0)

    return sample


def glyph(colour: RGB, alpha: float = 1.0) -> Callable[[float, float], Sample]:
    """The glyph alone, for the monochrome toolbar icon."""

    def sample(x: float, y: float) -> Sample:
        return (*colour, alpha) if _in_glyph(x, y) else None

    return sample


def render(picture: Callable[[float, float], Sample], size: int) -> bytes:
    """8-bit RGBA PNG; colour is averaged with alpha weights per pixel."""
    rows = bytearray()
    count = SUPERSAMPLE**2
    for py in range(size):
        rows.append(0)  # filter type: none
        for px in range(size):
            red = green = blue = weight = 0.0
            for sy in range(SUPERSAMPLE):
                for sx in range(SUPERSAMPLE):
                    value = picture(
                        (px + (sx + 0.5) / SUPERSAMPLE) / size,
                        (py + (sy + 0.5) / SUPERSAMPLE) / size,
                    )
                    if value is None:
                        continue
                    r, g, b, a = value
                    red, green, blue, weight = (
                        red + r * a,
                        green + g * a,
                        blue + b * a,
                        weight + a,
                    )
            if weight == 0:
                rows.extend((0, 0, 0, 0))
                continue
            rows.extend(
                (
                    round(red / weight),
                    round(green / weight),
                    round(blue / weight),
                    round(255 * weight / count),
                )
            )

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(bytes(rows), 9))
        + chunk(b"IEND", b"")
    )


def main() -> None:
    BRAND.mkdir(parents=True, exist_ok=True)
    blue = tile(BLUE_TOP, BLUE_BOTTOM)
    for name, size in (("icon.png", 256), ("icon@2x.png", 512)):
        data = render(blue, size)
        (BRAND / name).write_bytes(data)
        (BRAND / name.replace("icon", "logo")).write_bytes(data)
        print(f"{name}: {size}x{size}, {math.ceil(len(data) / 1024)} KiB")

    EXTENSION_ICONS.mkdir(parents=True, exist_ok=True)
    pictures: list[tuple[str, Callable[[float, float], Sample], tuple[int, ...]]] = [
        ("icon", blue, (16, 32, 48, 128)),
        ("gray", tile(GRAY_TOP, GRAY_BOTTOM), (16, 32)),
        ("mono-black", glyph(BLACK), (16, 32)),
        ("mono-black-off", glyph(BLACK, OFF_ALPHA), (16, 32)),
        ("mono-white", glyph(WHITE), (16, 32)),
        ("mono-white-off", glyph(WHITE, OFF_ALPHA), (16, 32)),
    ]
    for prefix, picture, sizes in pictures:
        for size in sizes:
            (EXTENSION_ICONS / f"{prefix}-{size}.png").write_bytes(
                render(picture, size)
            )
    print(f"extension icons: {EXTENSION_ICONS}")


if __name__ == "__main__":
    main()
