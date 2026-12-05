/**
 * Passkey page scripts (M8): `passkeys-page.js` (runs in the page's own
 * world) and `passkeys-relay.js` (a content script), each one classic script
 * with no imports at run time, added to dist/ after the main build. A library
 * build has one entry, so this runs twice: `--mode page` and `--mode relay`.
 * Same I5 check on the output as the other builds.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { FORBIDDEN_CODE, outDir } from './vite.config.ts';

const SCRIPTS = {
  page: { entry: 'src/passkeys/page.ts', file: 'passkeys-page.js', name: 'haskpPasskeysPage' },
  relay: { entry: 'src/passkeys/relay.ts', file: 'passkeys-relay.js', name: 'haskpPasskeysRelay' },
} as const;

function checkOutput(file: string): Plugin {
  return {
    name: 'haskp-passkeys-check',
    apply: 'build',
    closeBundle() {
      const code = readFileSync(resolve(outDir, file), 'utf8');
      for (const [pattern, label] of FORBIDDEN_CODE) {
        if (pattern.test(code)) throw new Error(`${label} in ${file} (invariant I5)`);
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const script = SCRIPTS[mode as keyof typeof SCRIPTS];
  if (!script) throw new Error(`vite.passkeys.config.ts: --mode page or --mode relay, not ${mode}`);
  return {
    publicDir: false,
    build: {
      outDir,
      emptyOutDir: false,
      target: 'es2022',
      reportCompressedSize: false,
      minify: true,
      lib: {
        entry: resolve(import.meta.dirname, script.entry),
        formats: ['iife'],
        name: script.name,
        fileName: () => script.file,
      },
    },
    plugins: [checkOutput(script.file)],
  };
});
