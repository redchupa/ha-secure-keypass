/**
 * The browser the extension e2e tests run in: Playwright's Chromium unless
 * HASKP_E2E_CHANNEL names an installed Chromium-based browser. M10 runs the
 * unchanged Chrome build in Microsoft Edge this way:
 *
 *   HASKP_E2E_CHANNEL=msedge npx playwright test -c e2e/playwright.config.ts extension
 */
export const EXTENSION_CHANNEL = process.env.HASKP_E2E_CHANNEL || 'chromium';
