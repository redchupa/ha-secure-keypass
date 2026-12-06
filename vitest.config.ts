import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Constants the extension build replaces (packages/extension/vite.config.ts).
  define: {
    __HASKP_TEST_BUILD__: 'false',
    __HASKP_FIREFOX__: 'false',
    __HASKP_VERSION__: JSON.stringify('0.0.0-test'),
    __HASKP_PAGE_HOSTS__: JSON.stringify(['http://*/*', 'https://*/*']),
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'packages/*/test/.out/**'],
    environment: 'node',
    // Argon2 with the production 64 MiB profile runs in WASM on one thread.
    testTimeout: 60_000,
  },
});
