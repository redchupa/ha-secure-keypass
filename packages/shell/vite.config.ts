import { resolve } from 'node:path';
import { defineConfig } from 'vite';

/** The panel shell: one ES module loaded by Home Assistant (`module_url`). */
export default defineConfig({
  root: import.meta.dirname,
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    reportCompressedSize: false,
    lib: {
      entry: resolve(import.meta.dirname, 'src/panel.ts'),
      formats: ['es'],
      fileName: () => 'shell.js',
    },
  },
});
