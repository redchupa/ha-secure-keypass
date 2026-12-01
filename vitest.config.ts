import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'packages/*/test/.out/**'],
    environment: 'node',
    // Argon2 with the production 64 MiB profile runs in WASM on one thread.
    testTimeout: 60_000,
  },
});
