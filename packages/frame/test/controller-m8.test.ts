/**
 * M8 passkeys in the panel, through the frame controller against the fake
 * shell: KeePassXC's passkeys report, `.passkey` export (one file, or a zip
 * for several) and import (a new entry in the chosen group or KeePassXC's
 * "Imported Passkeys" group, or onto a live entry with history) — and that
 * the private key never reaches a shell message in plaintext (I2).
 */
import { unzipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { afterEach, describe, expect, it } from 'vitest';
import {
  derToPem,
  KPEX_PASSKEY_PRIVATE_KEY_PEM,
  PASSKEY_TAG,
  parsePasskeyFile,
  readPasskey,
  type PasskeyFile,
} from '../../core/src/passkeys';
import { makeCredentials, openVault, summarizeEntries } from '../../core/src/vault';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { FrameController } from '../src/controller';
import { ShellLink } from '../src/shell-link';
import { FakeShell, settle } from './fake-shell';

const MASTER = 'violet tractor quietly sings 7 tunes';

interface Harness {
  shell: FakeShell;
  controller: FrameController;
  downloads: { name: string; data: ArrayBuffer }[];
}

const harnesses: Harness[] = [];

async function harness(shell = new FakeShell(), card?: string): Promise<Harness> {
  const downloads: { name: string; data: ArrayBuffer }[] = [];
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init: card === undefined ? shell.init() : shell.cardInit(card),
    clipboard: new ClipboardService({ writeText: async () => undefined }),
    kdf: async () => ({ ...FAST_KDF }),
    download: (name, data) => downloads.push({ name, data }),
  });
  await controller.start();
  const result = { shell, controller, downloads };
  harnesses.push(result);
  return result;
}

afterEach(() => {
  for (const { controller, shell } of harnesses.splice(0)) {
    controller.dispose();
    shell.close();
  }
});

async function created(shell?: FakeShell): Promise<Harness> {
  const h = await harness(shell);
  expect(await h.controller.createVault('Personal', MASTER, MASTER, true)).toBe(true);
  return h;
}

async function serverDb(shell: FakeShell) {
  const [stored] = [...shell.vaults.values()];
  return openVault(stored!.data.slice(0), makeCredentials(MASTER));
}

async function serverEntry(shell: FakeShell, id: string) {
  const db = await serverDb(shell);
  for (const entry of db.getDefaultGroup().allEntries()) {
    if (entry.uuid.id === id) return entry;
  }
  throw new Error(`no entry ${id}`);
}

/** A synthetic passkey file with a fresh P-256 key. */
async function passkeyFile(overrides: Partial<PasskeyFile> = {}): Promise<PasskeyFile> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ]);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  return {
    credentialId: 'yrzFJ5lwcpTwYMOdXSmxF5b5cYQlqBMzbbU_d-oFLO8',
    privateKey: derToPem(der),
    relyingParty: 'example.com',
    url: 'https://example.com',
    userHandle: 'VkdWemRDQlZjMlZ5',
    username: 'user@example.com',
    ...overrides,
  };
}

/** The Base64 body of a PEM: what must never be in a shell message. */
const pemBody = (pem: string) => pem.split('\n').slice(1, -2).join('');

function expectKeyNotSent(shell: FakeShell, file: PasskeyFile): void {
  const sent = JSON.stringify(shell.received, (_key, value: unknown) =>
    value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
  );
  for (const line of pemBody(file.privateKey).match(/.{1,40}/g)!) {
    expect(sent).not.toContain(line);
  }
}

const groupNamed = (h: Harness, name: string) =>
  h.controller.state.groups!.children.find((group) => group.name === name);

