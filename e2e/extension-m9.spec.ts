/**
 * Extension e2e for M9, several vaults in one browser (PLAN.md §6 M9): the
 * real extension against a fake Home Assistant with two users.
 *
 * Seeded here with the real core code (synthetic data only):
 *   - "Personal", the vault the user unlocks: keeps their sharing key and an
 *     AutoOpen entry naming "Work" (`haskp://vault/<id>` + its password);
 *   - "Work": a group for this browser only and one for another browser
 *     (KeePassXC `BrowserRestrictKey` = the connected browser's id);
 *   - "Family", owned by the other user and shared with this one: its key is
 *     sealed to this user's sharing key, and nothing here knows a password.
 *
 * Unlocking Personal opens Work and Family too; the shop page gets logins
 * from all three except the other browser's; the owner's change reaches
 * the browser; the owner key is pinned in Personal; "every open vault" can
 * be turned off; once the owner takes this user out, Family closes, its
 * logins go, and the server refuses it.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import {
  createIdentity,
  newVaultKey,
  publicInfo,
  readTrust,
  sealVaultKey,
  vaultKeyPassword,
  writeIdentity,
  writeShare,
} from '../packages/core/src/sharing/index';
import { expectAccessible } from './a11y';
import { EXTENSION_CHANNEL } from './browser-channel';
import { PageLog, saveDiagnostics } from './diagnostics';
import { FakeHomeAssistant, OTHER_USER, TEST_USER } from './fake-ha.mjs';
import { startSite } from './site.mjs';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-m9');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const WORK_PASSWORD = 'teal harbor drifts 2 quiet boats';
/** The id Home Assistant gives this browser when it connects, and another browser's. */
const THIS_BROWSER = 'd1'.repeat(16);
const OTHER_BROWSER = 'd2'.repeat(16);
const IDS = {
  personal: randomBytes(16).toString('hex'),
  work: randomBytes(16).toString('hex'),
  family: randomBytes(16).toString('hex'),
};

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const options = {
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory,
      iterations,
      hashLength: length,
      parallelism,
      outputType: 'binary' as const,
    };
    const hash =
      type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
        ? await argon2id(options)
        : await argon2d(options);
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer;
  },
);

test.describe.configure({ mode: 'serial' });

let fake: FakeHomeAssistant;
let site: Awaited<ReturnType<typeof startSite>>;
let context: BrowserContext;
let profile: string;
let options: Page;
let popup: Page;
let shop: Page;
let shopTabId = 0;
const pageLog = new PageLog();
/** The shared vault as its owner keeps it (the owner's later change is made here). */
let familyDb: kdbxweb.Kdbx;
let ownerKey: { key_id: string; public_key: string };

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;

function inExtension<T>(fn: () => Promise<T>): Promise<T> {
  return options.evaluate(fn);
}

/** Asks the service worker, from an extension page (chrome.* APIs available). */
function ask<T>(message: Record<string, unknown>): Promise<T> {
  return options.evaluate(
    (body) => chrome.runtime.sendMessage({ to: 'background', ...body }),
    message,
  );
}

async function openVaultIds(): Promise<string[]> {
  const state = await ask<{ engine: { openVaultIds: string[] } | null }>({ kind: 'state' });
  return state.engine?.openVaultIds ?? [];
}

async function openPopup(): Promise<Page> {
  await popup.goto(extensionUrl(`popup.html?tab=${shopTabId}`));
  return popup;
}

const siteLogins = () => popup.locator('#site-logins li');
const siteLogin = (title: string) => siteLogins().filter({ hasText: title });

/**
 * Opens the popup afresh until `check` passes. The popup draws the shop's
 * logins after it has asked the engine, after its load event, so a count
 * taken right after opening it can come too early (on the CI runner it
 * never saw the change in 20 seconds). Each try waits for the list instead.
 */
async function expectInPopup(check: () => Promise<void>): Promise<void> {
  await expect(async () => {
    await openPopup();
    await check();
  }).toPass({ timeout: 20_000 });
}

// ---------------------------------------------------------------- seeding

function newVault(name: string, password: string): kdbxweb.Kdbx {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
    name,
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  return db;
}

function addLogin(
  db: kdbxweb.Kdbx,
  group: kdbxweb.KdbxGroup,
  title: string,
  userName: string,
  password: string,
  url = `${site.origin}/login`,
): void {
  const entry = db.createEntry(group);
  entry.fields.set('Title', title);
  entry.fields.set('URL', url);
  entry.fields.set('UserName', userName);
  entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(password));
}

/** A group only one connected browser sees (KeePassXC's group custom data). */
function restrictedGroup(db: kdbxweb.Kdbx, name: string, browserId: string): kdbxweb.KdbxGroup {
  const group = db.createGroup(db.getDefaultGroup(), name);
  group.customData = new Map([['BrowserRestrictKey', { value: browserId }]]);
  return group;
}

