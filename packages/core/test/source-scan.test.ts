/**
 * Invariants I5, I6, I7 and I9 enforced on the source tree (instead of ESLint,
 * see PLAN.md appendix C): no HTML sinks, no dynamic code, no sandbox
 * escape, no console logging, and no home-made cryptography (WebCrypto with
 * a short list of standard algorithms, kdbxweb and hash-wasm only;
 * randomness from `crypto.getRandomValues`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers';

const SOURCE_DIRS = [
  'packages/core/src',
  'packages/frame/src',
  'packages/shell/src',
  'packages/extension/src',
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|html|css)$/.test(name)) out.push(path);
  }
  return out;
}

/** Strips comments so documentation may mention the forbidden names. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const FORBIDDEN: [RegExp, string][] = [
  [/\.innerHTML\b/, 'innerHTML (I9)'],
  [/\.outerHTML\b/, 'outerHTML (I9)'],
  [/insertAdjacentHTML/, 'insertAdjacentHTML (I9)'],
  [/document\.write/, 'document.write (I9)'],
  [/\bunsafeHTML\b|\bunsafeSVG\b|\bunsafeStatic\b/, 'lit unsafe directives (I9)'],
  [/\beval\s*\(/, 'eval (I5)'],
  [/\bnew\s+Function\s*\(/, 'Function constructor (I5)'],
  [/set(Timeout|Interval)\s*\(\s*['"`]/, 'string timers (I5)'],
  [/allow-same-origin/, 'allow-same-origin on the frame (D3)'],
  [/\bMath\.random\s*\(/, 'Math.random: use crypto.getRandomValues (I7)'],
  // Shipped code never logs: a console line can carry a secret into a bug report.
  [/\bconsole\.(log|info|warn|error|debug|trace|dir|dirxml|table)\s*\(/, 'console logging (I6)'],
  [
    /https?:\/\/(?!localhost|127\.0\.0\.1|example\.com|\*)[a-z0-9.-]+\.[a-z]{2,}\/[^\s'"`]*\.(js|mjs|css|wasm)\b/i,
    'remote code (I5)',
  ],
];

describe('source scan', () => {
  const files = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(REPO_ROOT, dir)));

  it('finds the sources', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  for (const [pattern, label] of FORBIDDEN) {
    it(`has no ${label}`, () => {
      const hits = files.filter((file) => pattern.test(code(readFileSync(file, 'utf8'))));
      expect(hits.map((file) => relative(REPO_ROOT, file))).toEqual([]);
    });
  }

  // I7: every WebCrypto call is in a reviewed file and uses a standard algorithm.
  // A new place that encrypts, derives or hashes extends this list on purpose.
  const WEBCRYPTO_FILES = new Map([
    ['packages/core/src/quickunlock/index.ts', 'quick unlock bundles: HKDF + AES-GCM'],
    ['packages/core/src/totp/index.ts', 'RFC 6238: HMAC-SHA-1/256/512'],
    ['packages/core/src/io/bitwarden.ts', 'Bitwarden import: PBKDF2, HKDF, AES-CBC + HMAC'],
    ['packages/core/src/reports/hibp.ts', 'HIBP k-anonymity: SHA-1'],
    ['packages/core/src/passkeys/bytes.ts', 'passkeys: SHA-256 of the RP ID and client data'],
    ['packages/core/src/passkeys/keys.ts', 'passkeys: ECDSA P-256, RSASSA-PKCS1-v1_5, Ed25519'],
    [
      'packages/core/src/sharing/hpke.ts',
      'shared vaults: HPKE (RFC 9180) from X25519, HMAC, AES-GCM',
    ],
    ['packages/core/src/sharing/index.ts', 'shared vaults: SHA-256 key ids and fingerprints'],
    ['packages/extension/src/shared/oauth.ts', 'OAuth PKCE: SHA-256'],
    ['packages/shell/src/frame-host.ts', 'upload checksum: SHA-256'],
  ]);
  const ALGORITHMS = new Set([
    'AES-GCM',
    'ECDSA',
    'Ed25519',
    'X25519',
    'RSASSA-PKCS1-v1_5',
    'AES-CBC',
    'HKDF',
    'HMAC',
    'PBKDF2',
    'SHA-1',
    'SHA-256',
    'SHA-512',
  ]);

  it('uses WebCrypto only in reviewed files (I7)', () => {
    const users = files
      .filter((file) => /\bsubtle\s*\./.test(code(readFileSync(file, 'utf8'))))
      .map((file) => relative(REPO_ROOT, file).replaceAll('\\', '/'))
      .sort();
    expect(users).toEqual([...WEBCRYPTO_FILES.keys()].sort());
  });

  it('names only standard WebCrypto algorithms (I7)', () => {
    const seen = new Set<string>();
    for (const path of WEBCRYPTO_FILES.keys()) {
      const text = code(readFileSync(join(REPO_ROOT, path), 'utf8'));
      const named = [...text.matchAll(/(?:name|hash):\s*'([A-Z0-9-]+)'/g)].map((m) => m[1]!);
      for (const algorithm of named) {
        expect(ALGORITHMS, `${path}: ${algorithm}`).toContain(algorithm);
        seen.add(algorithm);
      }
    }
    // The scan reads the files it should: the core algorithms are all found.
    for (const algorithm of ['AES-GCM', 'HKDF', 'HMAC', 'SHA-256'])
      expect(seen).toContain(algorithm);
  });

  it('imports cryptography only from WebCrypto, kdbxweb and hash-wasm (I7)', () => {
    const CRYPTO_PACKAGES =
      /from\s+['"](crypto-js|node-forge|tweetnacl|libsodium[^'"]*|sjcl|@noble\/[^'"]+|@stablelib\/[^'"]+|argon2[^'"]*|bcrypt[^'"]*|scrypt[^'"]*|node:crypto|crypto)['"]/;
    const hits = files.filter((file) => CRYPTO_PACKAGES.test(readFileSync(file, 'utf8')));
    expect(hits.map((file) => relative(REPO_ROOT, file))).toEqual([]);
  });

  it('renders frame templates only through Lit bindings', () => {
    const frameFiles = files.filter((file) => file.includes(join('packages', 'frame', 'src')));
    for (const file of frameFiles) {
      const text = code(readFileSync(file, 'utf8'));
      // Inline style attributes are blocked by the frame CSP; use classes/CSSOM.
      expect(text, relative(REPO_ROOT, file)).not.toMatch(/\sstyle=\$?\{?["'`]/);
      // Without allow-forms the sandbox never fires "submit"; use onEnter + click.
      expect(text, relative(REPO_ROOT, file)).not.toMatch(/@submit=|type="submit"/);
    }
  });

  // An unclosed block makes the browser read the rules after it as nested
  // rules, which match nothing (the card editor's paragraphs, HACS review).
  it('closes every block of CSS kept in a template string', () => {
    const blocks = (text: string): string[] =>
      [...text.matchAll(/(?:\bcss|\b[A-Z][A-Z0-9_]*STYLES?\s*=\s*)`([^`]*)`/g)].map(
        (match) => match[1] ?? '',
      );
    const balanced = (css: string): boolean => {
      let depth = 0;
      for (const char of css.replace(/\$\{[^}]*\}/g, '')) {
        if (char === '{') depth += 1;
        else if (char === '}' && --depth < 0) return false;
      }
      return depth === 0;
    };
    const found = files.flatMap((file) =>
      blocks(code(readFileSync(file, 'utf8'))).map((css) => ({ file, css })),
    );
    expect(found.length).toBeGreaterThan(5);
    const open = found.filter(({ css }) => !balanced(css));
    expect(open.map(({ file }) => relative(REPO_ROOT, file))).toEqual([]);
  });
});
