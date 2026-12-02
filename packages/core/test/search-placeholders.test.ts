/**
 * Search syntax and placeholders, rewritten from KeePassXC
 * tests/TestEntrySearcher.cpp and tests/TestEntry.cpp (GPL; synthetic data).
 */
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import { containsPlaceholder, isReference, resolvePlaceholders } from '../src/placeholders';
import { parseSearch, searchEntries } from '../src/search';
import { defaultTotp, totpAttributes } from '../src/totp';
import { createVault, uuidHex, type Kdbx, type KdbxEntry, type KdbxGroup } from '../src/vault';
import { FAST_KDF } from './helpers';

function newDb(): Kdbx {
  const db = createVault({ name: 'Root', password: 'x', kdf: FAST_KDF });
  return db;
}

function entry(db: Kdbx, group: KdbxGroup, fields: Record<string, string>): KdbxEntry {
  const e = db.createEntry(group);
  for (const [name, value] of Object.entries(fields)) {
    e.fields.set(name, name === 'Password' ? kdbxweb.ProtectedValue.fromString(value) : value);
  }
  return e;
}

function group(db: Kdbx, parent: KdbxGroup, name: string): KdbxGroup {
  return db.createGroup(parent, name);
}

describe('search (TestEntrySearcher::testSearch)', () => {
  const db = newDb();
  const root = db.getDefaultGroup();
  // The recycle bin kdbxweb creates has searching off; keep it out of the counts.
  const group1 = group(db, root, 'group1');
  const group11 = group(db, group1, 'group11');
  const group2 = group(db, root, 'group2');
  const group21 = group(db, group2, 'group21');
  const group211 = group(db, group21, 'group211');
  const group2111 = group(db, group211, 'group2111');
  const group3 = group(db, root, 'group3');
  group1.enableSearching = false;
  entry(db, root, { Title: 'test search term test' });
  entry(db, root, { Notes: 'test term test' });
  entry(db, group1, { UserName: 'test search term test' });
  entry(db, group11, { Notes: 'test search term test' });
  entry(db, group2111, { Title: 'test search term test' });
  entry(db, group2111, { Notes: 'test search test', UserName: 'user123', Password: 'testpass' });
  entry(db, group3, { URL: 'test search term test' });
  entry(db, group3, {
    Title: 'test search test 123',
    UserName: 'test@email.com',
    Password: 'realpass',
  });

  const count = (query: string, groupId?: string) =>
    searchEntries(db, query, { groupId: groupId ?? null }).length;

  it('matches words in any field and in every searchable group', () => {
    expect(count('search')).toBe(5);
    expect(count('search term')).toBe(3);
    expect(count('123')).toBe(2);
    expect(count('search term', group211.uuid.id)).toBe(1);
    expect(count('search term', group11.uuid.id)).toBe(0);
  });

  it('supports fields, exclusion, raw regex and exact terms', () => {
    expect(count('title:123')).toBe(1);
    expect(count('t:123')).toBe(1);
    expect(count('password:testpass')).toBe(1);
    expect(count('pw:testpass')).toBe(1);
    expect(count('!user:email.com')).toBe(5);
    expect(count('!u:email.com')).toBe(5);
    expect(count('*user:".*@.*\\.com"')).toBe(1);
    expect(count('+user:email')).toBe(0);
    expect(count('+password:testpass')).toBe(1);
    expect(count('+password:Testpass')).toBe(0);
    expect(count('password:pass user:user')).toBe(1);
  });

  it('ignores the searching setting when forced', () => {
    expect(searchEntries(db, 'search', { forceSearch: true }).length).toBe(7);
  });
});

