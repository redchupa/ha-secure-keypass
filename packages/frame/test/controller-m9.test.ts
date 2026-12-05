/**
 * M9: several open vaults, AutoOpen, shared vaults between Home Assistant
 * users and group containers (PLAN.md §6 M9). Each person is a controller
 * with its own fake shell; their shells share one fake server, which checks
 * what the real one checks (members, envelopes, key epochs).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as sharing from '../../core/src/sharing';
import * as vault from '../../core/src/vault';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { FrameController } from '../src/controller';
import { ShellLink } from '../src/shell-link';
import { FakeServer, FakeShell, USER_A, USER_B, USER_C } from './fake-shell';

// Synthetic passwords for synthetic vaults.
const A_PASSWORD = 'violet tractor quietly sings 7 tunes';
const B_PASSWORD = 'amber canyon slowly hums 9 old songs';
const C_PASSWORD = 'silver meadow softly sways 6 long times';
const WORK_PASSWORD = 'copper lantern gently glows 4 winter nights';
const LINKED_PASSWORD = 'olive garden patiently waits 3 rainy days';
const CONTAINER_PASSWORD = 'quiet harbor lights blink 8 slow times';

interface Person {
  shell: FakeShell;
  controller: FrameController;
  downloads: { name: string; data: ArrayBuffer }[];
}

const people: Person[] = [];

afterEach(() => {
  for (const { controller, shell } of people.splice(0)) {
    controller.dispose();
    shell.close();
  }
});

async function person(server: FakeServer, userId: string, cardVaultId?: string): Promise<Person> {
  const shell = new FakeShell({ server, userId });
  const downloads: Person['downloads'] = [];
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init: cardVaultId ? shell.cardInit(cardVaultId) : shell.init(),
    clipboard: new ClipboardService({ writeText: async () => undefined }),
    kdf: async () => ({ ...FAST_KDF }),
    download: (name, data) => downloads.push({ name, data }),
    now: () => Date.now(),
  });
  await controller.start();
  const result = { shell, controller, downloads };
  people.push(result);
  return result;
}

/** Waits for what another controller does after a server event. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 800; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting until ${what}`);
}

/** Creates a vault (it is shown) and returns its id. */
async function newVault(p: Person, label: string, password: string): Promise<string> {
  expect(await p.controller.createVault(label, password, password, true)).toBe(true);
  return p.controller.state.selectedVaultId!;
}

/** A personal vault keeping this person's sharing key. */
async function holderFor(p: Person, label: string, password: string): Promise<string> {
  const vaultId = await newVault(p, label, password);
  expect(await p.controller.setUpSharing()).toBeNull();
  expect(p.controller.state.sharing.ready).toBe(true);
  return vaultId;
}

function titles(p: Person): string[] {
  return p.controller.state.entries.map((entry) => entry.title).sort();
}

function noticeKeys(p: Person): string[] {
  return p.controller.state.notices.map((notice) => notice.key);
}

function knows(p: Person, vaultId: string): boolean {
  return p.controller.state.vaults.some((meta) => meta.vault_id === vaultId);
}

/** The sharing key kept in a vault, read the way only its owner can (with the password). */
async function identityIn(
  server: FakeServer,
  vaultId: string,
  password: string,
): Promise<sharing.Identity> {
  const data = server.vaults.get(vaultId)!.data.slice(0);
  const db = await vault.openVault(data, vault.makeCredentials(password));
  return sharing.readIdentity(db)!;
}

/**
 * A and B each keep a sharing key in a personal vault; A shares "Family"
 * with B, who has opened it once with B's own password.
 */
async function family(server = new FakeServer()) {
  const a = await person(server, USER_A);
  const b = await person(server, USER_B);
  const aHolder = await holderFor(a, 'Alex', A_PASSWORD);
  const bHolder = await holderFor(b, 'Blair', B_PASSWORD);
  expect(await a.controller.createSharedVault('Family')).toBeNull();
  const shared = a.controller.state.selectedVaultId!;
  a.controller.addEntry({ title: 'Wi-Fi', userName: 'home', password: 'synthetic-wifi-secret' });
  await a.controller.flush();
  await a.controller.loadDirectory();
  expect(await a.controller.addMember(USER_B)).toBeNull();
  await until(() => knows(b, shared), 'B hears of the shared vault');
  expect(await b.controller.lock('manual')).toBe(true);
  expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(true);
  await b.controller.flush();
  return { server, a, b, aHolder, bHolder, shared };
}

