/**
 * Shared vaults (M9): HPKE against the RFC 9180 test vectors, sharing keys,
 * envelopes, pins and owner checks.
 */
import { describe, expect, it } from 'vitest';
import {
  HpkeError,
  hkdfExpand,
  hkdfExtract,
  open,
  publicKeyOf,
  seal,
  setupRecipient,
  setupSender,
} from '../src/sharing/hpke';
import {
  checkOwner,
  createIdentity,
  encodeEnvelopes,
  fingerprint,
  fromBase64Url,
  isEnvelope,
  keyIdOf,
  newVaultKey,
  openVaultKey,
  publicInfo,
  readIdentity,
  readShare,
  readTrust,
  sealForMembers,
  sealVaultKey,
  shareAfterRotation,
  SharingError,
  toBase64Url,
  trustOwner,
  vaultKeyPassword,
  verifyIdentity,
  writeIdentity,
  writeShare,
  type Envelope,
  type ShareRecord,
} from '../src/sharing/index';
import { createVault, openVault, saveVault } from '../src/vault/kdbx';
import { FAST_KDF, hex } from './helpers';

const fromHex = (text: string) => new Uint8Array(text.match(/../g)!.map((b) => parseInt(b, 16)));

// RFC 9180 appendix A.1: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM.
const INFO = '4f6465206f6e2061204772656369616e2055726e';
const PT = '4265617574792069732074727574682c20747275746820626561757479';
const AAD0 = '436f756e742d30';

const A11_BASE = {
  pkEm: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
  skEm: '52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736',
  pkRm: '3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d',
  skRm: '4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8',
  enc: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
  sharedSecret: 'fe0e18c9f024ce43799ae393c7e8fe8fce9d218875e8227b0187c04e7d2ea1fc',
  secret: '12fff91991e93b48de37e7daddb52981084bd8aa64289c3788471d9a9712f397',
  key: '4531685d41d65f03dc48f6b8302c05b0',
  baseNonce: '56d890e5accaaf011cff4b7d',
  exporterSecret: '45ff1c2e220db587171952c0592d5f5ebe103f1561a2614e38f2ffd47e99e3f8',
  ct: 'f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a',
};

const A13_AUTH = {
  pkEm: '23fb952571a14a25e3d678140cd0e5eb47a0961bb18afcf85896e5453c312e76',
  skEm: 'ff4442ef24fbc3c1ff86375b0be1e77e88a0de1e79b30896d73411c5ff4c3518',
  pkRm: '1632d5c2f71c2b38d0a8fcc359355200caa8b1ffdf28618080466c909cb69b2e',
  skRm: 'fdea67cf831f1ca98d8e27b1f6abeb5b7745e9d35348b80fa407ff6958f9137e',
  pkSm: '8b0c70873dc5aecb7f9ee4e62406a397b350e57012be45cf53b7105ae731790b',
  skSm: 'dc4a146313cce60a278a5323d321f051c5707e9c45ba21a3479fecdf76fc69dd',
  enc: '23fb952571a14a25e3d678140cd0e5eb47a0961bb18afcf85896e5453c312e76',
  sharedSecret: '2d6db4cf719dc7293fcbf3fa64690708e44e2bebc81f84608677958c0d4448a7',
  secret: '56c62333d9d9f7767f5b083fdfce0aa7e57e301b74029bb0cffa7331385f1dda',
  key: 'b062cb2c4dd4bca0ad7c7a12bbc341e6',
  baseNonce: 'a1bc314c1942ade7051ffed0',
  exporterSecret: 'ee1a093e6e1c393c162ea98fdf20560c75909653550540a2700511b65c88c6f1',
  ct: '5fd92cc9d46dbf8943e72a07e42f363ed5f721212cd90bcfd072bfd9f44e06b80fd17824947496e21b680c141b',
};

const VAULT_ID = 'a'.repeat(32);
const OWNER_ID = '1'.repeat(32);
const MEMBER_ID = '2'.repeat(32);
const OTHER_ID = '3'.repeat(32);

