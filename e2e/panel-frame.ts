import { expect, type FrameLocator } from '@playwright/test';

/**
 * Unlocks the vault in a panel page that has just loaded, submitting with
 * Enter in the password field.
 *
 * Not a click on "Unlock": on the CI runner a click sent at once after the
 * panel reloaded sometimes never reached the sandboxed frame, which Chromium
 * runs in its own process. No request followed, and two minutes later the
 * frame still showed the filled form, neither busy nor in error. Playwright
 * counts a click that no event in the target frame confirms as done, so only
 * a later step failed. Keys go to the focused field, the way the password got
 * there, and the vault view is awaited here so a miss fails at this step.
 */
export async function unlockPanel(f: FrameLocator, password: string): Promise<void> {
  const field = f.locator('#password');
  await field.fill(password);
  await field.press('Enter');
  await expect(f.locator('#menu-tools')).toBeVisible();
}