describe('shared vaults (M9 acceptance)', () => {
  it('opens for B with only B’s own password, and gives B no access once removed', async () => {
    const server = new FakeServer();
    const a = await person(server, USER_A);
    const b = await person(server, USER_B);
    const aHolder = await holderFor(a, 'Alex', A_PASSWORD);
    const bHolder = await holderFor(b, 'Blair', B_PASSWORD);

    expect(await a.controller.createSharedVault('Family')).toBeNull();
    const shared = a.controller.state.selectedVaultId!;
    expect(a.controller.isShared(shared)).toBe(true);
    expect(a.controller.ownsVault(shared)).toBe(true);
    expect(a.controller.state.openVaultIds).toEqual([shared, aHolder]);
    a.controller.addEntry({ title: 'Wi-Fi', userName: 'home', password: 'synthetic-wifi-secret' });
    await a.controller.flush();

    await a.controller.loadDirectory();
    expect(a.controller.state.directory?.map((user) => user.name)).toEqual(['Blair']);
    expect(await a.controller.addMember(USER_B)).toBeNull();
    expect(a.controller.state.members?.members.map((member) => member.user_id)).toEqual([USER_B]);

    await until(() => knows(b, shared), 'B hears of the shared vault');
    expect(noticeKeys(b)).toContain('sharing.vault_added');
    expect(b.controller.isShared(shared)).toBe(true);
    expect(b.controller.ownsVault(shared)).toBe(false);

    // B locks everything, then opens the shared vault with B's own password.
    expect(await b.controller.lock('manual')).toBe(true);
    expect(b.controller.unlockTarget(shared)).toBe(bHolder);
    expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(true);
    expect(b.controller.state.selectedVaultId).toBe(shared);
    expect(titles(b)).toEqual(['Wi-Fi']);
    const wifi = b.controller.state.entries[0]!.id;
    expect(b.controller.readField(wifi, 'Password')).toBe('synthetic-wifi-secret');
    expect(b.controller.isOpen(bHolder)).toBe(true);

    // What B saves reaches A.
    b.controller.addEntry({ title: 'Alarm code', password: 'synthetic-0000' });
    await b.controller.flush();
    await until(() => titles(a).includes('Alarm code'), 'A sees what B saved');

    // A removed member keeps what they had: their envelope and their sharing key.
    const before = server.vaults.get(shared)!;
    const oldEnvelope = { ...before.envelopes[USER_B]! };
    const bIdentity = await identityIn(server, bHolder, B_PASSWORD);
    const oldKey = await sharing.openVaultKey({
      envelope: oldEnvelope,
      vaultId: shared,
      userId: USER_B,
      identity: bIdentity,
    });
    const oldCredentials = () => vault.makeCredentials(sharing.vaultKeyPassword(oldKey));
    await vault.openVault(before.data.slice(0), oldCredentials());

    expect(await a.controller.removeMember(USER_B)).toBeNull();

    // The server refuses B at once, and the vault has a new key B never had.
    const after = server.vaults.get(shared)!;
    expect(after.members).toEqual([]);
    expect(Object.keys(after.envelopes)).toEqual([USER_A]);
    expect(after.meta.credentials_epoch).toBe(1);
    expect(after.rotationNeeded).toBe(false);
    const sealed = a.shell.envelopeUploads.at(-1)!;
    expect(Object.keys(sealed)).toEqual([USER_A]);
    expect(sealed[USER_A]!.epoch).toBe(1);
    await expect(vault.openVault(after.data.slice(0), oldCredentials())).rejects.toThrow();

    // B: the vault closes and leaves the list; B's own vault stays open.
    await until(() => !b.controller.isOpen(shared), 'the vault closes for B');
    expect(b.controller.state.vaults.map((meta) => meta.vault_id)).toEqual([bHolder]);
    expect(b.controller.state.selectedVaultId).toBe(bHolder);
    expect(noticeKeys(b)).toContain('sharing.access_ended');
    expect(await b.controller.openSharedVault(shared)).toBe(false);
    expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(false);

    // A goes on with it under the new key.
    a.controller.addEntry({ title: 'Router', password: 'synthetic-router' });
    await a.controller.flush();
    expect(a.controller.state.sync).toBe('saved');
    expect(a.controller.state.unsavedVaultIds).toEqual([]);
  });

  it('closes the vault for a removed member who missed the event, at their next sync', async () => {
    const { server, a, b, bHolder, shared } = await family();
    server.shells.delete(b.shell);
    expect(await a.controller.removeMember(USER_B)).toBeNull();
    server.shells.add(b.shell);

    b.controller.addEntry({ title: 'Too late', password: 'synthetic' });
    await b.controller.flush();
    expect(b.controller.isOpen(shared)).toBe(false);
    expect(b.controller.state.vaults.map((meta) => meta.vault_id)).toEqual([bHolder]);
    // The change that could not be saved is not dropped silently.
    expect(noticeKeys(b)).toEqual(
      expect.arrayContaining(['sharing.access_ended', 'sync.unsaved_lost']),
    );
  });

  it('gives everyone left the new key: a remaining member keeps working without doing anything', async () => {
    const { server, a, shared } = await family();
    const c = await person(server, USER_C);
    await holderFor(c, 'Casey', C_PASSWORD);
    await a.controller.loadDirectory();
    expect(await a.controller.addMember(USER_C)).toBeNull();
    await until(() => knows(c, shared), 'C hears of the shared vault');
    expect(await c.controller.openSharedVault(shared)).toBe(true);
    expect(titles(c)).toEqual(['Wi-Fi']);

    // C edits while A removes B; both changes survive the new key.
    c.controller.addEntry({ title: 'Garage', password: 'synthetic-garage' });
    expect(await a.controller.removeMember(USER_B)).toBeNull();
    const stored = server.vaults.get(shared)!;
    expect(Object.keys(stored.envelopes).sort()).toEqual([USER_A, USER_C].sort());
    expect(stored.envelopes[USER_C]!.epoch).toBe(1);

    await c.controller.flush();
    await until(() => titles(a).includes('Garage'), 'A sees what C saved');
    expect(c.controller.isOpen(shared)).toBe(true);
    expect(c.controller.state.unsavedVaultIds).toEqual([]);
    a.controller.addEntry({ title: 'Mailbox', password: 'synthetic-mail' });
    await a.controller.flush();
    await until(() => titles(c).includes('Mailbox'), 'C sees what A saved under the new key');
  });

  it('lets a member leave: the vault closes for them and gets a new key', async () => {
    const { server, a, b, bHolder, shared } = await family();
    expect(await b.controller.leaveVault()).toBeNull();
    expect(b.controller.isOpen(shared)).toBe(false);
    expect(knows(b, shared)).toBe(false);
    expect(b.controller.state.selectedVaultId).toBe(bHolder);
    // A's open vault takes a new key because a member left.
    await until(() => server.vaults.get(shared)!.meta.credentials_epoch === 1, 'the key rotates');
    expect(Object.keys(server.vaults.get(shared)!.envelopes)).toEqual([USER_A]);
    expect(a.controller.isOpen(shared)).toBe(true);
  });

  it('refuses what only the owner may do, for a member', async () => {
    const { b } = await family();
    await b.controller.loadDirectory();
    expect(await b.controller.addMember(USER_A)).toBe('errors.forbidden');
    expect(await b.controller.removeMember(USER_A)).toBe('errors.forbidden');
    expect(await b.controller.rotateKey()).toBe('errors.forbidden');
    expect(await b.controller.shareVault()).toBe('sharing.already_shared');
    expect(
      await b.controller.changeMasterKey(
        { password: B_PASSWORD },
        { password: C_PASSWORD, confirm: C_PASSWORD },
      ),
    ).toBe('sharing.no_master_key');
    expect(await b.controller.registerPasskey('Phone')).toBe('sharing.no_quick_unlock');
  });
});