describe('HKDF from HMAC (RFC 5869)', () => {
  it('matches WebCrypto HKDF for empty and non-empty salts', async () => {
    for (const salt of [new Uint8Array(0), new Uint8Array([1, 2, 3, 4, 5])]) {
      const ikm = new Uint8Array(22).fill(0x0b);
      const info = new TextEncoder().encode('haskp test');
      const ours = await hkdfExpand(await hkdfExtract(salt, ikm), info, 42);
      const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
      const theirs = new Uint8Array(
        await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, 42 * 8),
      );
      expect(hex(ours)).toBe(hex(theirs));
    }
  });

  it('passes RFC 5869 test case 1', async () => {
    const prk = await hkdfExtract(
      fromHex('000102030405060708090a0b0c'),
      new Uint8Array(22).fill(0x0b),
    );
    expect(hex(prk)).toBe('077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5');
    const okm = await hkdfExpand(prk, fromHex('f0f1f2f3f4f5f6f7f8f9'), 42);
    expect(hex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });
});

describe('HPKE (RFC 9180 appendix A.1)', () => {
  it('derives the public keys of the vector keys', async () => {
    expect(hex(await publicKeyOf(fromHex(A11_BASE.skRm)))).toBe(A11_BASE.pkRm);
    expect(hex(await publicKeyOf(fromHex(A13_AUTH.skSm)))).toBe(A13_AUTH.pkSm);
  });

  it('A.1.1 base mode: every key schedule value and the first ciphertext', async () => {
    const v = A11_BASE;
    const { enc, context } = await setupSender({
      recipientPublicKey: fromHex(v.pkRm),
      info: fromHex(INFO),
      ephemeral: { privateKey: fromHex(v.skEm), publicKey: fromHex(v.pkEm) },
    });
    expect(hex(enc)).toBe(v.enc);
    expect(hex(context.sharedSecret)).toBe(v.sharedSecret);
    expect(hex(context.secret)).toBe(v.secret);
    expect(hex(context.key)).toBe(v.key);
    expect(hex(context.baseNonce)).toBe(v.baseNonce);
    expect(hex(context.exporterSecret)).toBe(v.exporterSecret);

    const sealed = await seal({
      recipientPublicKey: fromHex(v.pkRm),
      info: fromHex(INFO),
      aad: fromHex(AAD0),
      plaintext: fromHex(PT),
      ephemeral: { privateKey: fromHex(v.skEm), publicKey: fromHex(v.pkEm) },
    });
    expect(hex(sealed.ct)).toBe(v.ct);

    const receiver = await setupRecipient({
      enc: fromHex(v.enc),
      recipientPrivateKey: fromHex(v.skRm),
      info: fromHex(INFO),
    });
    expect(hex(receiver.key)).toBe(v.key);
    const pt = await open({
      enc: fromHex(v.enc),
      ct: fromHex(v.ct),
      aad: fromHex(AAD0),
      recipientPrivateKey: fromHex(v.skRm),
      info: fromHex(INFO),
    });
    expect(hex(pt)).toBe(PT);
  });

  it('A.1.3 auth mode: every key schedule value and the first ciphertext', async () => {
    const v = A13_AUTH;
    const ephemeral = { privateKey: fromHex(v.skEm), publicKey: fromHex(v.pkEm) };
    const { enc, context } = await setupSender({
      recipientPublicKey: fromHex(v.pkRm),
      senderPrivateKey: fromHex(v.skSm),
      info: fromHex(INFO),
      ephemeral,
    });
    expect(hex(enc)).toBe(v.enc);
    expect(hex(context.sharedSecret)).toBe(v.sharedSecret);
    expect(hex(context.secret)).toBe(v.secret);
    expect(hex(context.key)).toBe(v.key);
    expect(hex(context.baseNonce)).toBe(v.baseNonce);
    expect(hex(context.exporterSecret)).toBe(v.exporterSecret);

    const sealed = await seal({
      recipientPublicKey: fromHex(v.pkRm),
      senderPrivateKey: fromHex(v.skSm),
      info: fromHex(INFO),
      aad: fromHex(AAD0),
      plaintext: fromHex(PT),
      ephemeral,
    });
    expect(hex(sealed.ct)).toBe(v.ct);

    const pt = await open({
      enc: fromHex(v.enc),
      ct: fromHex(v.ct),
      aad: fromHex(AAD0),
      recipientPrivateKey: fromHex(v.skRm),
      senderPublicKey: fromHex(v.pkSm),
      info: fromHex(INFO),
    });
    expect(hex(pt)).toBe(PT);
  });

  it('refuses a wrong sender, a changed info, a changed ciphertext and a small-order key', async () => {
    const v = A13_AUTH;
    const base = {
      enc: fromHex(v.enc),
      ct: fromHex(v.ct),
      aad: fromHex(AAD0),
      recipientPrivateKey: fromHex(v.skRm),
      senderPublicKey: fromHex(v.pkSm),
      info: fromHex(INFO),
    };
    await expect(open({ ...base, senderPublicKey: fromHex(A11_BASE.pkRm) })).rejects.toThrow(
      HpkeError,
    );
    await expect(open({ ...base, info: new Uint8Array([1]) })).rejects.toThrow('open_failed');
    const ct = fromHex(v.ct);
    ct[0] = ct[0]! ^ 1;
    await expect(open({ ...base, ct })).rejects.toThrow('open_failed');
    // Without the sender (base mode) the auth ciphertext does not open either.
    const { senderPublicKey: _dropped, ...noSender } = base;
    await expect(open(noSender)).rejects.toThrow('open_failed');
    // The all-zero point (small order) is refused, never used.
    await expect(open({ ...base, senderPublicKey: new Uint8Array(32) })).rejects.toThrow('bad_key');
  });
});

