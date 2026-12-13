/**
 * Site avatars (M11): a letter on a colour, both made from the entry's
 * address (or its title), without any network request. The same site gets
 * the same colour everywhere: the panel, the card and the extension popup.
 * The letter is readable on the colour (WCAG AA, 4.5:1).
 */
import { AA_TEXT, contrastRatio, ensureContrast, toHex, type Rgb } from '../contrast';
import { baseDomain, parseUserInput } from '../urlmatch/index';

export interface Avatar {
  /** One letter (or digit) in upper case; '' when there is nothing to show. */
  letter: string;
  background: string;
  foreground: string;
}

const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };

/** FNV-1a: a small, stable hash; not for anything secret. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const a = saturation * Math.min(lightness, 1 - lightness);
  const f = (n: number): number => {
    const k = (n + hue / 30) % 12;
    return 255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return { r: f(0), g: f(8), b: f(4), a: 1 };
}

/** The site part people recognise: `shop` for `https://shop.example.co.uk/x` is `example`. */
export function siteKey(url: string, title = ''): string {
  const parsed = url.trim() ? parseUserInput(url.trim()) : null;
  if (parsed?.hostname) {
    const domain = baseDomain(parsed.hostname);
    return domain.replace(/^www\./, '');
  }
  return title.trim().toLowerCase();
}

/** A readable name from an address: `https://shop.example.com` → `Example`. */
export function siteTitle(url: string): string {
  const key = siteKey(url);
  if (!key) return '';
  const label = key.split('.')[0] ?? key;
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
}

function firstLetter(text: string): string {
  for (const char of text) {
    if (/[\p{L}\p{N}]/u.test(char)) return char.toLocaleUpperCase();
  }
  return '';
}

export function siteAvatar(url: string, title = ''): Avatar {
  const key = siteKey(url, title);
  const letter = firstLetter(title.trim() || key);
  const hue = hash(key || title) % 360;
  const color = ensureContrast(hslToRgb(hue, 0.58, 0.44), WHITE, AA_TEXT);
  const background = toHex(color);
  // The letter is white unless black reads better (it never does after the step above).
  const foreground = contrastRatio(WHITE, color) >= AA_TEXT ? '#ffffff' : '#000000';
  return { letter, background, foreground };
}