describe('trust in the owner key', () => {
  it('warns, and opens nothing, when an envelope comes from another key than the owner’s', async () => {
    const { server, b, bHolder, shared } = await family();
    expect(await b.controller.lock('manual')).toBe(true);

    // Whoever controls the server swaps B's envelope for one from their own key.
    const stored = server.vaults.get(shared)!;
    const real = { ...stored.envelopes[USER_B]! };
    const intruder = await sharing.createIdentity();
    const bRecord = server.identities.get(USER_B)!;
    stored.envelopes[USER_B] = await sharing.sealVaultKey({
      vaultKey: sharing.newVaultKey(),
      vaultId: shared,
      epoch: stored.meta.credentials_epoch,
      recipient: { user_id: USER_B, key_id: bRecord.key_id, public_key: bRecord.public_key },
      sender: intruder,
    });

    expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(false);
    expect(b.controller.state.error).toBe('sharing.owner_changed_title');
    expect(b.controller.isOpen(shared)).toBe(false);
    expect(b.controller.isOpen(bHolder)).toBe(true);
    const change = b.controller.state.ownerKeyChanged!;
    expect(change).toMatchObject({ vaultId: shared, ownerId: USER_A, ownerName: 'Alex' });
    const ownerKey = server.identities.get(USER_A)!.public_key;
    expect(change.before).toEqual(await b.controller.fingerprintOf(USER_A, ownerKey));
    expect(change.after).toEqual(
      await b.controller.fingerprintOf(USER_A, sharing.toBase64Url(intruder.publicKey)),
    );
    expect(change.after).not.toEqual(change.before);

    // Accepting that key opens nothing (it is not the vault's key) and is not remembered.
    expect(await b.controller.acceptOwnerKey()).toBe(false);
    expect(b.controller.state.error).toBe('sharing.error_envelope');
    expect(b.controller.isOpen(shared)).toBe(false);

    // With the real envelope back, B opens it without being asked.
    stored.envelopes[USER_B] = real;
    expect(await b.controller.openSharedVault(shared)).toBe(true);
    expect(b.controller.state.ownerKeyChanged).toBeNull();
    expect(titles(b)).toEqual(['Wi-Fi']);
  });

  it('shows the words of the keys the vault uses, not of the keys the server lists', async () => {
    const { server, a, b, aHolder, bHolder, shared } = await family();
    const aKey = sharing.toBase64Url((await identityIn(server, aHolder, A_PASSWORD)).publicKey);
    const bKey = sharing.toBase64Url((await identityIn(server, bHolder, B_PASSWORD)).publicKey);
    expect(a.controller.state.selectedVaultId).toBe(shared);
    expect(b.controller.state.selectedVaultId).toBe(shared);
    expect([a.controller.sealedKeyOf(USER_A), a.controller.sealedKeyOf(USER_B)]).toEqual([
      aKey,
      bKey,
    ]);
    expect([b.controller.sealedKeyOf(USER_A), b.controller.sealedKeyOf(USER_B)]).toEqual([
      aKey,
      bKey,
    ]);

    // Whoever controls the server lists other keys for both of them. Words
    // read from that listing would match whatever the server chose; the
    // people list keeps showing the keys the vault was sealed with.
    for (const userId of [USER_A, USER_B]) {
      const other = await sharing.createIdentity();
      server.identities.set(userId, {
        ...server.identities.get(userId)!,
        key_id: other.keyId,
        public_key: sharing.toBase64Url(other.publicKey),
      });
    }
    await a.controller.loadMembers();
    await b.controller.loadMembers();
    expect(b.controller.state.members?.owner.identity?.public_key).not.toBe(aKey);
    expect(b.controller.sealedKeyOf(USER_A)).toBe(aKey);
    expect(a.controller.sealedKeyOf(USER_B)).toBe(bKey);
    // Not a shared vault, or no vault shown: nothing to say.
    expect(a.controller.sealedKeyOf('f'.repeat(32))).toBeNull();
    expect(await a.controller.switchVault(aHolder)).toBe(true);
    expect(a.controller.sealedKeyOf(USER_A)).toBeNull();
  });

  it('asks again when the envelope changes between the prompt and the answer', async () => {
    const { server, b, shared } = await family();
    expect(await b.controller.lock('manual')).toBe(true);
    const stored = server.vaults.get(shared)!;
    const bRecord = server.identities.get(USER_B)!;
    const recipient = { user_id: USER_B, key_id: bRecord.key_id, public_key: bRecord.public_key };
    const swap = async () => {
      stored.envelopes[USER_B] = await sharing.sealVaultKey({
        vaultKey: sharing.newVaultKey(),
        vaultId: shared,
        epoch: stored.meta.credentials_epoch,
        recipient,
        sender: await sharing.createIdentity(),
      });
    };
    await swap();
    expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(false);
    const first = b.controller.state.ownerKeyChanged!.after;
    await swap();
    expect(await b.controller.acceptOwnerKey()).toBe(false);
    expect(b.controller.state.error).toBe('sharing.owner_changed_title');
    expect(b.controller.state.ownerKeyChanged!.after).not.toEqual(first);
    b.controller.dismissOwnerKeyChange();
    expect(b.controller.state.ownerKeyChanged).toBeNull();
  });

  it('carries a member through a real owner key change, keeping their unsaved edit', async () => {
    const { server, a, b, aHolder, shared } = await family();

    // A's sharing key can no longer be used (its record no longer matches the vault).
    const stray = await sharing.createIdentity();
    server.identities.set(USER_A, {
      ...server.identities.get(USER_A)!,
      key_id: stray.keyId,
      public_key: sharing.toBase64Url(stray.publicKey),
    });
    await a.controller.loadSharing();
    expect(a.controller.state.sharing.broken).toBe(true);
    expect(await a.controller.switchVault(aHolder)).toBe(true);
    expect(await a.controller.setUpSharing()).toBeNull();
    expect(a.controller.state.sharing.ready).toBe(true);

    // B edits while offline; A gives the vault a new key sealed with A's new key.
    b.shell.offline = true;
    b.controller.addEntry({ title: 'Spare key', password: 'synthetic-spare' });
    await b.controller.flush();
    expect(await a.controller.switchVault(shared)).toBe(true);
    expect(await a.controller.rotateKey()).toBeNull();

    // Back online, B is asked about the new owner key; the edit waits.
    b.shell.offline = false;
    void b.controller.retrySync();
    await until(() => b.controller.state.ownerKeyChanged !== null, 'B is asked about the key');
    expect(b.controller.state.ownerKeyChanged!.ownerId).toBe(USER_A);
    expect(noticeKeys(b)).not.toContain('sync.credentials_changed');

    expect(await b.controller.acceptOwnerKey()).toBe(true);
    expect(titles(b)).toEqual(['Spare key', 'Wi-Fi']);
    await b.controller.flush();
    await until(() => titles(a).includes('Spare key'), 'A gets the edit B made offline');

    // The new key is remembered: B opens it again without a prompt.
    expect(await b.controller.lock('manual')).toBe(true);
    expect(await b.controller.unlock(shared, B_PASSWORD)).toBe(true);
    expect(b.controller.state.ownerKeyChanged).toBeNull();
  });
});