describe('search term parser (testSearchTermParser)', () => {
  it('parses modifiers, fields and quotes', () => {
    const terms = parseSearch('-test "quoted \\"string\\""  user:user pass:"test me" noquote  ');
    expect(terms.map((t) => [t.field, t.word, t.exclude])).toEqual([
      ['undefined', 'test', true],
      ['undefined', 'quoted "string"', false],
      ['username', 'user', false],
      ['password', 'test me', false],
      ['undefined', 'noquote', false],
    ]);
  });

  it('builds wildcard, exact and raw regular expressions', () => {
    const [url, user] = parseSearch('+url:*.google.com *user:\\d+\\w{2}');
    expect(url!.field).toBe('url');
    expect(url!.regex!.source).toBe('^(?:.*\\.google\\.com)$');
    expect(user!.regex!.source).toBe('\\d+\\w{2}');
    const [abc, def] = parseSearch('+_abc:efg _def:"ddd"');
    expect([abc!.field, abc!.word, abc!.regex!.source]).toEqual([
      'attributeValue',
      'abc',
      '^(?:efg)$',
    ]);
    expect([def!.field, def!.word, def!.regex!.source]).toEqual(['attributeValue', 'def', 'ddd']);
  });

  it('turns wildcards into patterns and keeps invalid raw regex harmless', () => {
    expect(parseSearch('a*b?c|d')[0]!.regex!.source).toBe('a.*b.c|d');
    expect(parseSearch('*(')[0]!.regex).toBeNull();
  });
});

describe('search fields', () => {
  it('AND-combines words across fields (testAndConcatenationInSearch)', () => {
    const db = newDb();
    entry(db, db.getDefaultGroup(), { Notes: 'abc def ghi', Title: 'jkl' });
    const n = (q: string) => searchEntries(db, q).length;
    expect(n('')).toBe(1);
    expect(n('def')).toBe(1);
    expect(n('  abc    ghi  ')).toBe(1);
    expect(n('ghi ef')).toBe(1);
    expect(n('abc ef xyz')).toBe(0);
    expect(n('abc kl')).toBe(1);
  });

  it('searches custom attributes, attachments, tags and groups', async () => {
    const db = newDb();
    const root = db.getDefaultGroup();
    const group1 = group(db, root, 'group1');
    const sub1 = group(db, group1, 'subgroup1');
    const group2 = group(db, root, 'group2');
    const sub2 = group(db, group2, 'subgroup2');
    const e1 = entry(db, group1, { Title: 'Entry Group 1', testAttribute: 'testE1' });
    e1.tags = ['work', 'Bank'];
    entry(db, sub1, { Title: 'test search term test' });
    const e3 = entry(db, sub1, { Notes: 'test test' });
    e3.binaries.set('scan.pdf', await db.createBinary(new Uint8Array([1, 2, 3]).buffer));
    entry(db, sub2, { Notes: 'test term test', testAttribute: 'testE2' });
    const n = (q: string) => searchEntries(db, q).length;
    expect(n('group:subgroup')).toBe(3);
    expect(n('g:subgroup1')).toBe(2);
    expect(n('g:subgroup1 search')).toBe(1);
    expect(n('g:*1/sub*1')).toBe(2);
    expect(n('g:/group1 search')).toBe(1);
    expect(n('_testAttribute:test')).toBe(2);
    expect(n('attr:testE2')).toBe(1);
    expect(n('attachment:scan')).toBe(1);
    expect(n('tag:work')).toBe(1);
    expect(n('tag:wor')).toBe(0); // tags match whole
    expect(n('tag:wor*')).toBe(1);
    expect(n('bank')).toBe(1); // plain words match tags too
  });

  it('skips protected values on the browser path (testSkipProtected)', () => {
    const db = newDb();
    const root = db.getDefaultGroup();
    const e1 = entry(db, root, { testAttribute: 'testE1' });
    e1.fields.set('testProtected', kdbxweb.ProtectedValue.fromString('apple'));
    const e2 = entry(db, root, { testAttribute: 'testE2' });
    e2.fields.set('testProtected', kdbxweb.ProtectedValue.fromString('banana'));
    const ids = (q: string) => searchEntries(db, q, { skipProtected: true }).map((e) => e.uuid.id);
    expect(ids('')).toEqual([]);
    expect(ids('_testProtected:apple')).toEqual([]);
    expect(ids('_testProtected:apple _testAttribute:testE2')).toEqual([e2.uuid.id]);
    expect(ids('_testAttribute:testE1 _testProtected:apple')).toEqual([e1.uuid.id]);
  });

  it('finds by uuid, TOTP, expiry and weak passwords', () => {
    const db = newDb();
    const root = db.getDefaultGroup();
    const plain = entry(db, root, {
      Title: 'Regular',
      Password: 'correct-Horse-battery-staple-9!x',
    });
    const totp = entry(db, root, { Title: 'TOTP Entry' });
    for (const item of totpAttributes(defaultTotp('GEZDGNBVGY3TQOJQ'), 'TOTP Entry', '').set) {
      totp.fields.set(item.name, kdbxweb.ProtectedValue.fromString(item.value));
    }
    const expired = entry(db, root, { Title: 'Old', Password: '123456' });
    expired.times.expires = true;
    expired.times.expiryTime = new Date(Date.now() - 86_400_000);
    const soon = entry(db, root, { Title: 'Soon' });
    soon.times.expires = true;
    soon.times.expiryTime = new Date(Date.now() + 3 * 86_400_000);
    const titles = (q: string) => searchEntries(db, q).map((e) => e.fields.get('Title'));
    expect(titles('uuid:')).toHaveLength(4);
    expect(titles(`uuid:${uuidHex(plain.uuid).toLowerCase()}`)).toEqual(['Regular']);
    expect(titles('has:totp')).toEqual(['TOTP Entry']);
    expect(titles('is:expired')).toEqual(['Old']);
    expect(titles('is:expired-7')).toEqual(['Old', 'Soon']);
    expect(titles('is:weak')).toEqual([]); // the weak one is expired, as in KeePassXC
    expired.times.expires = false;
    expect(titles('is:weak')).toEqual(['Old']);
  });
});

