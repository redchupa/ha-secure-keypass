/**
 * The vault list as the extension reads it from Home Assistant (M9): the
 * user, their sharing key record and each vault's share, checked field by
 * field. A shared vault the extension cannot read is left out, never offered
 * as a vault that opens with a password.
 */
import { describe, expect, it } from 'vitest';
import { HaApi, toSharingKey } from '../src/offscreen/ha-api';

const VAULT = 'a'.repeat(32);
const SHARED = 'c'.repeat(32);
const USER = '1'.repeat(32);
const OWNER = '2'.repeat(32);
const ENVELOPE = {
  key_id: '0123456789abcdef',
  sender_key_id: 'fedcba9876543210',
  sender_public_key: 'S'.repeat(43),
  epoch: 3,
  enc: 'E'.repeat(43),
  ct: 'C'.repeat(64),
};
const IDENTITY = { key_id: '0123456789abcdef', public_key: 'P'.repeat(43), vault_id: VAULT };

function apiAnswering(body: unknown): HaApi {
  const auth = {
    grant: async () => ({
      servers: ['https://ha.example.com'],
      accessToken: 'token',
      deviceId: null,
    }),
    unauthorized: () => undefined,
  };
  return new HaApi(
    auth,
    '1.0.0',
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

const plain = { vault_id: VAULT, label: 'Personal', revision: 4, credentials_epoch: 1 };
const shared = {
  vault_id: SHARED,
  label: 'Family',
  revision: 2,
  credentials_epoch: 3,
  owner_user_id: OWNER,
  share: { role: 'member', envelope: ENVELOPE },
};

describe('vault list (M9)', () => {
  it('reads the user, their sharing key record and each vault’s share', async () => {
    const list = await apiAnswering({
      vaults: [plain, shared],
      lock_seq: 5,
      user_id: USER,
      identity: IDENTITY,
    }).listVaults();
    expect(list).toEqual({
      vaults: [plain, { ...shared, share: { role: 'member', envelope: ENVELOPE } }],
      lockSeq: 5,
      userId: USER,
      identity: IDENTITY,
      look: null,
    });
  });

  it('reads the account look (M11 step 4) and drops one that is not', async () => {
    const look = {
      theme: 'midnight',
      theme_light: 'paper',
      theme_dark: 'midnight',
      density: 'compact',
      compact: false,
      custom_themes: [],
    };
    expect((await apiAnswering({ vaults: [], lock_seq: 0, look }).listVaults()).look).toEqual(look);
    for (const bad of [{ ...look, theme: 'url(x)' }, { ...look, custom_themes: 'x' }, 'x']) {
      expect((await apiAnswering({ vaults: [], lock_seq: 0, look: bad }).listVaults()).look).toBe(
        null,
      );
    }
  });

  it('keeps a share whose envelope is still on its way (null)', async () => {
    const waiting = { ...shared, share: { role: 'member', envelope: null } };
    const { vaults } = await apiAnswering({ vaults: [waiting], lock_seq: 0 }).listVaults();
    expect(vaults[0]?.share).toEqual({ role: 'member', envelope: null });
  });

  it('leaves out a shared vault it cannot read instead of offering it as a plain one', async () => {
    for (const share of [
      { role: 'admin', envelope: ENVELOPE },
      { role: 'member', envelope: { ...ENVELOPE, extra: 1 } },
      { role: 'member', envelope: { ...ENVELOPE, ct: 'short' } },
      'member',
      [],
    ]) {
      const { vaults } = await apiAnswering({
        vaults: [plain, { ...shared, share }],
        lock_seq: 0,
      }).listVaults();
      expect(
        vaults.map((vault) => vault.vault_id),
        JSON.stringify(share),
      ).toEqual([VAULT]);
    }
  });

  it('drops a malformed user, owner or sharing key record (an older integration has none)', async () => {
    const list = await apiAnswering({
      vaults: [{ ...plain, owner_user_id: 'not-a-user' }],
      lock_seq: 0,
      user_id: 'Alice',
      identity: { ...IDENTITY, vault_id: '../x' },
    }).listVaults();
    expect(list.userId).toBeNull();
    expect(list.identity).toBeNull();
    expect(list.vaults[0]).not.toHaveProperty('owner_user_id');

    const older = await apiAnswering({ vaults: [plain], lock_seq: 0 }).listVaults();
    expect(older).toMatchObject({ userId: null, identity: null });
  });

  it('accepts only a well-formed sharing key record', () => {
    expect(toSharingKey(IDENTITY)).toEqual(IDENTITY);
    expect(toSharingKey({ ...IDENTITY, extra: 'kept out' })).toEqual(IDENTITY);
    for (const bad of [
      null,
      'key',
      { ...IDENTITY, key_id: 'ABCDEF0123456789' },
      { ...IDENTITY, public_key: 'P'.repeat(42) },
      { ...IDENTITY, vault_id: VAULT.toUpperCase() },
      { key_id: IDENTITY.key_id, public_key: IDENTITY.public_key },
    ]) {
      expect(toSharingKey(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
