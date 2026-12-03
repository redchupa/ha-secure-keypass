import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/**
 * Two ES modules loaded by Home Assistant: the panel shell (`module_url`)
 * and, with `--mode card`, the Lovelace card (`add_extra_js_url`). The card
 * build runs second and keeps the panel's output.
 */
export default defineConfig(({ mode }) => {
  const card = mode === 'card';
  return {
    root: import.meta.dirname,
    build: {
      outDir: resolve(import.meta.dirname, 'dist'),
      emptyOutDir: !card,
      target: 'es2022',
      reportCompressedSize: false,
      lib: {
        entry: resolve(import.meta.dirname, card ? 'src/card.ts' : 'src/panel.ts'),
        formats: ['es'],
        fileName: () => (card ? 'card.js' : 'shell.js'),
      },
    },
  };
});