describe('placeholders (TestEntry)', () => {
  it('resolves URL parts (testResolveUrlPlaceholders)', () => {
    const db = newDb();
    const e = entry(db, db.getDefaultGroup(), {
      URL: 'https://user:pw@keepassxc.org:80/path/example.php?q=e&s=t+2#fragment',
    });
    const r = (text: string) => resolvePlaceholders(db, e, text);
    expect(r('{URL:RMVSCM}')).toBe(
      '//user:pw@keepassxc.org:80/path/example.php?q=e&s=t+2#fragment',
    );
    expect(r('{URL:WITHOUTSCHEME}')).toBe(r('{URL:RMVSCM}'));
    expect(r('{URL:SCM}')).toBe('https');
    expect(r('{URL:SCHEME}')).toBe('https');
    expect(r('{URL:HOST}')).toBe('keepassxc.org');
    expect(r('{URL:PORT}')).toBe('80');
    expect(r('{URL:PATH}')).toBe('/path/example.php');
    expect(r('{URL:QUERY}')).toBe('q=e&s=t+2');
    expect(r('{URL:USERINFO}')).toBe('user:pw');
    expect(r('{URL:USERNAME}')).toBe('user');
    expect(r('{URL:PASSWORD}')).toBe('pw');
    expect(r('{URL:FRAGMENT}')).toBe('fragment');
  });

  it('resolves standard fields, custom attributes, case and nesting', () => {
    const db = newDb();
    const e = entry(db, db.getDefaultGroup(), {
      Title: 'Site',
      UserName: '{TITLE}-user',
      Password: 'p@ss',
      Pin: '{USERNAME}!',
    });
    expect(resolvePlaceholders(db, e, '{username} / {S:Pin} / {{TITLE}} / {UNKNOWN} / {}')).toBe(
      'Site-user / Site-user! / Site / {UNKNOWN} / {}',
    );
    expect(resolvePlaceholders(db, e, '{UUID}')).toBe(uuidHex(e.uuid).toLowerCase());
    expect(resolvePlaceholders(db, e, '\\{TITLE\\}')).toBe('{TITLE}');
  });

  it('stops at the maximum depth on self references', () => {
    const db = newDb();
    const e = entry(db, db.getDefaultGroup(), { Title: '{TITLE}' });
    expect(resolvePlaceholders(db, e, '{TITLE}')).toBe('{TITLE}');
  });

  it('resolves references and conversions (testResolveConversionPlaceholders)', () => {
    const db = newDb();
    const root = db.getDefaultGroup();
    const e1 = entry(db, root, {
      Title: 'Title1 {T-CONV:/{USERNAME}/lower/} {T-CONV:/{PASSWORD}/upper/}',
      UserName: 'Username1',
      Password: 'Password1',
      URL: 'https://example.com/?test=3423&h=sdsds',
    });
    const hex = uuidHex(e1.uuid);
    const e2 = entry(db, root, {
      Title: 'Title2',
      UserName: `{T-CONV:/{REF:U@I:${hex}}/UPPER/}`,
      Password: `{REF:P@I:${hex.toLowerCase()}}`,
      URL: 'cmd://ssh {USERNAME}@server.com -p {PASSWORD}',
    });
    const r = (on: KdbxEntry, text: string) => resolvePlaceholders(db, on, text);
    expect(r(e1, e1.fields.get('Title') as string)).toBe('Title1 username1 PASSWORD1');
    expect(r(e2, e2.fields.get('URL') as string)).toBe(
      'cmd://ssh USERNAME1@server.com -p Password1',
    );
    expect(r(e1, '{T-CONV:/{PASSWORD}/base64/}')).toBe('UGFzc3dvcmQx');
    expect(r(e1, '{T-CONV:/{PASSWORD}/hex/}')).toBe('50617373776f726431');
    expect(r(e1, '{T-CONV:/{URL}/uri/}')).toBe(
      'https%3A%2F%2Fexample.com%2F%3Ftest%3D3423%26h%3Dsdsds',
    );
    expect(r(e1, '{T-CONV:/https%3A%2F%2Fexample.com%2F%3Ftest%3D3423%26h%3Dsdsds/uri-dec/}')).toBe(
      'https://example.com/?test=3423&h=sdsds',
    );
    expect(r(e1, '{T-CONV:/{USERNAME}/junk/}')).toBe('');
    expect(r(e2, `{REF:T@U:Username1}`)).toBe('Title1 username1 PASSWORD1');
    expect(r(e2, `{REF:A@I:00000000000000000000000000000000}`)).toBe('');
  });

  it('resolves regex replacements (testResolveReplacePlaceholders)', () => {
    const db = newDb();
    const root = db.getDefaultGroup();
    const e1 = entry(db, root, { Title: 'Title1', UserName: 'Username1', Password: 'Password1' });
    const hex = uuidHex(e1.uuid);
    const e2 = entry(db, root, {
      Title: 'SAP server1 12345',
      UserName: `{T-REPLACE-RX:/{REF:U@I:${hex}}/\\d$/2/}`,
      Password: `{REF:P@I:${hex}}`,
      URL:
        'cmd://sap.exe -system={T-REPLACE-RX:/{Title}/(?i)^(.* )?(\\w+(?=(\\s* \\d+$)))\\3/$2/} ' +
        '-client={T-REPLACE-RX:/{Title}/(?i)^.* (?=\\d+$)//} -user={USERNAME} -pw={PASSWORD}',
    });
    expect(resolvePlaceholders(db, e2, e2.fields.get('URL') as string)).toBe(
      'cmd://sap.exe -system=server1 -client=12345 -user=Username2 -pw=Password1',
    );
  });

  it('detects placeholders and whole-value references', () => {
    expect(containsPlaceholder('plain {not one}')).toBe(false);
    expect(containsPlaceholder('x {USERNAME} y')).toBe(true);
    expect(containsPlaceholder('{REF:P@I:0123}')).toBe(true);
    expect(isReference('{REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}')).toBe(true);
    expect(isReference('a {REF:P@I:46C9B1FFBD4ABC4BBB260C6190BAD20C}')).toBe(false);
  });
});
