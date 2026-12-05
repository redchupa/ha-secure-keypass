/**
 * Panel e2e for M9, several vaults and family sharing:
 *   - the acceptance test of PLAN.md §6 M9: a shared vault Home Assistant
 *     user A creates is opened by user B with only B's own password, and not
 *     at all once A removes B (the vault then gets a new key sealed to A
 *     alone);
 *   - linked vaults (KeePassXC AutoOpen with `haskp://vault/<id>`): opening
 *     one vault opens the vault it names, as a tab;
 *   - a group exported as a KeeShare container (its own KDBX and password)
 *     and a changed copy merged back;
 *   - a group kept for one connected browser (KeePassXC `BrowserRestrictKey`).
 * Two Home Assistant users have a panel each on one page, talking to the same
 * fake integration (e2e/harness), which checks envelopes like the integration
 * does. Every test also fails on a CSP violation in a frame. All names and
 * data are synthetic.
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { expectAccessible } from './a11y';
import { startServer } from './server.mjs';

const ALICE = 'a1'.repeat(16);
const BOB = 'b2'.repeat(16);
const ALICE_PASSWORD = 'amber kettle hums 4 slow tunes';
const BOB_PASSWORD = 'cobalt walrus naps 9 long days';
const WORK_PASSWORD = 'teal harbor drifts 2 quiet boats';
const PERSONAL_PASSWORD = 'olive canyon echoes 8 bright bells';
const TEAM_PASSWORD = 'russet meadow whistles 3 soft songs';
const CONTAINER_PASSWORD = 'maple lantern sways 6 calm nights';
/** Every field of an envelope (custom_components/ha_secure_keypass/envelopes.py). */
const ENVELOPE_FIELDS = ['ct', 'enc', 'epoch', 'key_id', 'sender_key_id', 'sender_public_key'];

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

let server: Server;
let port = 0;
const base = () => `http://127.0.0.1:${port}`;
let cspErrors: string[] = [];

test.beforeAll(async () => {
  server = (await startServer(0)) as Server;
  port = (server.address() as AddressInfo).port;
});

test.afterAll(() => {
  server.close();
});

test.beforeEach(({ page }) => {
  cspErrors = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) cspErrors.push(message.text());
  });
});

test.afterEach(() => {
  expect(cspErrors).toEqual([]);
});

// ---------------------------------------------------------------- helpers

/** Calls a method of the harness's fake Home Assistant (`window.__fake`). */
function fake<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([name, params]) =>
      (window as unknown as { __fake: Record<string, (...a: unknown[]) => unknown> }).__fake[
        name as string
      ]!(...(params as unknown[])),
    [method, args] as const,
  ) as Promise<T>;
}

/** The vault frame of the panel with this element id (one panel per user). */
function frameOf(page: Page, panelId: string): FrameLocator {
  return page.frameLocator(`#${panelId} iframe`);
}

/**
 * The page without a panel, so vaults can be added before any panel loads
 * them. `sideBySide` puts the panels next to each other: a dialog in a frame
 * is fixed to that frame, so a panel scrolled half out of view could not be
 * clicked.
 */
async function openHarness(page: Page, sideBySide = false): Promise<void> {
  await page.goto(`${base()}/?manual`);
  if (sideBySide) {
    await page.addStyleTag({
      content: 'body { display: flex; } ha-secure-keypass-panel { flex: 1 1 0; min-width: 0; }',
    });
  }
}

/** Shows the panel of a Home Assistant user (element id `panelId`). */
async function startPanelAs(page: Page, user: string, panelId: string): Promise<FrameLocator> {
  await fake(page, 'startPanelAs', user, panelId);
  return frameOf(page, panelId);
}

/** The first-run wizard: a vault of one's own with a name and a master password. */
async function createVault(f: FrameLocator, label: string, password: string): Promise<void> {
  await f.locator('input[name="label"]').fill(label);
  await f.locator('#password').fill(password);
  await f.locator('#confirm').fill(password);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
}