describe('several open vaults', () => {
  it('switches between open vaults and locks them all together', async () => {
    const server = new FakeServer();
    const a = await person(server, USER_A);
    const personal = await newVault(a, 'Alex', A_PASSWORD);
    const work = await newVault(a, 'Work', WORK_PASSWORD);
    expect(a.controller.state.openVaultIds).toEqual([work, personal]);

    a.controller.addEntry({ title: 'VPN', password: 'synthetic-vpn' });
    expect(await a.controller.switchVault(personal)).toBe(true);
    expect(a.controller.state.selectedVaultId).toBe(personal);
    expect(titles(a)).toEqual([]);
    expect(a.controller.state.unsavedVaultIds).toEqual([]);

    a.controller.addEntry({ title: 'Bank', password: 'synthetic-bank' });
    expect(a.controller.state.unsavedVaultIds).toEqual([personal]);
    a.controller.showUnlock();
    expect(a.controller.state.screen).toBe('unlock');
    a.controller.backToVault();
    expect(a.controller.state.screen).toBe('unlocked');

    expect(await a.controller.lock('manual')).toBe(true);
    expect(a.controller.state.openVaultIds).toEqual([]);
    expect(a.controller.state.screen).toBe('unlock');
    expect(await a.controller.unlock(work, WORK_PASSWORD)).toBe(true);
    expect(titles(a)).toEqual(['VPN']);
    expect(await a.controller.unlock(personal, A_PASSWORD)).toBe(true);
    expect(titles(a)).toEqual(['Bank']);
    expect(a.controller.state.openVaultIds).toEqual([personal, work]);
  });

  it('pulls a vault changed elsewhere while it waited in the background', async () => {
    const server = new FakeServer();
    const a = await person(server, USER_A);
    const personal = await newVault(a, 'Alex', A_PASSWORD);
    const work = await newVault(a, 'Work', WORK_PASSWORD);
    await a.controller.switchVault(personal);

    const laptop = await person(server, USER_A);
    expect(await laptop.controller.unlock(work, WORK_PASSWORD)).toBe(true);
    laptop.controller.addEntry({ title: 'From the laptop', password: 'synthetic' });
    await laptop.controller.flush();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(await a.controller.switchVault(work)).toBe(true);
    await until(() => titles(a).includes('From the laptop'), 'the background vault is pulled');
  });
});

