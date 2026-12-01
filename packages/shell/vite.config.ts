import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    reportCompressedSize: false,
    lib: {
      entry: resolve(import.meta.dirname, 'src/spike-panel.ts'),
      formats: ['es'],
      fileName: () => 'spike-panel.js',
    },
  },
});