async function addLogin(
  f: FrameLocator,
  login: { title: string; url?: string; userName?: string; password?: string },
): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[name="title"]').fill(login.title);
  if (login.url) await dialog.locator('input[name="url"]').fill(login.url);
  if (login.userName) await dialog.locator('input[name="username"]').fill(login.userName);
  if (login.password) await dialog.locator('input[name="password"]').fill(login.password);
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
}

function row(f: FrameLocator, title: string) {
  return f.locator('tbody tr[data-entry]').filter({ hasText: title });
}

/** Vault settings › Sharing for the vault shown. */
async function openSharing(f: FrameLocator) {
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  const dialog = f.locator('#vault-settings');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: 'Sharing' }).click();
  return dialog;
}

async function closeDialog(dialog: ReturnType<FrameLocator['locator']>): Promise<void> {
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Sets sharing up in the vault shown; returns the five words of the new key. */
async function setUpSharing(f: FrameLocator): Promise<string> {
  const dialog = await openSharing(f);
  await dialog.locator('#set-up-sharing').click();
  const fingerprint = dialog.locator('#own-fingerprint');
  await expect(fingerprint).toHaveText(/^\S+( \S+){4}$/);
  const words = (await fingerprint.textContent())!.trim();
  await closeDialog(dialog);
  return words;
}

/** The vault shown, from the vault tabs (there are two or more vaults). */
function currentTab(f: FrameLocator) {
  return f.locator('.vault-tab[aria-current="page"]');
}

/** The revision of one vault as the fake integration stores it. */
async function revisionOf(page: Page, vaultId: string): Promise<number> {
  const ids = await fake<string[]>(page, 'vaultIds');
  const revisions = await fake<number[]>(page, 'revisions');
  return revisions[ids.indexOf(vaultId)] ?? 0;
}

/** A small KDBX4 vault built here (fast Argon2id), as base64 for `importVault`. */
async function buildVault(
  name: string,
  password: string,
  fill: (db: kdbxweb.Kdbx) => void,
): Promise<string> {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
    name,
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  fill(db);
  return Buffer.from(await db.save()).toString('base64');
}

function addEntry(
  db: kdbxweb.Kdbx,
  group: kdbxweb.KdbxGroup,
  fields: { title: string; url: string; userName?: string; password: string },
): kdbxweb.KdbxEntry {
  const entry = db.createEntry(group);
  entry.fields.set('Title', fields.title);
  entry.fields.set('URL', fields.url);
  entry.fields.set('UserName', fields.userName ?? '');
  entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(fields.password));
  return entry;
}

/** The vault as the fake integration stores it, opened here. */
async function storedVault(page: Page, vaultId: string, password: string): Promise<kdbxweb.Kdbx> {
  const bytes = Buffer.from(await fake<string>(page, 'exportVault', vaultId), 'base64');
  return kdbxweb.Kdbx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
  );
}

function groupNamed(db: kdbxweb.Kdbx, name: string): kdbxweb.KdbxGroup {
  const group = [...db.getDefaultGroup().allGroups()].find((g) => g.name === name);
  if (!group) throw new Error(`no group ${name}`);
  return group;
}

const titles = (group: kdbxweb.KdbxGroup) =>
  group.entries.map((entry) => entry.fields.get('Title')).sort();

/** A vault with a "Team" group holding one login (KeeShare and restriction tests). */
async function teamVault(page: Page): Promise<{ vaultId: string; teamUuid: string }> {
  let teamUuid = '';
  const base64 = await buildVault('Team vault', TEAM_PASSWORD, (db) => {
    addEntry(db, db.getDefaultGroup(), {
      title: 'Personal mail',
      url: 'https://mail.example.com/',
      userName: 'user@example.com',
      password: 'Mail-Pass-1',
    });
    const team = db.createGroup(db.getDefaultGroup(), 'Team');
    teamUuid = team.uuid.id;
    addEntry(db, team, {
      title: 'Team wiki',
      url: 'https://wiki.example.com/',
      userName: 'team@example.com',
      password: 'Wiki-Pass-1',
    });
  });
  const vaultId = await fake<string>(page, 'importVault', 'Team vault', base64);
  return { vaultId, teamUuid };
}