describe('AutoOpen', () => {
  it('opens the vaults a vault names, and those they name, in the background', async () => {
    const server = new FakeServer();
    const a = await person(server, USER_A);
    const linked = await newVault(a, 'Linked', LINKED_PASSWORD);
    const keyFileVault = await newVault(a, 'Key file', 'granite river steadily flows 5 cold miles');
    const work = await newVault(a, 'Work', WORK_PASSWORD);
    const link = (target: string, password: string, userName = '') => {
      const group =
        a.controller.state.groups?.children.find((g) => g.name === 'AutoOpen')?.id ??
        a.controller.createGroup(null, { name: 'AutoOpen' })!;
      const id = a.controller.addEntry({
        title: 'Linked vault',
        url: vault.vaultUrl(target),
        password,
        userName,
      })!;
      a.controller.moveEntries([id], group);
    };
    link(linked, LINKED_PASSWORD); // in Work
    const personal = await newVault(a, 'Alex', A_PASSWORD);
    link(work, WORK_PASSWORD);
    link(work, 'the second entry for a vault is skipped');
    link('f'.repeat(32), 'no such vault');
    link(keyFileVault, '', 'secret.keyx'); // KeePassXC opens it with a key file; a browser cannot
    expect(await a.controller.lock('manual')).toBe(true);

    expect(await a.controller.unlock(personal, A_PASSWORD)).toBe(true);
    expect(a.controller.state.selectedVaultId).toBe(personal);
    expect(new Set(a.controller.state.openVaultIds)).toEqual(new Set([personal, work, linked]));
    expect(a.controller.state.notices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'autoopen.failed', params: { count: 1 } }),
        expect.objectContaining({ key: 'autoopen.key_file', params: { count: 1 } }),
      ]),
    );
    expect(a.controller.state.error).toBeNull();
  });

  it('opens a shared vault an AutoOpen entry names with the sharing key', async () => {
    const { server, b, bHolder, shared } = await family();
    expect(await b.controller.switchVault(bHolder)).toBe(true);
    const group = b.controller.createGroup(null, { name: 'AutoOpen' })!;
    const id = b.controller.addEntry({
      title: 'Family',
      url: vault.vaultUrl(shared),
      password: '-',
    })!;
    b.controller.moveEntries([id], group);
    expect(await b.controller.lock('manual')).toBe(true);
    expect(await b.controller.unlock(bHolder, B_PASSWORD)).toBe(true);
    expect(b.controller.isOpen(shared)).toBe(true);
    expect(b.controller.state.selectedVaultId).toBe(bHolder);
    expect(server.vaults.has(shared)).toBe(true);
  });

  it('follows a haskp://vault link to an open or closed vault', async () => {
    const a = await person(new FakeServer(), USER_A);
    const work = await newVault(a, 'Work', WORK_PASSWORD);
    const personal = await newVault(a, 'Alex', A_PASSWORD);
    expect(a.controller.openVaultLink(work)).toBe(true);
    await until(() => a.controller.state.selectedVaultId === work, 'the open vault is shown');
    expect(a.controller.openVaultLink('e'.repeat(32))).toBe(false);
    expect(await a.controller.lock('manual')).toBe(true);
    expect(a.controller.openVaultLink(personal)).toBe(true);
    expect(a.controller.state).toMatchObject({ screen: 'unlock', selectedVaultId: personal });
  });
});