describe('sharing keys', () => {
  it('creates an identity whose halves and key id match, and stores it in a vault', async () => {
    const identity = await createIdentity(new Date('2026-12-05T00:00:00Z'));
    expect(identity.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(identity.keyId).toBe(await keyIdOf(identity.publicKey));
    expect(await verifyIdentity(identity)).toBe(true);

    const db = createVault({ name: 'Personal', password: 'pw', kdf: FAST_KDF });
    writeIdentity(db, identity);
    const reopened = await openVault(await saveVault(db), db.credentials);
    const read = readIdentity(reopened)!;
    expect(read.keyId).toBe(identity.keyId);
    expect(hex(read.privateKey)).toBe(hex(identity.privateKey));
    expect(read.created).toBe('2026-12-05T00:00:00.000Z');
    expect(await verifyIdentity(read)).toBe(true);
  });

  it('derives key ids like the server (the vector in tests/test_m9_server.py)', async () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    expect(await keyIdOf(key)).toBe('341535de489e909e');
  });

  it('notices a damaged identity', async () => {
    const identity = await createIdentity();
    const other = await createIdentity();
    expect(await verifyIdentity({ ...identity, publicKey: other.publicKey })).toBe(false);
    expect(await verifyIdentity({ ...identity, keyId: other.keyId })).toBe(false);
    const db = createVault({ name: 'x', password: 'pw', kdf: FAST_KDF });
    db.meta.customData.set('HASKP_IDENTITY', { value: '{"v":1,"key_id":"zz"}' });
    expect(readIdentity(db)).toBeNull();
    db.meta.customData.set('HASKP_IDENTITY', { value: 'not json' });
    expect(readIdentity(db)).toBeNull();
  });

  it('names a key with five words that depend on the user and the key', async () => {
    const identity = await createIdentity();
    const words = await fingerprint(OWNER_ID, identity.publicKey);
    expect(words).toHaveLength(5);
    expect(await fingerprint(OWNER_ID, identity.publicKey)).toEqual(words);
    expect(await fingerprint(MEMBER_ID, identity.publicKey)).not.toEqual(words);
    // Fixed input, fixed words (the algorithm must not drift between clients).
    const fixed = await fingerprint(OWNER_ID, new Uint8Array(32).fill(7));
    expect(fixed).toEqual(await fingerprint(OWNER_ID, new Uint8Array(32).fill(7)));
    expect(fixed.every((word) => /^[a-z-]+$/.test(word))).toBe(true);
  });
});

