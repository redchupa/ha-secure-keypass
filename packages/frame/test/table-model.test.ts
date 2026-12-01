/** Table logic of the vault view: search, sort and the "group by site" view. */
import { describe, expect, it } from 'vitest';
import type { EntrySummary } from '../../core/src/vault';
import { filterEntries, groupBySite, hostOf, siteKey, sortEntries } from '../src/table-model';

function entry(id: string, patch: Partial<EntrySummary>): EntrySummary {
  return {
    id,
    title: '',
    userName: '',
    url: '',
    notes: '',
    created: 0,
    modified: 0,
    hasPassword: true,
    groupName: '',
    ...patch,
  };
}

const rows = [
  entry('a', { title: 'Mail', url: 'https://www.mail.example.com/', userName: 'me', created: 3 }),
  entry('b', {
    title: 'Mail (work)',
    url: 'https://mail.example.com/login',
    userName: 'work',
    created: 1,
  }),
  entry('c', { title: 'Router', url: '', userName: 'admin', notes: 'in the hallway', created: 2 }),
  entry('d', { title: 'bank', url: 'https://bank.example.org', userName: 'Me2' }),
];

describe('table model', () => {
  it('searches title, address, username and notes, ignoring case', () => {
    expect(filterEntries(rows, 'MAIL').map((e) => e.id)).toEqual(['a', 'b']);
    expect(filterEntries(rows, 'hallway').map((e) => e.id)).toEqual(['c']);
    expect(filterEntries(rows, 'me').map((e) => e.id)).toEqual(['a', 'd']);
    expect(filterEntries(rows, '  ')).toHaveLength(4);
  });

  it('sorts by column in both directions', () => {
    expect(sortEntries(rows, 'title', true).map((e) => e.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(sortEntries(rows, 'created', false).map((e) => e.id)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('groups accounts of the same site (www. ignored)', () => {
    expect(siteKey(rows[0]!)).toBe('mail.example.com');
    expect(siteKey(rows[2]!)).toBe('router');
    const groups = groupBySite(sortEntries(rows, 'title', true));
    expect(groups.map(([site, list]) => [site, list.map((e) => e.id)])).toEqual([
      ['bank.example.org', ['d']],
      ['mail.example.com', ['a', 'b']],
      ['router', ['c']],
    ]);
  });

  it('shows hosts, not full addresses', () => {
    expect(hostOf('https://shop.example.com:8443/login?x=1')).toBe('shop.example.com:8443');
    expect(hostOf('not a url')).toBe('not a url');
  });
});