async function seed(): Promise<void> {
  const identity = await createIdentity();
  const ownerIdentity = await createIdentity();
  ownerKey = publicInfo(ownerIdentity);

  const work = newVault('Work', WORK_PASSWORD);
  addLogin(work, work.getDefaultGroup(), 'Work shop login', 'work@example.com', 'Work-Pass-1');
  const mine = restrictedGroup(work, 'This browser only', THIS_BROWSER);
  addLogin(work, mine, 'This browser shop login', 'mine@example.com', 'Mine-Pass-1');
  const theirs = restrictedGroup(work, 'Other browser only', OTHER_BROWSER);
  addLogin(work, theirs, 'Other browser shop login', 'theirs@example.com', 'Theirs-Pass-1');

  const personal = newVault('Personal', MASTER);
  addLogin(
    personal,
    personal.getDefaultGroup(),
    'Personal shop login',
    'personal@example.com',
    'Personal-Pass-1',
  );
  // KeePassXC AutoOpen: the URL names the vault, the password opens it.
  const autoOpen = personal.createGroup(personal.getDefaultGroup(), 'AutoOpen');
  addLogin(personal, autoOpen, 'Work vault', '', WORK_PASSWORD, `haskp://vault/${IDS.work}`);
  writeIdentity(personal, identity);

  // The other user's shared vault: its password is a random key sealed to each person.
  const vaultKey = newVaultKey();
  familyDb = newVault('Family', vaultKeyPassword(vaultKey));
  addLogin(
    familyDb,
    familyDb.getDefaultGroup(),
    'Family shop login',
    'family@example.com',
    'Family-Pass-1',
  );
  const owner = { user_id: OTHER_USER.id, ...ownerKey };
  const member = { user_id: TEST_USER.id, ...publicInfo(identity) };
  writeShare(familyDb, {
    v: 1,
    vault_id: IDS.family,
    owner,
    members: { [TEST_USER.id]: publicInfo(identity) },
  });
  const seal = (recipient: typeof owner) =>
    sealVaultKey({ vaultKey, vaultId: IDS.family, epoch: 0, recipient, sender: ownerIdentity });
  const envelopes = {
    [OTHER_USER.id]: await seal(owner),
    [TEST_USER.id]: await seal(member),
  };

  fake.addVault({ vaultId: IDS.personal, label: 'Personal', data: await personal.save() });
  fake.addVault({ vaultId: IDS.work, label: 'Work', data: await work.save() });
  fake.addVault({
    vaultId: IDS.family,
    label: 'Family',
    data: await familyDb.save(),
    owner: OTHER_USER.id,
    members: [TEST_USER.id],
    envelopes,
  });
  fake.setIdentity(TEST_USER.id, { ...publicInfo(identity), vault_id: IDS.personal });
  fake.setIdentity(OTHER_USER.id, { ...ownerKey, vault_id: randomBytes(16).toString('hex') });
}

/** A vault as the fake Home Assistant stores it, opened here. */
async function storedVault(vaultId: string, password: string): Promise<kdbxweb.Kdbx> {
  const data = fake.vaultData(vaultId)!;
  return kdbxweb.Kdbx.load(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
  );
}

// ------------------------------------------------------------------ setup

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  site = await startSite();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-m9',
    HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://shop.example.com/*',
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build'], { cwd: EXTENSION_DIR, env, stdio: 'ignore' });
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-m9-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--host-resolver-rules=MAP shop.example.com 127.0.0.1, MAP ads.example.net 127.0.0.1',
    ],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  options = await context.newPage();
  shop = await context.newPage();
  popup = await context.newPage();
  for (const [name, page] of Object.entries({ options, popup, shop })) pageLog.watch(name, page);
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, p] of Object.entries({ options, popup, shop })) {
      p.on('console', (message) => console.log(`[${name}] ${message.type()}: ${message.text()}`));
    }
  }
  await options.goto(extensionUrl('options.html'));
});