describe('converting and rotating', () => {
  it('shares an existing vault: from then on it opens with the sharing key, not its old password', async () => {
    const server = new FakeServer();
    const a = await person(server, USER_A);
    const holder = await holderFor(a, 'Alex', A_PASSWORD);
    const travel = await newVault(a, 'Travel', WORK_PASSWORD);
    a.controller.addEntry({ title: 'Airline', password: 'synthetic-airline' });
    expect(await a.controller.shareVault()).toBeNull();
    expect(a.controller.isShared(travel)).toBe(true);
    const stored = server.vaults.get(travel)!;
    expect(stored.meta.credentials_epoch).toBe(1);
    expect(Object.keys(stored.envelopes)).toEqual([USER_A]);
    expect(await a.controller.shareVault()).toBe('sharing.already_shared');

    expect(await a.controller.switchVault(holder)).toBe(true);
    expect(await a.controller.shareVault()).toBe('sharing.error_identity_vault');
    expect(await a.controller.stopSharing()).toBe('sharing.stop_has_shared');

    expect(await a.controller.lock('manual')).toBe(true);
    expect(await a.controller.unlock(travel, WORK_PASSWORD)).toBe(false);
    expect(a.controller.state.error).toBe('unlock.wrong_password');
    expect(await a.controller.unlock(travel, A_PASSWORD)).toBe(true);
    expect(titles(a)).toEqual(['Airline']);
  });

  it('rotates the key on request, and the owner’s envelope must come from the owner', async () => {
    const { server, a, shared } = await family();
    expect(await a.controller.switchVault(shared)).toBe(true);
    expect(await a.controller.rotateKey()).toBeNull();
    const stored = server.vaults.get(shared)!;
    expect(stored.meta.credentials_epoch).toBe(1);
    expect(Object.keys(stored.envelopes).sort()).toEqual([USER_A, USER_B].sort());

    // An owner envelope sealed by another key is refused.
    expect(await a.controller.lock('manual')).toBe(true);
    const aRecord = server.identities.get(USER_A)!;
    stored.envelopes[USER_A] = await sharing.sealVaultKey({
      vaultKey: sharing.newVaultKey(),
      vaultId: shared,
      epoch: stored.meta.credentials_epoch,
      recipient: { user_id: USER_A, key_id: aRecord.key_id, public_key: aRecord.public_key },
      sender: await sharing.createIdentity(),
    });
    expect(await a.controller.unlock(shared, A_PASSWORD)).toBe(false);
    expect(a.controller.state.error).toBe('sharing.error_envelope');
  });

  it('needs a sharing key first, and keeps one per user', async () => {
    const a = await person(new FakeServer(), USER_A);
    await newVault(a, 'Alex', A_PASSWORD);
    expect(await a.controller.createSharedVault('Family')).toBe('sharing.needs_key');
    expect(await a.controller.shareVault()).toBe('sharing.needs_key');
    expect(await a.controller.setUpSharing()).toBeNull();
    expect(await a.controller.setUpSharing()).toBe('sharing.error_identity_exists');
    expect(a.controller.state.sharing.fingerprint).toHaveLength(5);
    expect(await a.controller.createSharedVault('  ')).toBe('create.name_required');
    expect(await a.controller.stopSharing()).toBeNull();
    expect(a.controller.state.sharing.identity).toBeNull();
  });
});

