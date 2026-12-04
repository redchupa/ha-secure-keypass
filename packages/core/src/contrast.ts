/**
 * WCAG 2.2 colour contrast (M7 accessibility).
 *
 * The panel frame follows the user's Home Assistant theme, and many themes
 * (the default one too: white on #03a9f4 is 2.6:1) put text on colours that
 * are too light or too dark to read. The frame keeps each theme colour's hue
 * and moves it toward black or white until text reaches the WCAG AA ratio.
 * Tests use the same functions to check the extension's fixed palette.
 */

/** sRGB channels 0–255 and alpha 0–1. */
export interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** WCAG AA: normal text, and large text or user interface components. */
export const AA_TEXT = 4.5;
export const AA_LARGE = 3;

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  transparent: '#00000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  orange: '#ffa500',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
};

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

function channel(text: string, scale: number): number | null {
  const value = text.endsWith('%')
    ? (Number.parseFloat(text) / 100) * scale
    : Number.parseFloat(text);
  return Number.isFinite(value) ? clamp(value, 0, scale) : null;
}

function alpha(text: string | undefined): number | null {
  if (text === undefined) return 1;
  const value = text.endsWith('%') ? Number.parseFloat(text) / 100 : Number.parseFloat(text);
  return Number.isFinite(value) ? clamp(value, 0, 1) : null;
}

/** "rgb(1, 2, 3)", "rgb(1 2 3 / 50%)", "hsla(…)": the numbers and the alpha. */
function functionArgs(text: string): string[] | null {
  const match = /^(?:rgba?|hsla?)\(([^)]*)\)$/i.exec(text);
  if (!match) return null;
  const inner = match[1]!.trim();
  const [main, slashAlpha] = inner.split('/').map((part) => part.trim());
  const parts = main!.split(/[\s,]+/).filter(Boolean);
  if (slashAlpha !== undefined) parts.push(slashAlpha);
  return parts;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const convert = (t: number): number => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [convert(hue + 1 / 3) * 255, convert(hue) * 255, convert(hue - 1 / 3) * 255];
}

/**
 * Parses the colour syntaxes a theme variable can hold (hex, rgb(a), hsl(a),
 * a few names). Anything else (`color-mix()`, unknown names) gives null and
 * the caller keeps its default.
 */
export function parseColor(value: string): Rgb | null {
  const text = value.trim().toLowerCase();
  const named = NAMED[text];
  if (named) return parseColor(named);
  const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) {
      const [r, g, b, a] = [...hex].map((digit) => Number.parseInt(digit + digit, 16));
      return { r: r!, g: g!, b: b!, a: a === undefined ? 1 : a / 255 };
    }
    if (hex.length === 6 || hex.length === 8) {
      const pair = (index: number): number => Number.parseInt(hex.slice(index, index + 2), 16);
      return { r: pair(0), g: pair(2), b: pair(4), a: hex.length === 8 ? pair(6) / 255 : 1 };
    }
    return null;
  }
  const args = functionArgs(text);
  if (!args || args.length < 3 || args.length > 4) return null;
  const a = alpha(args[3]);
  if (a === null) return null;
  if (text.startsWith('rgb')) {
    const [r, g, b] = args.slice(0, 3).map((part) => channel(part, 255));
    if (r == null || g == null || b == null) return null;
    return { r, g, b, a };
  }
  const h = Number.parseFloat(args[0]!);
  const s = channel(args[1]!.endsWith('%') ? args[1]! : `${args[1]}%`, 1);
  const l = channel(args[2]!.endsWith('%') ? args[2]! : `${args[2]}%`, 1);
  if (!Number.isFinite(h) || s == null || l == null) return null;
  const [r, g, b] = hslToRgb(h, s, l);
  return { r, g, b, a };
}

/** `#rrggbb` (alpha dropped: composite first). */
export function toHex(color: Rgb): string {
  const part = (value: number): string =>
    Math.round(clamp(value, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

/** `top` drawn over `bottom` (source-over). */
export function composite(top: Rgb, bottom: Rgb): Rgb {
  const a = top.a + bottom.a * (1 - top.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mixChannel = (t: number, b: number): number => (t * top.a + b * bottom.a * (1 - top.a)) / a;
  return {
    r: mixChannel(top.r, bottom.r),
    g: mixChannel(top.g, bottom.g),
    b: mixChannel(top.b, bottom.b),
    a,
  };
}

/** WCAG relative luminance. */
export function luminance(color: Rgb): number {
  const linear = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** WCAG contrast ratio, 1–21. Alpha is ignored: composite first. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** `amount` (0–1) of `to` mixed into `from`, per sRGB channel. */
export function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = clamp(amount, 0, 1);
  return {
    r: from.r + (to.r - from.r) * t,
    g: from.g + (to.g - from.g) * t,
    b: from.b + (to.b - from.b) * t,
    a: from.a + (to.a - from.a) * t,
  };
}

const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };

/** Whole channel values, opaque: what `toHex` writes, so ratios hold after it. */
export function opaqueRounded(color: Rgb): Rgb {
  const channel = (value: number): number => Math.round(clamp(value, 0, 255));
  return { r: channel(color.r), g: channel(color.g), b: channel(color.b), a: 1 };
}

function towards(color: Rgb, target: Rgb, against: Rgb, minimum: number): Rgb | null {
  if (contrastRatio(target, against) < minimum) return null;
  // Only passing steps move `high`, so the colour returned passes, rounded.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (contrastRatio(opaqueRounded(mix(color, target, middle)), against) >= minimum) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return opaqueRounded(mix(color, target, high));
}

/**
 * The colour itself when it already has `minimum` contrast with `against`;
 * otherwise the least change toward black or white that reaches it (first
 * the direction away from `against`). When neither can, the endpoint with
 * the higher ratio. Opaque colours only (composite first); the result has
 * whole channel values.
 */
export function ensureContrast(color: Rgb, against: Rgb, minimum: number): Rgb {
  const opaque = opaqueRounded(color);
  if (contrastRatio(opaque, against) >= minimum) return opaque;
  const lighter = luminance(opaque) >= luminance(against);
  const first = lighter ? WHITE : BLACK;
  const second = lighter ? BLACK : WHITE;
  const result =
    towards(opaque, first, against, minimum) ?? towards(opaque, second, against, minimum);
  if (result) return result;
  return contrastRatio(BLACK, against) >= contrastRatio(WHITE, against) ? BLACK : WHITE;
}
