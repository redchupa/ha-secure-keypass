/**
 * MV3 build: one ES module service worker (background.js), three extension
 * pages (popup, options, offscreen) and the manifest. Everything is bundled;
 * nothing is fetched at run time (invariant I5).
 *
 * HASKP_EXT_TEST_HOSTS=origin/*,... adds host_permissions to a TEST build
 * so Playwright can exercise HA requests without the permission prompt.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { browserAliases, forbiddenBundleMarkers } from '../core/build/browser-aliases.mjs';

const root = resolve(import.meta.dirname, 'src');
// Test builds go to a separate folder so dist/ always holds a clean build.
const outDir = resolve(import.meta.dirname, process.env.HASKP_EXT_OUT_DIR ?? 'dist');

function manifest(): Plugin {
  return {
    name: 'haskp-manifest',
    apply: 'build',
    closeBundle() {
      const source = JSON.parse(
        readFileSync(resolve(import.meta.dirname, 'manifest.json'), 'utf8'),
      );
      const testHosts = process.env.HASKP_EXT_TEST_HOSTS?.split(',').filter(Boolean) ?? [];
      if (testHosts.length) {
        source.host_permissions = testHosts;
        source.name += ' [test build]';
      }
      writeFileSync(resolve(outDir, 'manifest.json'), JSON.stringify(source, null, 2));
      for (const file of ['background.js', 'offscreen.js']) {
        const code = readFileSync(resolve(outDir, file), 'utf8');
        for (const marker of forbiddenBundleMarkers) {
          if (code.includes(marker)) throw new Error(`xmldom leaked into ${file} (${marker})`);
        }
      }
    },
  };
}

export default defineConfig({
  root,
  base: './',
  resolve: { alias: browserAliases },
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