async function unlockOnly(f: FrameLocator, password: string): Promise<void> {
  await f.locator('#password').fill(password);
  await f.locator('#unlock-submit').click();
  await expect(f.locator('#lock')).toBeVisible();
}

/** Opens the group editor of the group named `name` from the group tree. */
async function editGroup(f: FrameLocator, name: string) {
  const item = f.locator('#group-tree .item').filter({ hasText: name });
  await item.hover();
  await item.getByRole('button', { name: 'Edit group' }).click();
  const dialog = f.locator('#group-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

// ------------------------------------------------------------------ tests

test.describe('two Home Assistant users', () => {
  // A panel each, side by side, as wide as one panel usually is.
  test.use({ viewport: { width: 2560, height: 900 } });

  test('a shared vault: A shares it, B opens it with only B’s password, and B loses it on removal', async ({
    page,
  }) => {
    await openHarness(page, true);
    const alice = await startPanelAs(page, ALICE, 'alice');
    const bob = await startPanelAs(page, BOB, 'bob');

    // Each person has a vault of their own, which keeps their sharing key.
    await createVault(alice, 'Alice vault', ALICE_PASSWORD);
    await createVault(bob, 'Bob vault', BOB_PASSWORD);
    const bobWords = await setUpSharing(bob);
    await setUpSharing(alice);
    // Home Assistant keeps the public half and which vault keeps the private one.
    for (const user of [ALICE, BOB]) {
      const record = await fake<{ key_id: string; public_key: string; vault_id: string }>(
        page,
        'identityOf',
        user,
      );
      expect(record.key_id).toMatch(/^[0-9a-f]{16}$/);
      expect(record.public_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await fake<string[]>(page, 'listAs', user)).toEqual([record.vault_id]);
    }

    // Alice makes a shared vault: it opens at once as a second vault tab.
    let dialog = await openSharing(alice);
    await dialog.locator('#new-shared-label').fill('Family');
    await dialog.locator('#create-shared').click();
    await expect(dialog).toBeHidden();
    await expect(currentTab(alice)).toContainText('Family');
    const familyId = (await currentTab(alice).getAttribute('data-vault'))!;
    expect(familyId).toMatch(/^[0-9a-f]{32}$/);
    await addLogin(alice, {
      title: 'Streaming',
      url: 'https://video.example.com/',
      userName: 'family@example.com',
      password: 'Stream-Pass-1',
    });
    await expect.poll(() => revisionOf(page, familyId)).toBeGreaterThanOrEqual(2);

    // Alice adds Bob after comparing his words with the ones Bob sees.
    dialog = await openSharing(alice);
    await dialog.locator('#add-person').selectOption(BOB);
    await expect(dialog.locator('#sharing-vault > p.fingerprint')).toHaveText(bobWords);
    await dialog.locator('#add-member').click();
    const bobRow = dialog.locator(`#people li[data-user="${BOB}"]`);
    await expect(bobRow).toContainText('Bob Example');
    await expect(bobRow).toContainText('Can open the vault');
    await expectAccessible(alice, 'vault settings, sharing tab of a shared vault (owner)');
    await closeDialog(dialog);

    // Bob is told and opens it without another password (his vault is open).
    await expect(bob.getByText('You were given the shared vault “Family”.')).toBeVisible();
    await bob.locator('#open-another-vault').click();
    await bob.locator('#vault').selectOption(familyId);
    await expect(bob.locator('#shared-notice')).toContainText(
      'This shared vault opens with your sharing key.',
    );
    await expect(bob.locator('#password')).toHaveCount(0);
    await bob.locator('#unlock-submit').click();
    await expect(row(bob, 'Streaming')).toBeVisible();
    await expect(currentTab(bob)).toContainText('Family');

    // Locked, the shared vault opens with Bob's own master password only.
    await bob.locator('#lock').click();
    await bob.locator('#vault').selectOption(familyId);
    await expect(bob.locator('#shared-notice')).toContainText('kept in “Bob vault”');
    await bob.locator('#password').fill(BOB_PASSWORD);
    await bob.locator('#unlock-submit').click();
    await expect(row(bob, 'Streaming')).toBeVisible();
    await expect(bob.locator('.vault-tab')).toHaveCount(2);
    await expect(currentTab(bob)).toContainText('Family');
    dialog = await openSharing(bob);
    await expect(dialog.locator('#people')).toContainText('Alice Example');
    await expect(dialog.locator('#leave-vault')).toBeVisible();
    await expect(dialog.locator('#add-person')).toHaveCount(0);
    await expectAccessible(bob, 'vault settings, sharing tab of a shared vault (member)');
    await closeDialog(dialog);

    // Both can change it: Bob's login reaches Alice.
    const before = await revisionOf(page, familyId);
    await addLogin(bob, {
      title: 'Grocery delivery',
      url: 'https://groceries.example.com/',
      userName: 'family@example.com',
      password: 'Grocery-Pass-1',
    });
    await expect.poll(() => revisionOf(page, familyId)).toBeGreaterThan(before);
    await expect(row(alice, 'Grocery delivery')).toBeVisible();

    // Alice removes Bob: the vault gets a new key sealed to Alice alone.
    page.once('dialog', (confirmation) => void confirmation.accept());
    dialog = await openSharing(alice);
    await dialog
      .locator(`#people li[data-user="${BOB}"]`)
      .getByRole('button', { name: 'Remove Bob Example' })
      .click();
    await expect(dialog.locator(`#people li[data-user="${BOB}"]`)).toHaveCount(0);
    await closeDialog(dialog);
    const aliceKey = (await fake<{ key_id: string }>(page, 'identityOf', ALICE)).key_id;
    await expect
      .poll(() => fake(page, 'shareOf', familyId))
      .toEqual({
        owner: ALICE,
        members: [],
        sealedTo: { [ALICE]: aliceKey },
        epoch: 1,
        rotation_needed: false,
      });

    // Bob's panel closes it and tells him; the server refuses him the file.
    await expect(bob.getByText('You no longer have access to this shared vault.')).toBeVisible();
    await expect(bob.locator(`.vault-tab[data-vault="${familyId}"]`)).toHaveCount(0);
    await expect(row(bob, 'Streaming')).toHaveCount(0);
    expect(await fake<string[]>(page, 'listAs', BOB)).not.toContain(familyId);
    expect(await fake(page, 'blobStatusAs', BOB, familyId)).toBe(403);
    // Alice keeps everything, the login Bob added too.
    await expect(row(alice, 'Grocery delivery')).toBeVisible();
    expect(await fake(page, 'blobStatusAs', ALICE, familyId)).toBe(200);

    // What reached the server: envelopes with their public fields only, the
    // last one (the new key) for Alice alone, and no password anywhere (I1).
    const headers = await fake<Record<string, Record<string, unknown>>[]>(page, 'envelopeHeaders');
    expect(headers.length).toBeGreaterThanOrEqual(2);
    for (const header of headers) {
      for (const envelope of Object.values(header)) {
        expect(Object.keys(envelope).sort()).toEqual(ENVELOPE_FIELDS);
      }
    }
    expect(Object.keys(headers.at(-1)!)).toEqual([ALICE]);
    const sent = JSON.stringify(await fake(page, 'wsCalls')) + JSON.stringify(headers);
    for (const secret of [ALICE_PASSWORD, BOB_PASSWORD, 'Stream-Pass-1', 'Grocery-Pass-1']) {
      expect(sent).not.toContain(secret);
    }
  });
});

test('linked vaults: opening a vault opens the vault its AutoOpen entry names', async ({
  page,
}) => {
  await openHarness(page);
  const workBase64 = await buildVault('Work', WORK_PASSWORD, (db) => {
    addEntry(db, db.getDefaultGroup(), {
      title: 'Work mail',
      url: 'https://mail.work.example.com/',
      userName: 'me@example.com',
      password: 'Work-Pass-1',
    });
  });
  const workId = await fake<string>(page, 'importVault', 'Work', workBase64);
  const personalBase64 = await buildVault('Personal', PERSONAL_PASSWORD, (db) => {
    addEntry(db, db.getDefaultGroup(), {
      title: 'Bank',
      url: 'https://bank.example.com/',
      userName: 'user@example.com',
      password: 'Bank-Pass-1',
    });
    // KeePassXC's AutoOpen group: the URL names the vault, the password opens it.
    const autoOpen = db.createGroup(db.getDefaultGroup(), 'AutoOpen');
    addEntry(db, autoOpen, {
      title: 'Work vault',
      url: `haskp://vault/${workId}`,
      password: WORK_PASSWORD,
    });
  });
  const personalId = await fake<string>(page, 'importVault', 'Personal', personalBase64);
  const f = await startPanelAs(page, ALICE, 'alice');

  await f.locator('#vault').selectOption(personalId);
  await f.locator('#password').fill(PERSONAL_PASSWORD);
  await f.locator('#unlock-submit').click();
  await expect(row(f, 'Bank')).toBeVisible();
  // Work opened too, in the background, without its password being typed.
  await expect(f.locator('.vault-tab')).toHaveCount(2);
  await expect(currentTab(f)).toContainText('Personal');
  await expect(f.locator('#open-another-vault')).toHaveCount(0);
  await expectAccessible(f, 'vault view with two vault tabs');
  await f.locator(`.vault-tab[data-vault="${workId}"]`).click();
  await expect(row(f, 'Work mail')).toBeVisible();
  await expect(currentTab(f)).toContainText('Work');
  // Vault settings › General shows the link an AutoOpen entry uses for this vault.
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await expect(f.locator('#vault-link')).toHaveValue(`haskp://vault/${workId}`);
  await expectAccessible(f, 'vault settings with the vault link');
  await f.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();

  // The AutoOpen entry links to the vault it names.
  await f.locator(`.vault-tab[data-vault="${personalId}"]`).click();
  await f.locator('#group-tree .label').filter({ hasText: 'AutoOpen' }).click();
  await expect(row(f, 'Work vault')).toBeVisible();

  // Lock locks every open vault.
  await f.locator('#lock').click();
  await expect(f.locator('#password')).toBeVisible();
  await expect(f.locator('.vault-tab')).toHaveCount(0);
  const sent = JSON.stringify(await fake(page, 'wsCalls'));
  expect(sent).not.toContain(WORK_PASSWORD);
  expect(sent).not.toContain(PERSONAL_PASSWORD);
});

test('KeeShare: a group goes out as its own KDBX file and a changed copy merges back', async ({
  page,
}) => {
  await openHarness(page);
  const { vaultId, teamUuid } = await teamVault(page);
  const f = await startPanelAs(page, ALICE, 'alice');
  await unlockOnly(f, TEAM_PASSWORD);

  let dialog = await editGroup(f, 'Team');
  await dialog.locator('#group-container summary').click();
  await dialog.locator('input[name="container-password"]').fill(CONTAINER_PASSWORD);
  await dialog.locator('input[name="container-confirm"]').fill(CONTAINER_PASSWORD);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.locator('#export-container').click(),
  ]);
  expect(download.suggestedFilename()).toBe('Team.kdbx');
  await expect(dialog.locator('#container-message')).toHaveText('The group was saved as a file.');
  await expectAccessible(f, 'group editor, KeeShare section');

  // The file is a KDBX of its own: the group is its root, with its id.
  const bytes = readFileSync((await download.path())!);
  const container = await kdbxweb.Kdbx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(CONTAINER_PASSWORD)),
  );
  const root = container.getDefaultGroup();
  expect(root.name).toBe('Team');
  expect(root.uuid.id).toBe(teamUuid);
  expect(titles(root)).toEqual(['Team wiki']);
  expect(container.groups).toHaveLength(1);

  // Someone else adds a login to their copy (KeePassXC would), and it comes back.
  addEntry(container, root, {
    title: 'Team chat',
    url: 'https://chat.example.com/',
    userName: 'team@example.com',
    password: 'Chat-Pass-1',
  });
  const changed = Buffer.from(await container.save());
  const before = await revisionOf(page, vaultId);
  await dialog.locator('#container-file').setInputFiles({
    name: 'Team.kdbx',
    mimeType: 'application/octet-stream',
    buffer: changed,
  });
  await dialog.locator('input[name="container-import-password"]').fill(CONTAINER_PASSWORD);
  await dialog.locator('#import-container').click();
  await expect(dialog.locator('#container-message')).toHaveText(
    'Imported: 1 added, 0 updated, 0 deleted.',
  );
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await f.locator('#group-tree .label').filter({ hasText: 'Team' }).click();
  await expect(row(f, 'Team chat')).toBeVisible();
  await expect(row(f, 'Team wiki')).toBeVisible();

  // Saved into the group, nothing else changed.
  await expect.poll(() => revisionOf(page, vaultId)).toBeGreaterThan(before);
  const stored = await storedVault(page, vaultId, TEAM_PASSWORD);
  expect(titles(groupNamed(stored, 'Team'))).toEqual(['Team chat', 'Team wiki']);
  expect(titles(stored.getDefaultGroup())).toEqual(['Personal mail']);

  // A wrong container password is refused with a message.
  dialog = await editGroup(f, 'Team');
  await dialog.locator('#group-container summary').click();
  await dialog.locator('#container-file').setInputFiles({
    name: 'Team.kdbx',
    mimeType: 'application/octet-stream',
    buffer: changed,
  });
  await dialog.locator('input[name="container-import-password"]').fill('not the password');
  await dialog.locator('#import-container').click();
  await expect(dialog.locator('#container-message')).toHaveText(
    'Wrong master password (or the vault needs a key file).',
  );
});

