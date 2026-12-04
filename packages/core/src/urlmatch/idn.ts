/**
 * How a host name is shown to people (M7). An internationalized domain name
 * appears in Unicode only when that cannot pass for another name, close to
 * Chrome's address bar: each label is one script, or Latin with one of the
 * Chinese, Japanese or Korean script sets (UTS #39 "Highly Restrictive"), and
 * a Cyrillic or Greek label is not made only of letters that look Latin.
 * Anything else stays in its ASCII ("xn--") form, which is always safe.
 *
 * Only display changes: matching and storage keep the ASCII form.
 * Punycode decoding follows RFC 3492 §6.2.
 */

const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 0x80;
const MAX_INT = 0x7fffffff;
const ACE_PREFIX = 'xn--';

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2);
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - TMIN) * TMAX) >> 1) {
    d = Math.floor(d / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * d) / (d + SKEW));
}

function digitOf(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26;
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  return BASE;
}

/** RFC 3492 decoding of one label without its "xn--" prefix; null when invalid. */
export function decodePunycode(input: string): string | null {
  const output: number[] = [];
  const delimiter = input.lastIndexOf('-');
  let position = 0;
  if (delimiter > 0) {
    for (let index = 0; index < delimiter; index++) {
      const code = input.charCodeAt(index);
      if (code >= 0x80) return null;
      output.push(code);
    }
    position = delimiter + 1;
  }
  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;
  while (position < input.length) {
    const oldI = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (position >= input.length) return null;
      const digit = digitOf(input.charCodeAt(position++));
      if (digit >= BASE) return null;
      if (digit > Math.floor((MAX_INT - i) / w)) return null;
      i += digit * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (digit < t) break;
      if (w > Math.floor(MAX_INT / (BASE - t))) return null;
      w *= BASE - t;
    }
    const length = output.length + 1;
    bias = adapt(i - oldI, length, oldI === 0);
    if (Math.floor(i / length) > MAX_INT - n) return null;
    n += Math.floor(i / length);
    i %= length;
    if (n < 0x80 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    output.splice(i, 0, n);
    i++;
  }
  return String.fromCodePoint(...output);
}

// ---------------------------------------------------------------- scripts

/** Scripts used in domain names; letters of any other script stay in ASCII form. */
const SCRIPTS = [
  'Latin',
  'Greek',
  'Cyrillic',
  'Armenian',
  'Hebrew',
  'Arabic',
  'Thaana',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Thai',
  'Lao',
  'Tibetan',
  'Myanmar',
  'Georgian',
  'Hangul',
  'Ethiopic',
  'Khmer',
  'Mongolian',
  'Hiragana',
  'Katakana',
  'Bopomofo',
  'Han',
] as const;

const SCRIPT_TESTS = SCRIPTS.map(
  (script) => [script, new RegExp(`\\p{Script_Extensions=${script}}`, 'u')] as const,
);
/** UTS #39 §5.1: the writing systems that mix scripts. */
const AUGMENTED: Readonly<Record<string, readonly string[]>> = {
  Han: ['Jpan', 'Kore', 'Hanb'],
  Hiragana: ['Jpan'],
  Katakana: ['Jpan'],
  Hangul: ['Kore'],
  Bopomofo: ['Hanb'],
};
const SHARED = /^[\p{Script=Common}\p{Script=Inherited}]$/u;
const ALLOWED_CHARACTER = /^[\p{L}\p{M}\p{Nd}-]$/u;

/** Script set of one character; null = any script (digits, marks, hyphen). */
function scriptsOf(character: string): Set<string> | null {
  const set = new Set<string>();
  for (const [script, test] of SCRIPT_TESTS) {
    if (!test.test(character)) continue;
    set.add(script);
    for (const extra of AUGMENTED[script] ?? []) set.add(extra);
  }
  if (set.size === 0 && SHARED.test(character)) return null;
  return set;
}

