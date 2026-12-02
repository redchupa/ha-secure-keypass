/**
 * Builds the sandboxed frame as ONE self-contained HTML file (PLAN.md §4.7):
 * the frame runs in an opaque origin, so it cannot load sub-resources.
 * Afterwards every <script>/<style> tag gets a nonce placeholder that the
 * server replaces per response.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { browserAliases, forbiddenBundleMarkers } from '../core/build/browser-aliases.mjs';

export const NONCE_PLACEHOLDER = '__HASKP_NONCE__';

function addNoncePlaceholders(outDir: string): Plugin {
  return {
    name: 'haskp-frame-nonce',
    apply: 'build',
    enforce: 'post',
    closeBundle() {
      const source = resolve(outDir, 'index.html');
      let html = readFileSync(source, 'utf8');
      // Check the document itself, not the bundled code: Lit templates in the
      // script contain `<img src=${…}>` for data:/blob: images, which the CSP
      // (`img-src data: blob:`) limits at run time.
      const markup = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '<$1></$1>');
      if (/<(script|link|img|iframe)\b[^>]*\b(src|href)=/i.test(markup)) {
        throw new Error('frame.html must not reference external resources');
      }
      if (/\son[a-z]+\s*=/i.test(markup)) {
        throw new Error('frame.html must not use inline event handler attributes');
      }
      for (const marker of forbiddenBundleMarkers) {
        if (html.includes(marker))
          throw new Error(`xmldom leaked into the frame bundle (${marker})`);
      }
      html = html.replace(/<(script|style)\b/gi, `<$1 nonce="${NONCE_PLACEHOLDER}"`);
      writeFileSync(resolve(outDir, 'frame.html'), html);
      const scripts = html.match(/<script\b/gi)?.length ?? 0;
      const styles = html.match(/<style\b/gi)?.length ?? 0;
      console.info(
        `frame.html: ${(html.length / 1024).toFixed(0)} KiB, ${scripts} script, ${styles} style`,
      );
    },
  };
}

const outDir = resolve(import.meta.dirname, 'dist');

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  resolve: { alias: browserAliases },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    reportCompressedSize: false,
  },
  plugins: [viteSingleFile({ removeViteModuleLoader: true }), addNoncePlaceholders(outDir)],
});