test('a group kept for one connected browser is saved as KeePassXC’s BrowserRestrictKey', async ({
  page,
}) => {
  await openHarness(page);
  const { vaultId } = await teamVault(page);
  const deviceId = await fake<string>(page, 'addDevice', 'Work laptop');
  await fake<string>(page, 'addDevice', 'Home desktop');
  const f = await startPanelAs(page, ALICE, 'alice');
  await unlockOnly(f, TEAM_PASSWORD);

  let dialog = await editGroup(f, 'Team');
  await dialog.locator('#group-browser summary').click();
  const select = dialog.locator('select[name="group-restrict-key"]');
  await expect(select.locator('option')).toHaveCount(3);
  await expect(select).toHaveValue('');
  await select.selectOption(deviceId);
  const before = await revisionOf(page, vaultId);
  await dialog.locator('#save-group').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => revisionOf(page, vaultId)).toBeGreaterThan(before);

  const stored = await storedVault(page, vaultId, TEAM_PASSWORD);
  expect(groupNamed(stored, 'Team').customData?.get('BrowserRestrictKey')?.value).toBe(deviceId);
  expect(stored.getDefaultGroup().customData?.get('BrowserRestrictKey')).toBeUndefined();

  // The editor shows it again, and "inherit" takes it away.
  dialog = await editGroup(f, 'Team');
  await dialog.locator('#group-browser summary').click();
  await expect(select).toHaveValue(deviceId);
  await expectAccessible(f, 'group editor, browser restriction');
  await select.selectOption('');
  const restricted = await revisionOf(page, vaultId);
  await dialog.locator('#save-group').click();
  await expect.poll(() => revisionOf(page, vaultId)).toBeGreaterThan(restricted);
  const cleared = await storedVault(page, vaultId, TEAM_PASSWORD);
  expect(groupNamed(cleared, 'Team').customData?.get('BrowserRestrictKey')).toBeUndefined();
});
