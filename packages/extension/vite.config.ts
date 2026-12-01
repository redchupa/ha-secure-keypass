/**
 * MV3 build: one ES module service worker (background.js), three extension
 * pages (popup, options, offscreen), icons, the manifest and `_locales`
 * (generated from locales/ for the manifest name and description only).
 * Everything is bundled; nothing is fetched at run time (invariant I5).
 *
 * HASKP_EXT_TEST_HOSTS=origin/*,... makes a TEST build for Playwright: the
 * listed host permissions are granted up front (no permission prompt) and the
 * popup accepts `?tab=<id>`. Release builds never contain either.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { browserAliases, forbiddenBundleMarkers } from '../core/build/browser-aliases.mjs';

const root = resolve(import.meta.dirname, 'src');
const repo = resolve(import.meta.dirname, '../..');
// Test builds go to a separate folder so dist/ always holds a clean build.
const outDir = resolve(import.meta.dirname, process.env.HASKP_EXT_OUT_DIR ?? 'dist');
const testHosts = process.env.HASKP_EXT_TEST_HOSTS?.split(',').filter(Boolean) ?? [];
const isTestBuild = testHosts.length > 0;

/** Dynamic code must never reach the bundle (I5); checked on the built files. */
const FORBIDDEN_CODE: [RegExp, string][] = [
  [/\beval\s*\(/, 'eval('],
  [/\bnew\s+Function\s*\(/, 'new Function('],
  [/\bimportScripts\s*\(/, 'importScripts('],
  [/https?:\/\/[^\s'"`]+\.(m?js|wasm)\b/, 'remote script URL'],
];

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? jsFiles(resolve(dir, entry.name))
      : entry.name.endsWith('.js')
        ? [resolve(dir, entry.name)]
        : [],
  );
}

function manifest(): Plugin {
  return {
    name: 'haskp-manifest',
    apply: 'build',
    closeBundle() {
      const source = JSON.parse(
        readFileSync(resolve(import.meta.dirname, 'manifest.json'), 'utf8'),
      );
      if (isTestBuild) {
        source.host_permissions = testHosts;
        source.name = 'HA Secure KeyPass [test build]';
      }
      writeFileSync(resolve(outDir, 'manifest.json'), JSON.stringify(source, null, 2));

      for (const language of ['en', 'ko']) {
        const catalog = JSON.parse(
          readFileSync(resolve(repo, 'locales', `${language}.json`), 'utf8'),
        );
        const texts = catalog.ext.manifest as { name: string; description: string };
        const folder = resolve(outDir, '_locales', language);
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          resolve(folder, 'messages.json'),
          JSON.stringify(
            {
              extName: { message: texts.name },
              extDescription: { message: texts.description },
            },
            null,
            2,
          ),
        );
      }

      for (const file of jsFiles(outDir)) {
        const code = readFileSync(file, 'utf8');
        for (const marker of forbiddenBundleMarkers) {
          if (code.includes(marker)) throw new Error(`xmldom leaked into ${file} (${marker})`);
        }
        for (const [pattern, label] of FORBIDDEN_CODE) {
          if (pattern.test(code)) throw new Error(`${label} in ${file} (invariant I5)`);
        }
      }
    },
  };
}

export default defineConfig({
  root,
  base: './',
  publicDir: resolve(import.meta.dirname, 'public'),
  resolve: { alias: browserAliases },
  define: {
    __HASKP_TEST_BUILD__: JSON.stringify(isTestBuild),
    __HASKP_VERSION__: JSON.stringify(
      JSON.parse(readFileSync(resolve(import.meta.dirname, 'manifest.json'), 'utf8')).version,
    ),
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    reportCompressedSize: false,
    rolldownOptions: {
      input: {
        background: resolve(root, 'background/index.ts'),
        offscreen: resolve(root, 'offscreen.html'),
        popup: resolve(root, 'popup.html'),
        options: resolve(root, 'options.html'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  plugins: [manifest()],
});
