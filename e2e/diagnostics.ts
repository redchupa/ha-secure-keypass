/**
 * What a failed extension e2e test leaves besides Playwright's own error
 * context, for failures seen only on the CI runner: per page a screenshot,
 * whether the page still answers (a page busy in a script never does) and
 * an accessibility snapshot of every frame (shadow roots included), then
 * the pages' last console lines and the fake Home Assistant's last requests.
 * CI uploads `e2e/test-results` when the job fails.
 *
 * Synthetic test data only; the fake's log holds no tokens or bodies.
 */
import { writeFileSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';

const KEEP_LINES = 300;
const STEP_MS = 5_000;

/** The last console lines, page errors and navigations of the pages it watches. */
export class PageLog {
  readonly #lines: string[] = [];

  watch(name: string, page: Page): void {
    page.on('console', (message) => this.#add(`[${name}] ${message.type()}: ${message.text()}`));
    page.on('pageerror', (error) => this.#add(`[${name}] pageerror: ${error.message}`));
    page.on('crash', () => this.#add(`[${name}] crashed`));
    page.on('framenavigated', (frame) =>
      this.#add(`[${name}] ${frame === page.mainFrame() ? 'page' : 'frame'} → ${frame.url()}`),
    );
  }

  get lines(): readonly string[] {
    return this.#lines;
  }

  #add(line: string): void {
    this.#lines.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
    if (this.#lines.length > KEEP_LINES) this.#lines.shift();
  }
}

/** The value, or `fallback` after a few seconds: a hung page must not hang the report. */
function within<T>(promise: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((done) => {
    timer = setTimeout(() => done(fallback), STEP_MS);
  });
  return Promise.race([promise.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

/** Writes `diagnostics.md` (and a screenshot per page) for a test that did not pass. */
export async function saveDiagnostics(
  testInfo: TestInfo,
  pages: Record<string, Page | undefined>,
  log: PageLog,
  server: readonly string[],
): Promise<void> {
  if (testInfo.status === testInfo.expectedStatus) return;
  const report = [`# ${testInfo.title} (${testInfo.status})`];
  for (const [name, page] of Object.entries(pages)) {
    if (!page || page.isClosed()) {
      report.push('', `## ${name}: closed`);
      continue;
    }
    const answers = await within(
      page.evaluate(() => true),
      false,
    );
    report.push('', `## ${name}: ${page.url()} (${answers ? 'answers' : 'does not answer'})`);
    await within(
      page.screenshot({ path: testInfo.outputPath(`${name}.png`), timeout: STEP_MS }),
      undefined,
    );
    for (const frame of page.frames()) {
      const snapshot = await within(
        frame.locator('body').ariaSnapshot({ timeout: STEP_MS }),
        '(no snapshot)',
      );
      report.push('', `### frame ${frame.url()}`, snapshot);
    }
  }
  report.push('', '## console', ...log.lines, '', '## fake Home Assistant', ...server);
  writeFileSync(testInfo.outputPath('diagnostics.md'), `${report.join('\n')}\n`);
}
