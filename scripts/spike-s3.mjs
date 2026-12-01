// Spike S3 — MV3 offscreen vault engine survives service-worker termination.
//
//   npm run spike:s3      (builds packages/extension, then runs this script)
//
// Loads the unpacked extension into Playwright's Chromium (branded Chrome no
// longer accepts --load-extension), unlocks a vault in the offscreen document,
// stops the service worker and checks that the engine kept its state.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const extensionPath = resolve(import.meta.dirname, '../packages/extension/dist');
const idleSeconds = Number(process.env.HASKP_S3_IDLE_SECONDS ?? 45);
const profile = mkdtempSync(join(tmpdir(), 'haskp-s3-'));
const report = { checks: {}, timings: {} };
const check = (id, pass, detail) => {
  report.checks[id] = { status: pass ? 'pass' : 'fail', detail };
};

// channel 'chromium' = full Chromium in new headless mode; the headless shell has no extensions.
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  report.extensionId = extensionId;
  report.browser = context.browser()?.version() ?? 'persistent context';

  let page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  const ask = (target, message) =>
    target.evaluate((m) => chrome.runtime.sendMessage({ to: 'background', ...m }), message);
  const engine = (target, request) => ask(target, { kind: 'engine', request });

  // Track the worker's running status through CDP.
  const cdp = await context.newCDPSession(page);
  const workerStates = [];
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const v of versions) workerStates.push({ at: Date.now(), status: v.runningStatus });
  });
  await cdp.send('ServiceWorker.enable');

  // 1. Unlock with the production KDF (Argon2id 64 MiB, p=2) inside the offscreen document.
  let t0 = Date.now();
  const created = await engine(page, { op: 'create', password: 'spike-password', fast: false });
  report.timings.createDefaultKdfMs = Date.now() - t0;
  check('engine_created', created.unlocked === true, created);
  await engine(page, {
    op: 'add',
    title: 'Example',
    userName: 'user@example.com',
    password: 'p',
    url: 'https://example.com',
  });
  const sw1 = await ask(page, { kind: 'sw.info' });
  const contexts = await page.evaluate(() =>
    chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }),
  );
  check(
    'offscreen_document_exists',
    contexts.length === 1,
    contexts.map((c) => c.documentUrl),
  );

  // 2. Force-stop the service worker (what Chrome does after ~30 s idle).
  await cdp.send('ServiceWorker.stopAllWorkers');
  await page.waitForTimeout(1000);
  const stopped = workerStates.some((s) => s.status === 'stopped');
  t0 = Date.now();
  const afterStop = await engine(page, { op: 'status' });
  report.timings.roundTripAfterRestartMs = Date.now() - t0;
  const sw2 = await ask(page, { kind: 'sw.info' });
  check(
    'state_survives_forced_sw_stop',
    stopped &&
      sw2.instance !== sw1.instance &&
      afterStop.instanceId === created.instanceId &&
      afterStop.unlocked &&
      afterStop.entries === 1,
    { workerStopped: stopped, swRestarted: sw2.instance !== sw1.instance, engine: afterStop },
  );

  // 3. Close every extension page and stay idle so Chrome may stop the worker on its own.
  await page.close();
  const idleStart = Date.now();
  const blank = await context.newPage();
  await blank.waitForTimeout(idleSeconds * 1000);
  const naturalStop = workerStates.some((s) => s.status === 'stopped' && s.at > idleStart);
  page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  const afterIdle = await engine(page, { op: 'status' });
  check(
    'state_survives_idle_and_closed_pages',
    afterIdle.instanceId === created.instanceId && afterIdle.unlocked,
    { idleSeconds, workerStoppedByChrome: naturalStop, engine: afterIdle },
  );

  // 4. Lock / wrong password / unlock round trips.
  const locked = await engine(page, { op: 'lock' });
  check('lock', locked.unlocked === false, locked);
  const wrong = await engine(page, { op: 'unlock', password: 'nope' });
  check('wrong_password_rejected', typeof wrong?.error === 'string', wrong);
  t0 = Date.now();
  const unlocked = await engine(page, { op: 'unlock', password: 'spike-password' });
  report.timings.unlockDefaultKdfMs = Date.now() - t0;
  check('unlock', unlocked.unlocked === true && unlocked.entries === 1, unlocked);

  // 5. Only extension contexts can reach the engine: a web page has no chrome.runtime.
  const web = await context.newPage();
  await web.goto('about:blank');
  const exposed = await web.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage);
  check('not_reachable_from_web_pages', exposed !== 'function', { typeofSendMessage: exposed });
  report.workerStates = workerStates.map((s) => s.status);
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}

const failed = Object.values(report.checks).filter((c) => c.status === 'fail').length;
console.log(JSON.stringify(report, null, 2));
console.log(failed ? `S3: ${failed} failing check(s)` : 'S3: all checks passed');
process.exitCode = failed ? 1 : 0;