function intersect(a: Set<string> | null, b: Set<string> | null): Set<string> | null {
  if (a === null) return b;
  if (b === null) return a;
  return new Set([...a].filter((script) => b.has(script)));
}

/** Scripts every character belongs to; null = no letters. */
function resolvedScripts(characters: string[]): Set<string> | null {
  let resolved: Set<string> | null = null;
  for (const character of characters) resolved = intersect(resolved, scriptsOf(character));
  return resolved;
}

const CJK = ['Jpan', 'Kore', 'Hanb'];
const LATIN = /^\p{Script=Latin}$/u;

/** One script, or Latin with Chinese, Japanese or Korean (Highly Restrictive). */
function isRestricted(label: string): boolean {
  const characters = [...label];
  if (!characters.every((character) => ALLOWED_CHARACTER.test(character))) return false;
  const all = resolvedScripts(characters);
  if (all === null || all.size > 0) return true;
  const others = characters.filter((character) => !LATIN.test(character));
  const rest = resolvedScripts(others);
  return rest !== null && CJK.some((script) => rest.has(script));
}

/**
 * Letters that look like Latin ones in a lowercase host name (after Chrome's
 * IDN spoof checker, abridged). A label made only of these, digits and
 * hyphens reads as a Latin name unless the top-level domain is that script.
 */
const CYRILLIC_LATIN_ALIKE = /^[асԁеһіјкӏорԛѕԝхуъьҽпгѵѡ0-9-]+$/u;
const GREEK_LATIN_ALIKE = /^[αικνορυχ0-9-]+$/u;
/** Latin letters that pass for ASCII letters or punctuation. */
const LATIN_TRICKS = /[ǃɑɡɩʀȷ]/u;

const SCRIPT_PRESENT = { Cyrillic: /\p{Script=Cyrillic}/u, Greek: /\p{Script=Greek}/u } as const;

function hasScript(label: string, script: keyof typeof SCRIPT_PRESENT): boolean {
  return SCRIPT_PRESENT[script].test(label);
}

/** A label that could be read as another, Latin name. */
function looksLatin(label: string, topLabel: string): boolean {
  if (LATIN_TRICKS.test(label)) return true;
  for (const [alike, script] of [
    [CYRILLIC_LATIN_ALIKE, 'Cyrillic'],
    [GREEK_LATIN_ALIKE, 'Greek'],
  ] as const) {
    if (alike.test(label) && hasScript(label, script)) return !hasScript(topLabel, script);
  }
  return false;
}

/**
 * Unicode form of an ASCII host name when it is safe to show, else the host
 * unchanged. Accepts `host` or `host:port`; IP addresses pass through.
 */
export function displayHost(host: string): string {
  const portMatch = /^(.*?)(:\d+)?$/.exec(host);
  const name = portMatch?.[1] ?? host;
  const port = portMatch?.[2] ?? '';
  if (!name.toLowerCase().includes(ACE_PREFIX) || name.startsWith('[')) return host;
  const labels = name.split('.');
  const decoded: string[] = [];
  for (const label of labels) {
    if (!label.toLowerCase().startsWith(ACE_PREFIX)) {
      decoded.push(label);
      continue;
    }
    const unicode = decodePunycode(label.slice(ACE_PREFIX.length));
    if (unicode === null) return host;
    decoded.push(unicode);
  }
  const unicodeName = decoded.join('.');
  // The browser must turn the Unicode name back into exactly this name: that
  // rules out unnormalized, mapped and disallowed characters (UTS #46).
  try {
    if (new URL(`http://${unicodeName}/`).hostname !== name.toLowerCase()) return host;
  } catch {
    return host;
  }
  const topLabel = decoded[decoded.length - 1] ?? '';
  for (const label of decoded) {
    if (label === '' || /^[\x20-\x7e]*$/.test(label)) continue;
    if (!isRestricted(label) || looksLatin(label, topLabel)) return host;
  }
  return unicodeName + port;
}