describe('vault key envelopes', () => {
  it('seals to a member who opens it with their identity only', async () => {
    const owner = await createIdentity();
    const member = await createIdentity();
    const vaultKey = newVaultKey();
    const envelope = await sealVaultKey({
      vaultKey,
      vaultId: VAULT_ID,
      epoch: 3,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: owner,
    });
    expect(isEnvelope(envelope)).toBe(true);
    expect(envelope.key_id).toBe(member.keyId);
    expect(envelope.sender_key_id).toBe(owner.keyId);
    // Ciphertext and public keys only.
    const wire = JSON.stringify(envelope);
    expect(wire).not.toContain(toBase64Url(vaultKey));
    expect(wire).not.toContain(toBase64Url(member.privateKey));
    expect(wire).not.toContain(toBase64Url(owner.privateKey));

    const opened = await openVaultKey({
      envelope,
      vaultId: VAULT_ID,
      userId: MEMBER_ID,
      identity: member,
    });
    expect(hex(opened)).toBe(hex(vaultKey));
  });

  it('is bound to the vault, the epoch, the member and the sender', async () => {
    const owner = await createIdentity();
    const member = await createIdentity();
    const stranger = await createIdentity();
    const envelope = await sealVaultKey({
      vaultKey: newVaultKey(),
      vaultId: VAULT_ID,
      epoch: 1,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: owner,
    });
    const opening = { envelope, vaultId: VAULT_ID, userId: MEMBER_ID, identity: member };
    await expect(openVaultKey({ ...opening, vaultId: 'b'.repeat(32) })).rejects.toThrow(
      'envelope_failed',
    );
    await expect(openVaultKey({ ...opening, envelope: { ...envelope, epoch: 2 } })).rejects.toThrow(
      'envelope_failed',
    );
    await expect(openVaultKey({ ...opening, userId: OTHER_ID })).rejects.toThrow('envelope_failed');
    // A server that swaps in another sender key cannot make it open.
    const swapped: Envelope = {
      ...envelope,
      sender_key_id: stranger.keyId,
      sender_public_key: toBase64Url(stranger.publicKey),
    };
    await expect(openVaultKey({ ...opening, envelope: swapped })).rejects.toThrow(
      'envelope_failed',
    );
    // Someone else's identity is told apart before any crypto.
    await expect(openVaultKey({ ...opening, identity: stranger })).rejects.toThrow(
      'wrong_recipient',
    );
    await expect(
      openVaultKey({ ...opening, envelope: { ...envelope, ct: 'x' } as Envelope }),
    ).rejects.toThrow(SharingError);
  });

  it('opens a shared KDBX with the vault key as its password', async () => {
    const vaultKey = newVaultKey();
    const password = vaultKeyPassword(vaultKey);
    expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const db = createVault({ name: 'Family', password, kdf: FAST_KDF });
    const bytes = await saveVault(db);
    const owner = await createIdentity();
    const member = await createIdentity();
    const envelope = await sealVaultKey({
      vaultKey,
      vaultId: VAULT_ID,
      epoch: 0,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: owner,
    });
    const opened = await openVaultKey({
      envelope,
      vaultId: VAULT_ID,
      userId: MEMBER_ID,
      identity: member,
    });
    const { makeCredentials } = await import('../src/vault/kdbx');
    const reopened = await openVault(bytes, makeCredentials(vaultKeyPassword(opened)));
    expect(reopened.meta.name).toBe('Family');
  });

  it('encodes envelopes for the upload header', async () => {
    const owner = await createIdentity();
    const envelope = await sealVaultKey({
      vaultKey: newVaultKey(),
      vaultId: VAULT_ID,
      epoch: 0,
      recipient: { user_id: OWNER_ID, ...publicInfo(owner) },
      sender: owner,
    });
    const header = encodeEnvelopes({ [OWNER_ID]: envelope });
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(header)));
    expect(decoded[OWNER_ID]).toEqual(envelope);
  });
});