// A failure on the CI runner leaves what each page showed and the fake's log.
test.afterEach(async ({}, testInfo) => {
  await saveDiagnostics(testInfo, { options, popup, shop }, pageLog, fake?.recent ?? []);
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  await site?.close().catch(() => undefined);
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('setup: three vaults seeded, this browser connected and named by Home Assistant', async () => {
  await seed();
  fake.nextDeviceIds.push(THIS_BROWSER);
  await options.locator('#new-server').fill(fake.origin);
  await options.locator('#add-server').click();
  await expect(options.locator('#servers')).toContainText('Access allowed');
  const authWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await authWindow;
  await login.waitForURL(/\/auth\/authorize\?/);
  await login.locator('input[name="username"]').fill(TEST_USER.username);
  await login.locator('input[name="password"]').fill(TEST_USER.password);
  await submitSignIn(login);
  await expect(options.locator('#signed-in')).toHaveText(`Signed in as ${TEST_USER.name}.`);
  await expect
    .poll(() => fake.devicesOf(TEST_USER.id).map((device) => device.device_id))
    .toEqual([THIS_BROWSER]);

  await shop.goto(`${site.origin}/login`);
  shopTabId = await inExtension(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://shop.example.com/*' });
    return tab!.id!;
  });
});

test('unlocking Personal opens Work (AutoOpen) and the shared Family vault (sharing key)', async () => {
  await openPopup();
  // Only the user's own vaults can be unlocked; the shared one opens with them.
  // (The popup fills the list after it asks the engine, so wait for it.)
  await expect
    .poll(() =>
      popup
        .locator('#vault option')
        .evaluateAll((items) => items.map((item) => (item as HTMLOptionElement).value).sort()),
    )
    .toEqual([IDS.personal, IDS.work].sort());
  await popup.locator('#vault').selectOption(IDS.personal);
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await expect.poll(openVaultIds).toEqual([IDS.personal, IDS.work, IDS.family]);

  await openPopup();
  await expect(popup.locator('#open-vaults')).toHaveText(
    'Open vaults: Personal · Work · Family (shared)',
  );
  // Logins from every open vault, except the group kept for another browser.
  await expect(siteLogins()).toHaveCount(4);
  for (const title of [
    'Personal shop login',
    'Work shop login',
    'This browser shop login',
    'Family shop login',
  ]) {
    await expect(siteLogin(title)).toHaveCount(1);
  }
  await expect(siteLogin('Other browser shop login')).toHaveCount(0);
  // A login from a vault other than the one unlocked says where it is.
  await expect(siteLogin('Family shop login')).toContainText('Family (shared)');
  await expect(siteLogin('Work shop login')).toContainText('· Work');
  await expect(siteLogin('Personal shop login')).not.toContainText('· Personal');
  await expectAccessible(popup, 'popup with three open vaults');

  // Search covers every open vault too, with the same restriction.
  await popup.locator('#search').fill('shop login');
  await expect(popup.locator('#search-results li')).toHaveCount(4);
  await expect(
    popup.locator('#search-results li').filter({ hasText: 'Other browser shop login' }),
  ).toHaveCount(0);

  // Filling a login from the shared vault: its values reach the page only.
  await openPopup();
  await siteLogin('Family shop login').locator('button.fill').click();
  await expect(popup.getByRole('status').filter({ hasText: 'Filled in.' })).toBeVisible();
  await expect(shop.locator('#username')).toHaveValue('family@example.com');
  await expect(shop.locator('#password')).toHaveValue('Family-Pass-1');
});

test('the owner key is pinned in Personal the first time Family opens', async () => {
  await expect
    .poll(async () => readTrust(await storedVault(IDS.personal, MASTER))[OTHER_USER.id] ?? null)
    .toEqual(ownerKey);
});

test('a change the owner saves reaches this browser', async () => {
  addLogin(
    familyDb,
    familyDb.getDefaultGroup(),
    'Family streaming login',
    'stream@example.com',
    'Stream-Pass-1',
  );
  fake.putVault(IDS.family, await familyDb.save());
  await expectInPopup(() =>
    expect(popup.locator('#site-logins')).toContainText('Family streaming login', {
      timeout: 2_000,
    }),
  );
});

test('"every open vault" off: only the unlocked vault is offered', async () => {
  await options.reload();
  const searchAll = options.locator('#search-all-vaults');
  await expect(searchAll).toBeChecked();
  await searchAll.uncheck();
  await expectInPopup(() => expect(siteLogins()).toHaveCount(1, { timeout: 2_000 }));
  await expect(siteLogin('Personal shop login')).toHaveCount(1);
  await options.reload();
  await options.locator('#search-all-vaults').check();
  await expectInPopup(() => expect(siteLogins()).toHaveCount(5, { timeout: 2_000 }));
});

test('taken out of Family: it closes, its logins go, and Home Assistant refuses it', async () => {
  fake.removeMember(IDS.family, TEST_USER.id);
  await expect.poll(openVaultIds).toEqual([IDS.personal, IDS.work]);
  await openPopup();
  await expect(popup.getByText('You no longer have access to this shared vault.')).toBeVisible();
  await expect(popup.locator('#open-vaults')).toHaveText('Open vaults: Personal · Work');
  await expect(siteLogin('Family shop login')).toHaveCount(0);
  await expect(siteLogin('Family streaming login')).toHaveCount(0);
  await expect(siteLogins()).toHaveCount(3);
  expect(fake.blobStatusFor(TEST_USER.id, IDS.family)).toBe(403);
  expect(fake.blobStatusFor(OTHER_USER.id, IDS.family)).toBe(200);

  // Locked and unlocked again: Work still opens with Personal, Family does not.
  await ask({ kind: 'vault.lock' });
  await expect.poll(openVaultIds).toEqual([]);
  await openPopup();
  await popup.locator('#vault').selectOption(IDS.personal);
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await expect.poll(openVaultIds).toEqual([IDS.personal, IDS.work]);
});