describe('the card', () => {
  it('opens a shared vault through the vault keeping the key, and writes nothing', async () => {
    const { server, b, shared } = await family();
    const card = await person(server, USER_B, shared);
    const before = card.shell.received.length;
    expect(await card.controller.unlock(shared, B_PASSWORD)).toBe(true);
    expect(card.controller.state.selectedVaultId).toBe(shared);
    expect(titles(card)).toEqual(['Wi-Fi']);
    const sent = card.shell.received.slice(before) as { type: string }[];
    expect(sent.some((message) => message.type === 'upload')).toBe(false);
    expect(card.shell.refused).toEqual([]);
    expect(b.controller.isOpen(shared)).toBe(true);
  });
});

describe('group containers (KeeShare)', () => {
  it('exports a group with its own password and merges it into another vault', async () => {
    const a = await person(new FakeServer(), USER_A);
    await newVault(a, 'Alex', A_PASSWORD);
    const group = a.controller.createGroup(null, { name: 'Family' })!;
    const entry = a.controller.addEntry({
      title: 'Streaming',
      userName: 'family@example.com',
      password: 'synthetic-stream',
    })!;
    a.controller.moveEntries([entry], group);

    expect(await a.controller.exportGroupContainer(group, 'short', 'short')).toBe(
      'create.too_weak',
    );
    expect(await a.controller.exportGroupContainer(group, CONTAINER_PASSWORD, 'other')).toBe(
      'create.mismatch',
    );
    expect(
      await a.controller.exportGroupContainer(group, CONTAINER_PASSWORD, CONTAINER_PASSWORD),
    ).toBeNull();
    const file = a.downloads.at(-1)!;
    expect(file.name).toBe('Family.kdbx');

    await newVault(a, 'Work', WORK_PASSWORD);
    const target = a.controller.createGroup(null, { name: 'From Alex' })!;
    expect(await a.controller.importGroupContainer(file.data, WORK_PASSWORD, target)).toBe(
      'unlock.wrong_password',
    );
    expect(
      await a.controller.importGroupContainer(new ArrayBuffer(16), CONTAINER_PASSWORD, target),
    ).toBe('keeshare.not_container');
    const summary = await a.controller.importGroupContainer(file.data, CONTAINER_PASSWORD, target);
    expect(summary).toMatchObject({ added: 1 });
    const imported = a.controller.state.entries.find((item) => item.title === 'Streaming')!;
    expect(imported.groupId).toBe(target);
    expect(a.controller.readField(imported.id, 'Password')).toBe('synthetic-stream');

    // The same container again changes nothing (entries are matched by UUID).
    const again = await a.controller.importGroupContainer(file.data, CONTAINER_PASSWORD, target);
    expect(again).toMatchObject({ added: 0, updated: 0 });
    await a.controller.flush();
    expect(a.controller.state.unsavedVaultIds).toEqual([]);
  });
});

