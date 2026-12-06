/**
 * Content script build (M4, page integration): one classic script
 * (`content.js`, no imports at run time) added to dist/ after the main
 * build. Content scripts cannot be ES modules. Same I5 check on the output.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { FORBIDDEN_CODE, isTestBuild, outDir, pageHosts } from './vite.config.ts';

function checkOutput(): Plugin {
  return {
    name: 'haskp-content-check',
    apply: 'build',
    closeBundle() {
      const code = readFileSync(resolve(outDir, 'content.js'), 'utf8');
      for (const [pattern, label] of FORBIDDEN_CODE) {
        if (pattern.test(code)) throw new Error(`${label} in content.js (invariant I5)`);
      }
    },
  };
}

export default defineConfig({
  publicDir: false,
  define: {
    __HASKP_TEST_BUILD__: JSON.stringify(isTestBuild),
    // Page scripts are in the Chrome build only (build/firefox.mjs).
    __HASKP_FIREFOX__: 'false',
    __HASKP_PAGE_HOSTS__: JSON.stringify(
      isTestBuild && pageHosts.length > 0 ? pageHosts : ['http://*/*', 'https://*/*'],
    ),
  },
  build: {
    outDir,
    emptyOutDir: false,
    target: 'es2022',
    reportCompressedSize: false,
    minify: true,
    lib: {
      entry: resolve(import.meta.dirname, 'src/content/index.ts'),
      formats: ['iife'],
      name: 'haskpContent',
      fileName: () => 'content.js',
    },
  },
  plugins: [checkOutput()],
});
