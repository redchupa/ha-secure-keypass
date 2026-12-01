// Spike S2 — drives the sandboxed frame inside a real Home Assistant panel.
//
//   HASKP_DEV_CREDS=<dev-credentials.json> node scripts/spike-s2.mjs
//
// Needs a dev HA with `haskp_spike:` enabled (scripts/dev-ha-wsl.sh) and
// `npm run build:spike`. Optional: HASKP_HA_URL (default http://localhost:8123),
// HASKP_INSECURE_URL (a plain-HTTP, non-loopback URL of the same HA) and
// HASKP_S2_UPLOAD (a file for the file-picker check).
// Credentials come from the dev onboarding file and are never printed.
import { readFileSync, existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const insecureBase = process.env.HASKP_INSECURE_URL?.replace(/\/$/, '');
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const upload = process.env.HASKP_S2_UPLOAD;
const summary = { base, checks: {}, shell: {}, headers: {}, notes: [] };

async function login(page, url) {
  await page.goto(`${url}/haskp-spike`);
  await page.waitForURL(/\/auth\/authorize/, { timeout: 30_000 });
  await page.locator('input[name="username"]').fill(creds.username);
  await page.locator('input[name="password"]').fill(creds.password);
  await page.locator('input[name="password"]').press('Enter');
  await page.waitForURL(`${url}/haskp-spike`, { timeout: 30_000 });
}

const frameState = (page) => page.evaluate(() => window.__haskpSpike);

async function waitForCheck(page, id, timeout = 15_000) {
  await page.waitForFunction((check) => window.__haskpSpike?.frame?.[check], id, { timeout });
}

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
  });
  page.on('response', (response) => {
    if (response.url().includes('/haskp_spike/frame.html')) {
      const h = response.headers();
      summary.headers = {
        status: response.status(),
        csp: h['content-security-policy'],
        xfo: h['x-frame-options'] ?? '(none)',
        nosniff: h['x-content-type-options'],
        referrer: h['referrer-policy'],
      };
    }
  });

  await login(page, base);
  await waitForCheck(page, 'handshake', 30_000);
  await waitForCheck(page, 'blob_worker', 30_000);
  await waitForCheck(page, 'message_channel');
  await waitForCheck(page, 'window_messages_ignored_after_init');

  const frame = page.frameLocator('iframe[title="HA Secure KeyPass vault"]');

  // Interactive steps: record a failure and keep going so one report shows everything.
  async function step(name, fn) {
    try {
      await fn();
    } catch (error) {
      summary.checks[name] = { status: 'fail', detail: String(error.message).split('\n')[0] };
    }
  }

  await step('download_saved', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10_000 }),
      frame.getByRole('button', { name: 'Download test file' }).click(),
    ]);
    const downloaded = readFileSync(await download.path(), 'utf8');
    summary.checks.download_saved = {
      status:
        download.suggestedFilename() === 'haskp-spike-download.txt' && downloaded.includes('spike')
          ? 'pass'
          : 'fail',
      detail: `${download.suggestedFilename()} (${downloaded.length} bytes)`,
    };
  });

  await step('clipboard_readback', async () => {
    await frame.getByRole('button', { name: 'Copy (Clipboard API)' }).click();
    await waitForCheck(page, 'clipboard_write');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    await waitForCheck(page, 'clipboard_clear_no_gesture', 10_000);
    const cleared = await page.evaluate(() => navigator.clipboard.readText());
    summary.checks.clipboard_readback = {
      status: copied === 'haskp-spike-clipboard' && cleared === '' ? 'pass' : 'fail',
      detail: `after copy=${JSON.stringify(copied)}, after clear=${JSON.stringify(cleared)}`,
    };
  });

  await step('clipboard_exec_command', async () => {
    await frame.getByRole('button', { name: 'Copy (execCommand fallback)' }).click();
    await waitForCheck(page, 'clipboard_exec_command');
  });

  if (upload && existsSync(upload)) {
    await step('file_picker', async () => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 10_000 }),
        frame.locator('#file-picker').click(),
      ]);
      await chooser.setFiles(upload);
      await waitForCheck(page, 'file_picker');
    });
  } else {
    summary.notes.push('file picker skipped (set HASKP_S2_UPLOAD)');
  }

  const state = await frameState(page);
  Object.assign(summary.checks, state.frame);
  summary.shell = state.shell;
  summary.consoleErrors = consoleErrors;

  // frame-ancestors 'self': another origin must not be able to embed the frame.
  const foreign = await context.newPage();
  const foreignOrigin = base.includes('localhost')
    ? base.replace('localhost', '127.0.0.1')
    : base.replace('127.0.0.1', 'localhost');
  await foreign.goto(`${foreignOrigin}/manifest.json`);
  await foreign.evaluate((src) => {
    const iframe = document.createElement('iframe');
    iframe.src = src;
    iframe.setAttribute('sandbox', 'allow-scripts');
    document.body.append(iframe);
  }, `${base}/haskp_spike/frame.html`);
  await foreign.waitForTimeout(3000);
  const child = foreign.frames().find((f) => f !== foreign.mainFrame());
  const childUrl = child?.url() ?? '(none)';
  summary.checks.cross_origin_embedding_blocked = {
    status: childUrl.startsWith('chrome-error://') ? 'pass' : 'fail',
    detail: `embedded from ${foreignOrigin}: ${childUrl}`,
  };

  // D7: over plain HTTP (not localhost) the shell must refuse to start the frame.
  if (insecureBase) {
    const insecure = await context.newPage();
    await login(insecure, insecureBase);
    await insecure.waitForFunction(() => window.__haskpSpike?.shell?.shell_secure_context);
    const iframeCount = await insecure.locator('iframe[title="HA Secure KeyPass vault"]').count();
    const shellState = (await frameState(insecure)).shell;
    summary.checks.http_panel_blocked = {
      status: shellState.shell_secure_context === 'false' && iframeCount === 0 ? 'pass' : 'fail',
      detail: `isSecureContext=${shellState.shell_secure_context}, frames=${iframeCount}`,
    };
  } else {
    summary.notes.push('insecure-context check skipped (set HASKP_INSECURE_URL)');
  }
} finally {
  await browser.close();
}

const failed = Object.entries(summary.checks).filter(([, r]) => r.status === 'fail');
console.log(JSON.stringify(summary, null, 2));
console.log(failed.length ? `S2: ${failed.length} failing check(s)` : 'S2: all checks passed');
process.exitCode = failed.length ? 1 : 0;