describe('importing .passkey files (M8)', () => {
  it("puts each file in a new entry in KeePassXC's Imported Passkeys group by default", async () => {
    const h = await created();
    const c = h.controller;
    const one = await passkeyFile();
    const two = await passkeyFile({ relyingParty: 'example.org', username: 'other@example.org' });
    const ids = c.importPasskeyFiles([one, two], { groupId: null });
    expect(ids).toHaveLength(2);
    const imported = groupNamed(h, 'Imported Passkeys')!;
    expect(imported).toBeDefined();
    expect(
      c.state.entries
        .filter((entry) => ids.includes(entry.id))
        .map((entry) => [entry.title, entry.groupId]),
    ).toEqual([
      ['example.com (Passkey)', imported.id],
      ['example.org (Passkey)', imported.id],
    ]);

    // A second import goes to the same group, not a new one.
    c.importPasskeyFiles([await passkeyFile()], { groupId: null });
    expect(
      c.state.groups!.children.filter((group) => group.name === 'Imported Passkeys'),
    ).toHaveLength(1);

    await c.flush();
    const stored = await serverEntry(h.shell, ids[0]!);
    expect(stored.fields.get(KPEX_PASSKEY_PRIVATE_KEY_PEM)).toBeInstanceOf(kdbxweb.ProtectedValue);
    expect(readPasskey(stored)).toMatchObject({
      rpId: 'example.com',
      username: 'user@example.com',
      privateKeyPem: one.privateKey,
      backupEligible: true,
      backupState: true,
    });
    expect(stored.tags).toEqual([PASSKEY_TAG]);
    expectKeyNotSent(h.shell, one);
    expectKeyNotSent(h.shell, two);
  });

  it('uses the chosen group, and the default one when that group is in the recycle bin', async () => {
    const h = await created();
    const c = h.controller;
    const work = c.createGroup(null, { name: 'Work' })!;
    const [inWork] = c.importPasskeyFiles([await passkeyFile()], { groupId: work });
    expect(c.state.entries.find((entry) => entry.id === inWork)?.groupId).toBe(work);

    expect(c.deleteGroup(work)).toBe(true);
    const [fallback] = c.importPasskeyFiles([await passkeyFile()], { groupId: work });
    expect(c.state.entries.find((entry) => entry.id === fallback)?.groupId).toBe(
      groupNamed(h, 'Imported Passkeys')!.id,
    );
  });

  it('puts one file onto a live entry, keeping its previous state in the history', async () => {
    const h = await created();
    const c = h.controller;
    const id = c.addEntry({ title: 'Login', userName: 'user@example.com', password: 'pw' })!;
    const file = await passkeyFile();
    expect(c.importPasskeyFiles([file], { entryId: id })).toEqual([id]);
    expect(c.state.entries.find((entry) => entry.id === id)?.title).toBe('Login');

    // Two files cannot go onto one entry, and a deleted entry takes none.
    expect(c.importPasskeyFiles([file, await passkeyFile()], { entryId: id })).toEqual([]);
    const gone = c.addEntry({ title: 'Gone' })!;
    c.deleteEntries([gone]);
    expect(c.importPasskeyFiles([file], { entryId: gone })).toEqual([]);
    expect(c.importPasskeyFiles([file], { entryId: 'f'.repeat(32) })).toEqual([]);
    expect(c.importPasskeyFiles([], { groupId: null })).toEqual([]);

    await c.flush();
    const stored = await serverEntry(h.shell, id);
    expect(readPasskey(stored)?.privateKeyPem).toBe(file.privateKey);
    expect(stored.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue);
    expect(stored.history).toHaveLength(1);
    expect(readPasskey(stored.history[0]!)).toBeNull();
    const deleted = await serverEntry(h.shell, gone);
    expect(readPasskey(deleted)).toBeNull();
    expectKeyNotSent(h.shell, file);
  });
});

describe('the passkeys report and export (M8)', () => {
  it('lists the entries with passkeys and exports one file or a zip', async () => {
    const h = await created();
    const c = h.controller;
    const one = await passkeyFile({ username: 'one@example.com' });
    const two = await passkeyFile({ relyingParty: 'example.org', username: 'two@example.org' });
    const [a, b] = c.importPasskeyFiles([one, two], { groupId: null });
    const plain = c.addEntry({ title: 'Plain', url: 'https://example.com' })!;

    expect(c.passkeyReport().map((item) => [item.id, item.username, item.relyingParty])).toEqual(
      expect.arrayContaining([
        [a, 'one@example.com', 'example.com'],
        [b, 'two@example.org', 'example.org'],
      ]),
    );
    expect(c.passkeyReport().map((item) => item.id)).not.toContain(plain);

    expect(c.exportPasskeyFiles([a!])).toBe(1);
    const single = h.downloads.at(-1)!;
    expect(single.name).toBe('example.com (Passkey).passkey');
    expect(parsePasskeyFile(new TextDecoder().decode(single.data))).toEqual({
      ok: true,
      file: one,
    });

    // Entries without a passkey are skipped; several make one zip.
    expect(c.exportPasskeyFiles([a!, b!, plain, a!])).toBe(2);
    const zip = h.downloads.at(-1)!;
    expect(zip.name).toBe('Personal passkeys.zip');
    const inside = unzipSync(new Uint8Array(zip.data));
    expect(Object.keys(inside).sort()).toEqual([
      'example.com (Passkey).passkey',
      'example.org (Passkey).passkey',
    ]);
    expect(c.exportPasskeyFiles([plain])).toBe(0);
    expect(h.downloads).toHaveLength(2);

    // Exports are downloads inside the frame, never shell messages.
    await c.flush();
    expectKeyNotSent(h.shell, one);
    expectKeyNotSent(h.shell, two);
  });

  it('neither imports nor exports in the read-only card', async () => {
    const shell = new FakeShell();
    const panel = await created(shell);
    const file = await passkeyFile();
    const [id] = panel.controller.importPasskeyFiles([file], { groupId: null });
    await panel.controller.flush();
    await settle(5);
    const vaultId = panel.controller.state.selectedVaultId!;
    await panel.controller.lock('manual');

    const card = await harness(shell, vaultId);
    expect(card.controller.readOnly).toBe(true);
    expect(await card.controller.unlock(vaultId, MASTER)).toBe(true);
    expect(card.controller.exportPasskeyFiles([id!])).toBe(0);
    expect(card.controller.importPasskeyFiles([file], { groupId: null })).toEqual([]);
    expect(card.downloads).toEqual([]);
    expect(summarizeEntries(await serverDb(shell))).toHaveLength(1);
  });
});
