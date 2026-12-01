/** Entry list model used by the panel table. */
import { describe, expect, it } from 'vitest';
import {
  createEntry,
  createVault,
  deleteEntry,
  entryField,
  isHttpUrl,
  openVault,
  makeCredentials,
  saveVault,
  summarizeEntries,
  updateEntry,
  findEntryById,
} from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

describe('entries', () => {
  it('lists entries without passwords and hides the recycle bin', async () => {
    const db = createVault({ name: 'Test', password: TEST_PASSWORD, kdf: FAST_KDF });
    const first = createEntry(db, {
      title: 'Example',
      userName: 'user@example.com',
      password: 'hunter2',
      url: 'https://example.com/login',
      notes: 'note',
    });
    const second = createEntry(db, { title: 'Router', password: '' });
    const rows = summarizeEntries(db);
    expect(rows.map((row) => row.title).sort()).toEqual(['Example', 'Router']);
    const example = rows.find((row) => row.id === first)!;
    expect(example).toMatchObject({
      userName: 'user@example.com',
      url: 'https://example.com/login',
      notes: 'note',
      hasPassword: true,
    });
    expect(JSON.stringify(rows)).not.toContain('hunter2');
    expect(example.created).toBeGreaterThan(0);
    expect(rows.find((row) => row.id === second)!.hasPassword).toBe(false);

    expect(deleteEntry(db, first)).toBe(true);
    expect(summarizeEntries(db).map((row) => row.id)).toEqual([second]);
    // KeePass semantics: the entry is in the recycle bin, not gone.
    const bin = db.getGroup(db.meta.recycleBinUuid!)!;
    expect(bin.entries.map((entry) => entry.uuid.id)).toEqual([first]);
    expect(findEntryById(db, first)).toBeUndefined();

    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    expect(summarizeEntries(reopened).map((row) => row.id)).toEqual([second]);
  });

  it('updates fields and keeps history', () => {
    const db = createVault({ name: 'Test', password: TEST_PASSWORD, kdf: FAST_KDF });
    const id = createEntry(db, { title: 'Mail', password: 'old' });
    expect(updateEntry(db, id, { password: 'new', userName: 'me' })).toBe(true);
    expect(entryField(db, id, 'Password')).toBe('new');
    expect(entryField(db, id, 'UserName')).toBe('me');
    expect(findEntryById(db, id)!.history).toHaveLength(1);
    expect(updateEntry(db, 'missing', { title: 'x' })).toBe(false);
  });

  it('links only http(s) addresses', () => {
    expect(isHttpUrl('https://example.com')).toBe(true);
    expect(isHttpUrl('http://192.0.2.1:8080')).toBe(true);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('example.com')).toBe(false);
    expect(isHttpUrl('ftp://example.com')).toBe(false);
  });
});
