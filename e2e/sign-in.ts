import type { Page } from '@playwright/test';

/**
 * Submit the Home Assistant sign-in form in the extension's sign-in window.
 *
 * The window closes itself as soon as the sign-in redirect arrives. Playwright
 * waits after a key press for any navigation it started, and if the window is
 * already gone it reports "Target page, context or browser has been closed"
 * (seen once in CI). A window that closed is the expected outcome, not an
 * error; the caller then checks that the sign-in actually happened.
 */
export async function submitSignIn(login: Page): Promise<void> {
  try {
    await login.locator('input[name="password"]').press('Enter');
  } catch (error) {
    if (!login.isClosed()) throw error;
  }
}
