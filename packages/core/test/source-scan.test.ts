/**
 * Invariants I5 and I9 enforced on the source tree (instead of ESLint, see
 * PLAN.md appendix C): no HTML sinks, no dynamic code, no sandbox escape.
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
});
