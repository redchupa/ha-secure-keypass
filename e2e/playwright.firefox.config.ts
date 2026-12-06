import { defineConfig } from '@playwright/test';

/**
 * Firefox e2e of the extension's Firefox build (M10). The tests start Firefox
 * themselves over WebDriver BiDi (e2e/firefox/bidi.ts): Playwright cannot
 * load extensions into Firefox. Needs Playwright's Firefox
 * (`npx playwright install firefox`) or HASKP_FIREFOX=<path to firefox>.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.firefox\.ts$/,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: './test-results-firefox',
});