describe('pins and rotation', () => {
  async function sharedVault() {
    const owner = await createIdentity();
    const member = await createIdentity();
    const db = createVault({
      name: 'Family',
      password: vaultKeyPassword(newVaultKey()),
      kdf: FAST_KDF,
    });
    const record: ShareRecord = {
      v: 1,
      vault_id: VAULT_ID,
      owner: { user_id: OWNER_ID, ...publicInfo(owner) },
      members: { [MEMBER_ID]: publicInfo(member) },
    };
    writeShare(db, record);
    return { owner, member, db, record };
  }

  it('keeps the share record in a KDBX 4.1 file so the newest record wins a merge', async () => {
    const { db, record, owner } = await sharedVault();
    expect(db.versionMinor).toBe(1);
    const saved = await saveVault(db);
    const remote = await openVault(saved, db.credentials);
    expect(readShare(remote)).toEqual(record);

    // A member's older copy merges with the owner's newer record: the owner's wins.
    const memberCopy = await openVault(saved, db.credentials);
    const newer: ShareRecord = { ...record, members: {} };
    // Within the same second: the replacement is still dated later.
    writeShare(remote, newer);
    const ownerBytes = await saveVault(remote);
    memberCopy.merge(await openVault(ownerBytes, db.credentials));
    expect(readShare(memberCopy)?.members).toEqual({});
    expect(readShare(memberCopy)?.owner.key_id).toBe(owner.keyId);
  });

  it('rejects damaged share records', async () => {
    const { db } = await sharedVault();
    db.meta.customData.set('HASKP_SHARE', { value: '{"v":1,"vault_id":"x"}' });
    expect(readShare(db)).toBeNull();
    db.meta.customData.set('HASKP_SHARE', {
      value: JSON.stringify({
        v: 1,
        vault_id: VAULT_ID,
        owner: { user_id: OWNER_ID, key_id: '0'.repeat(16), public_key: 'A'.repeat(43) },
        members: { ['__proto__']: { key_id: '0'.repeat(16), public_key: 'A'.repeat(43) } },
      }),
    });
    expect(readShare(db)).toBeNull();
  });

  it('seals a rotation to the pinned keys only and stops for a member without a pin', async () => {
    const { owner, member, record } = await sharedVault();
    const vaultKey = newVaultKey();
    const envelopes = await sealForMembers({
      vaultKey,
      vaultId: VAULT_ID,
      epoch: 4,
      ownerId: OWNER_ID,
      owner,
      memberIds: [MEMBER_ID],
      share: record,
    });
    expect(Object.keys(envelopes).sort()).toEqual([OWNER_ID, MEMBER_ID].sort());
    expect(envelopes[MEMBER_ID]!.key_id).toBe(member.keyId);
    expect(
      hex(
        await openVaultKey({
          envelope: envelopes[MEMBER_ID]!,
          vaultId: VAULT_ID,
          userId: MEMBER_ID,
          identity: member,
        }),
      ),
    ).toBe(hex(vaultKey));
    expect(
      hex(
        await openVaultKey({
          envelope: envelopes[OWNER_ID]!,
          vaultId: VAULT_ID,
          userId: OWNER_ID,
          identity: owner,
        }),
      ),
    ).toBe(hex(vaultKey));

    await expect(
      sealForMembers({
        vaultKey,
        vaultId: VAULT_ID,
        epoch: 4,
        ownerId: OWNER_ID,
        owner,
        memberIds: [MEMBER_ID, OTHER_ID],
        share: record,
      }),
    ).rejects.toThrow('not_pinned');

    const after = shareAfterRotation(VAULT_ID, OWNER_ID, owner, [], record);
    expect(after.members).toEqual({});
    expect(after.owner.key_id).toBe(owner.keyId);
  });

  it('pins the owner on first contact and refuses a different owner key later', async () => {
    const owner = await createIdentity();
    const impostor = await createIdentity();
    const member = await createIdentity();
    const personal = createVault({ name: 'Mine', password: 'pw', kdf: FAST_KDF });
    writeIdentity(personal, member);
    const envelope = await sealVaultKey({
      vaultKey: newVaultKey(),
      vaultId: VAULT_ID,
      epoch: 0,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: owner,
    });
    expect(checkOwner(readTrust(personal), member, OWNER_ID, envelope)).toBe('new');
    trustOwner(personal, OWNER_ID, envelope);
    expect(checkOwner(readTrust(personal), member, OWNER_ID, envelope)).toBe('trusted');

    const fake = await sealVaultKey({
      vaultKey: newVaultKey(),
      vaultId: VAULT_ID,
      epoch: 1,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: impostor,
    });
    expect(checkOwner(readTrust(personal), member, OWNER_ID, fake)).toBe('changed');

    const own = await sealVaultKey({
      vaultKey: newVaultKey(),
      vaultId: VAULT_ID,
      epoch: 0,
      recipient: { user_id: MEMBER_ID, ...publicInfo(member) },
      sender: member,
    });
    expect(checkOwner({}, member, MEMBER_ID, own)).toBe('self');

    const reopened = await openVault(await saveVault(personal), personal.credentials);
    expect(readTrust(reopened)[OWNER_ID]?.key_id).toBe(owner.keyId);
  });
});
