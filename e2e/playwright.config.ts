import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests of the panel shell + sandboxed frame in Chromium, against
 * a fake Home Assistant API (e2e/harness). Build first: `npm run build`.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts$/,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    browserName: 'chromium',
    viewport: { width: 1280, height: 900 },
    // A non-localhost name for the "plain HTTP" test (not a secure context).
    launchOptions: { args: ['--host-resolver-rules=MAP haskp-insecure.test 127.0.0.1'] },
  },
});