describe('BrowserRestrictKey', () => {
  it('saves the one browser that sees a group', async () => {
    const a = await person(new FakeServer(), USER_A);
    await newVault(a, 'Alex', A_PASSWORD);
    const group = a.controller.createGroup(null, { name: 'Work' })!;
    expect(a.controller.updateGroup(group, { restrictKey: 'device-1' })).toBe(true);
    const node = a.controller.state.groups!.children.find((g) => g.id === group)!;
    expect(node.restrictKey).toBe('device-1');
    expect(a.controller.updateGroup(group, { restrictKey: '' })).toBe(true);
    expect(a.controller.state.groups!.children.find((g) => g.id === group)!.restrictKey).toBe('');
  });
});

describe('I2: nothing secret leaves the frame', () => {
  it('sends envelopes and public keys only, never a password, a vault key or a private key', async () => {
    const { server, a, b, aHolder, bHolder, shared } = await family();
    expect(await a.controller.removeMember(USER_B)).toBeNull();

    const aIdentity = await identityIn(server, aHolder, A_PASSWORD);
    const bIdentity = await identityIn(server, bHolder, B_PASSWORD);
    const vaultKey = await sharing.openVaultKey({
      envelope: server.vaults.get(shared)!.envelopes[USER_A]!,
      vaultId: shared,
      userId: USER_A,
      identity: aIdentity,
    });
    const secrets = [
      A_PASSWORD,
      B_PASSWORD,
      'synthetic-wifi-secret',
      sharing.vaultKeyPassword(vaultKey),
      sharing.toBase64Url(aIdentity.privateKey),
      sharing.toBase64Url(bIdentity.privateKey),
    ];
    const asText = (message: unknown) =>
      JSON.stringify(message, (_key, value: unknown) =>
        value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? '[bytes]' : value,
      );
    for (const p of [a, b]) {
      expect(p.shell.invalid).toEqual([]);
      for (const message of p.shell.received) {
        const text = asText(message);
        for (const secret of secrets) expect(text).not.toContain(secret);
      }
    }
    const identitySet = a.shell.received.find(
      (m) => (m as { command?: string }).command === 'sharing/identity/set',
    ) as { payload: Record<string, unknown> };
    expect(Object.keys(identitySet.payload).sort()).toEqual(['key_id', 'public_key', 'vault_id']);
  });
});
