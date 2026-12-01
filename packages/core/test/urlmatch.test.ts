/**
 * URL matching (PLAN.md §4.8). Cases follow KeePassXC's tests
 * (tests/TestBrowser.cpp, tests/TestUrlTools.cpp, GPL) re-written for this
 * implementation. Deviations are marked "Differs from KeePassXC".
 */
import { describe, expect, it } from 'vitest';
import {
  baseDomain,
  findMatches,
  handleUrl,
  handleUrlWithWildcards,
  isIpAddress,
  isUrlIdentical,
  isUrlValid,
  originOf,
  parseWildcardPattern,
  searchEntries,
  sortEntries,
  sortPriority,
  topLevelDomain,
  DEFAULT_MATCH_SETTINGS,
  type MatchCandidate,
  type MatchSettings,
} from '../src/urlmatch/index';

const NO_SCHEME: MatchSettings = { ...DEFAULT_MATCH_SETTINGS, matchScheme: false };
const BEST_ONLY: MatchSettings = { ...DEFAULT_MATCH_SETTINGS, bestMatchOnly: true };

/** TestBrowser::createEntries: one candidate per URL (main or additional URL). */
function createEntries(urls: string[], additional = false): MatchCandidate<string>[] {
  return urls.map((url) => ({
    ref: url,
    url: additional ? '' : url,
    additionalUrls: additional ? [url] : [],
    omitWww: false,
    hidden: false,
    onlyHttpAuth: false,
    expired: false,
  }));
}

const refs = (found: { ref: string }[]): string[] => found.map((item) => item.ref);

describe('UrlTools: top-level and base domain', () => {
  it.each([
    ['https://another.example.co.uk', 'co.uk'],
    ['https://www.example.com', 'com'],
    ['https://example.com', 'com'],
    ['https://github.com', 'com'],
    ['http://test.net', 'net'],
    ['http://so.many.subdomains.co.jp', 'co.jp'],
    ['https://192.0.2.1', '192.0.2.1'],
    ['https://192.0.2.1:8000', '192.0.2.1'],
    ['https://www.nic.ar', 'ar'],
    ['https://no.no.no', 'no'],
    ['https://jap.an.ide.kyoto.jp', 'ide.kyoto.jp'],
    ['ar', 'ar'],
  ])('top-level domain of %s is %s', (url, tld) => {
    expect(topLevelDomain(url)).toBe(tld);
  });

  it.each([
    ['https://another.example.co.uk', 'example.co.uk'],
    ['https://www.example.com', 'example.com'],
    ['http://test.net', 'test.net'],
    ['http://so.many.subdomains.co.jp', 'subdomains.co.jp'],
    ['https://192.0.2.1', '192.0.2.1'],
    ['https://192.0.2.1:8000', '192.0.2.1'],
    ['https://www.nic.ar', 'nic.ar'],
    ['https://www.arpa', 'www.arpa'],
    ['https://jap.an.ide.kyoto.jp', 'an.ide.kyoto.jp'],
    ['https://kobe.jp', 'kobe.jp'],
  ])('base domain of %s is %s', (url, base) => {
    expect(baseDomain(url)).toBe(base);
  });

  it('keeps private suffixes apart (tldts with private domains)', () => {
    expect(baseDomain('https://alice.github.io')).toBe('alice.github.io');
    expect(baseDomain('https://bob.github.io')).toBe('bob.github.io');
  });
});

describe('UrlTools: isIpAddress', () => {
  it.each([
    ['example.com', false],
    ['192.0.2.1', true],
    ['278.21.2.0', false],
    ['2001:0db8:85a3:0000:0000:8a2e:0370:7334', true],
    ['2001:db8:0:1:1:1:1:1', true],
    ['fe80::1ff:fe23:4567:890a', true],
    ['2001:20::1', true],
    ['2001:0db8:85y3:0000:0000:8a2e:0370:7334', false],
    ['[::]', true],
    ['::', true],
    ['[2001:20::1]', true],
  ])('%s → %s', (host, expected) => {
    expect(isIpAddress(host)).toBe(expected);
  });
});

describe('UrlTools: isUrlIdentical', () => {
  it.each([
    ['https://example.com', 'https://example.com', true],
    ['https://example.com', '  https://example.com  ', true],
    ['https://example.com', 'https://example2.com', false],
    ['https://example.com/', 'https://example.com/#login', false],
    ['https://example.com', 'https://example.com/', true],
    ['https://example.com/', 'https://example.com', true],
    ['https://example.com/  ', '  https://example.com', true],
    ['https://example.com/', '  example.com', false],
    ['https://example.com/path/to/nowhere', 'https://example.com/path/to/nowhere/', true],
    ['https://example.com/', '://example.com/', false],
    ['ftp://127.0.0.1/', 'ftp://127.0.0.1', true],
  ])('%j vs %j → %s', (a, b, expected) => {
    expect(isUrlIdentical(a, b)).toBe(expected);
  });
});

describe('UrlTools: isUrlValid', () => {
  it.each([
    ['https://github.com/login', true],
    ['https:///github.com/', false],
    ['http://github.com/**//*', false],
    ['http://*.github.com/login', false],
    ['//github.com', true],
    ['github.com/{}<>', false],
    ['http:/example.com', false],
    ['http:/example.com.', false],
    ['cmd://C:/Toolchains/msys2/usr/bin/mintty "ssh jon@192.0.2.1:22"', true],
    ['file:///Users/testUser/Code/test.html', true],
    ['{REF:A@I:46C9B1FFBD4ABC4BBB260C6190BAD20C} ', true],
  ])('strict %j → %s', (url, expected) => {
    expect(isUrlValid(url)).toBe(expected);
  });

  it.each([
    ['', true],
    ['"https://github.com/login"', true],
    ['https://*.github.com/', true],
    ['*.github.com', true],
    ['https://*.com', false],
    ['https://*.computer.com', true],
    ['""', false],
    ['"*.example.com"', false],
    ['http://*', false],
    ['*', false],
    ['****', false],
    ['*.co.jp', false],
    ['*.com', false],
    ['*.computer.com', true],
    ['*.computer.com/*com', true],
    ['*com', false],
    ['*.com/', false],
    ['*.com/*', false],
    ['**.com/**', false],
    ['*.*', false],
    ['https://example.*', false],
    ['https://*.example.*', false],
    ['https://example.c*', false],
    ['https://myowndomain:8000', true],
    ['https://192.0.2.*', true],
  ])('loose %j → %s', (url, expected) => {
    expect(isUrlValid(url, true)).toBe(expected);
  });
});

describe('BrowserService::sortPriority', () => {
  const siteUrl = 'https://github.com/login';
  const formUrl = 'https://github.com/session';
  it.each([
    ['Exact Match', siteUrl, siteUrl, siteUrl, 100],
    ['Exact Match (site)', siteUrl, siteUrl, formUrl, 100],
    ['Exact Match (form)', siteUrl, 'https://github.net', siteUrl, 100],
    ['Exact Match No Trailing Slash', 'https://github.com', 'https://github.com/', formUrl, 100],
    ['Exact Match No Scheme', 'github.com/login', siteUrl, formUrl, 100],
    [
      'Exact Match with Query',
      'https://github.com/login?test=test#fragment',
      'https://github.com/login?test=test',
      formUrl,
      100,
    ],
    ['Site Query Mismatch', siteUrl, `${siteUrl}?test=test`, formUrl, 90],
    ['Path Mismatch (site)', 'https://github.com/', siteUrl, formUrl, 85],
    ['Path Mismatch (site) No Scheme', 'github.com', siteUrl, formUrl, 85],
    ['Path Mismatch (form)', 'https://github.com/', 'https://github.net', formUrl, 85],
    ['Path Mismatch (diff parent)', 'https://github.com/keepassxreboot', siteUrl, formUrl, 80],
    [
      'Path Mismatch (diff parent, form)',
      'https://github.com/keepassxreboot',
      'https://github.net',
      formUrl,
      70,
    ],
    ['Subdomain Mismatch (site)', siteUrl, 'https://sub.github.com/', 'https://github.net/', 60],
    ['Subdomain Mismatch (form)', siteUrl, 'https://github.net/', 'https://sub.github.com/', 50],
    ['Scheme Mismatch', 'http://github.com', siteUrl, formUrl, 0],
    ['Scheme Mismatch w/path', 'http://github.com/login', siteUrl, formUrl, 0],
    ['Invalid URL', 'http://github', siteUrl, formUrl, 0],
  ])('%s', (_name, entryUrl, site, form, score) => {
    expect(sortPriority([entryUrl], site, form)).toBe(score);
  });
});

describe('BrowserService::handleURL', () => {
  const site = 'https://example.com/';
  it.each([
    ['empty entry URL', '', site, site, false, false, false],
    ['illegal entry character', 'https://example.com/<login>', site, site, false, false, false],
    [
      'ignore path 0',
      'https://example.com',
      'https://example.com',
      'https://example.com',
      true,
      false,
      true,
    ],
    [
      'ignore path 1',
      'https://example.com',
      'https://example.com/',
      'https://example.com',
      true,
      false,
      true,
    ],
    [
      'ignore path 2',
      'https://example.com',
      'https://example.com/foobar',
      'https://example.com',
      true,
      false,
      true,
    ],
    [
      'ignore path 3',
      'https://example.com',
      'https://example.com/*',
      'https://example.com',
      true,
      false,
      true,
    ],
    ['strip www', 'https://www.example.com/', site, site, true, false, true],
    ['no strip www', 'https://www.example.com/', site, site, false, false, false],
    [
      'match www subdomain',
      site,
      'https://www.example.com/',
      'https://www.example.com/',
      false,
      false,
      true,
    ],
    [
      'match other subdomain',
      site,
      'https://abc.example.com/',
      'https://abc.example.com/',
      false,
      false,
      true,
    ],
    ['reject parent domain', 'https://login.example.com/', site, site, false, false, false],
    ['reject hostname prefix', site, 'https://notexample.com/', site, false, false, false],
    ['reject hostname suffix', site, 'https://example.com.evil.org/', site, false, false, false],
    [
      'same port',
      'https://example.com:8443/',
      'https://example.com:8443/',
      'https://example.com:8443/',
      false,
      false,
      true,
    ],
    [
      'different port',
      'https://example.com:9443/',
      'https://example.com:8443/',
      'https://example.com:8443/',
      false,
      false,
      false,
    ],
    [
      'wildcard strict domain',
      'https://example.com/*',
      'https://abc.example.com/',
      'https://abc.example.com/',
      false,
      true,
      false,
    ],
    [
      'wildcard subdomain',
      'https://*.example.com/*',
      'https://abc.example.com/',
      'https://abc.example.com/',
      false,
      true,
      true,
    ],
    [
      'wildcard strict path',
      'https://*.example.com/',
      'https://abc.example.com/abc',
      'https://abc.example.com/abc',
      false,
      true,
      false,
    ],
    [
      'quoted exact URL',
      '"https://example.com/login"',
      'https://example.com/login',
      'https://example.com/login',
      false,
      true,
      true,
    ],
    [
      'quoted different path',
      '"https://example.com/login"',
      'https://example.com/other',
      'https://example.com/login',
      false,
      true,
      false,
    ],
    ['related form URL', site, 'https://other.example.com/', site, false, false, true],
    ['unrelated form URL', site, 'https://other.example.org/', site, false, false, false],
    ['local page matching form URL', site, 'file:///tmp/login.html', site, false, false, true],
    [
      'local page different form URL',
      'file:///tmp/login.html',
      'file:///tmp/login.html',
      site,
      false,
      false,
      false,
    ],
    [
      'local page empty form URL',
      'file:///tmp/login.html',
      'file:///tmp/login.html',
      '',
      false,
      false,
      false,
    ],
  ])('%s', (_name, entryUrl, siteUrl, formUrl, omitWww, allowWildcards, match) => {
    expect(handleUrl(entryUrl, siteUrl, formUrl, { omitWww, allowWildcards })).toBe(match);
  });

  it('Differs from KeePassXC: an explicit default port matches the implicit one', () => {
    expect(handleUrl('https://example.com:443/', 'https://example.com/', '')).toBe(true);
    expect(
      handleUrl('http://example.com:80/', 'https://example.com/', '', { matchScheme: false }),
    ).toBe(false);
  });

  it('never lets a page borrow another tenant of a shared suffix', () => {
    expect(handleUrl('https://alice.github.io/', 'https://bob.github.io/', '')).toBe(false);
    expect(handleUrl('https://github.io/', 'https://alice.github.io/', '')).toBe(false);
  });
});

describe('BrowserService::handleURLWithWildcards', () => {
  const cases: [string, string, boolean][] = [
    ['https://test.domain.com/*', 'https://test.domain.com/other_page/third', true],
    ['https://test.domain.com/*', 'https://test.domain.com', true],
    ['https://test.domain.com/*', 'https://test.domain.com/', true],
    ['https://second.domain.com/foo/*', 'https://second.domain.com/foo/third/', true],
    ['https://second.domain.com/foo/*', 'https://second.domain.com/foo', false],
    ['https://second.domain.com/foo/*', 'https://second.domain.com/foo/', true],
    ['https://third.domain.com/foo*', 'https://third.domain.com/foo/third', true],
    ['https://third.domain.com/foo*', 'https://third.domain.com/foo', true],
    ['https://third.domain.com/foo*', 'https://third.domain.com/foo/', true],
    ['https://example.com:8448/*', 'https://example.com:8448/login/page', true],
    ['https://example.com/*/*', 'https://example.com:8448/login/page', true],
    ['https://example.com/*/*', 'https://example.com:8449/login/page', true],
    ['https://example.com/*/*', 'https://example.com/$/login_page', true],
    ['https://example.com/$/*', 'https://example.com/$/login_page', true],
    ['https://127.128.129.*:8448/', 'https://127.128.129.130:8448/', true],
    ['https://127.128.*/', 'https://127.128.129.130:8448/', true],
    ['https://127.128.*/', 'https://127.128.129.130/', true],
    ['https://127.128.*/', 'https://127.1.129.130/', false],
    ['https://127.160.*.2/login', 'https://127.160.8.2/login', true],
    [' https://*.good.test', 'https://very.good.test/', true],
    [' https://*.good.test', 'https://www.good.test.evil.test/', false],
    ['https://login.*.example.com', 'https://notlogin.foo.example.com', false],
    ['https://10.1.*.3', 'https://110.1.2.32', false],
    ['https://*.newexample.com/login', 'https://app.newexample.com/login', true],
    ['https://www.anotherexample.com/xyz', 'https://*.example.com/', false],
    ['https://*.anotherexample.com', 'https://www.anotherexample.com/', true],
    ['https://www.anotherexample.com', 'https://www.anotherexample.com', true],
  ];
  it.each(cases)('%j vs %j → %s', (entryUrl, siteUrl, match) => {
    const pattern = parseWildcardPattern(entryUrl);
    expect(pattern).not.toBeNull();
    expect(handleUrlWithWildcards(pattern!, siteUrl)).toBe(match);
  });
});

describe('BrowserService::searchEntries', () => {
  const site = 'https://github.com';
  const form = 'https://github.com/session';

  it('matches with and without the URL scheme rule', () => {
    const entries = createEntries([
      'https://github.com/login_page',
      'https://github.com/login',
      'https://github.com/',
      'github.com/login',
      'http://github.com',
      'http://github.com/login',
      'github.com',
      'github.com/login',
      'https://github', // invalid
      'github.com',
    ]);
    const loose = searchEntries(entries, site, form, NO_SCHEME);
    expect(loose).toHaveLength(9);
    expect(refs(loose).slice(0, 6)).toEqual([
      'https://github.com/login_page',
      'https://github.com/login',
      'https://github.com/',
      'github.com/login',
      'http://github.com',
      'http://github.com/login',
    ]);
    const strict = searchEntries(entries, site, form);
    expect(strict).toHaveLength(7);
    expect(refs(strict).slice(0, 4)).toEqual([
      'https://github.com/login_page',
      'https://github.com/login',
      'https://github.com/',
      'github.com/login',
    ]);
  });

  it('matches ports', () => {
    const entries = createEntries(['http://127.0.0.1:443', 'http://127.0.0.1:80']);
    expect(refs(searchEntries(entries, 'http://127.0.0.1:443', 'http://127.0.0.1'))).toEqual([
      'http://127.0.0.1:443',
    ]);
  });

  it('matches additional URLs', () => {
    const entries = createEntries([
      'https://github.com/',
      'https://www.example.com',
      'http://domain.com',
    ]);
    entries[0] = { ...entries[0]!, additionalUrls: ['https://keepassxc.org'] };
    expect(refs(searchEntries(entries, site, form))).toEqual(['https://github.com/']);
    expect(refs(searchEntries(entries, 'https://keepassxc.org', 'https://keepassxc.org'))).toEqual([
      'https://github.com/',
    ]);
    expect(refs(searchEntries(entries, 'https://keepassxc.org/', ''))).toEqual([
      'https://github.com/',
    ]);
  });

  it('matches wildcard and exact additional URLs', () => {
    const entries = createEntries(
      [
        'https://github.com/login_page/*',
        'https://github.com/*/second',
        'https://github.com/*',
        'http://github.com/*',
        'github.com/*',
        'https://*.github.com/*',
        'https://subdomain.*.github.com/*/second',
        'https://*.sub.github.com/*',
        'https://********', // invalid wildcard URL
        'https://*.thub.com/', // partial suffix
        'https://subdomain.yes.github.com/*',
        'https://example.com:8448/*',
        'https://example.com/*/*',
        'https://example.com/$/*',
        'https://127.128.129.*:8448/',
        'https://127.128.*/',
        'https://127.160.*.2/login',
        'http://[2001:db8:85a3:8d3:1319:8a2e:370:*]/',
        'https://[2001:db8:85a3:8d3:*]:443/',
        'fe80::1ff:fe23:4567:890a',
        '2001-db8-85a3-8d3-1319-8a2e-370-7348.ipv6-literal.net',
        '"https://thisisatest.com/login.php"',
        'https://*.good.test',
        'https://login.*.example.com',
        'https://10.1.*.3',
        'https://test.domain.com/*',
        'https://second.domain.com/foo/*',
        'https://third.domain.com/foo*',
        'https://*.newexample.com/login',
        'https://*.anotherexample.com',
        'https://*.anotherexample.com/',
      ],
      true,
    );
    const search = (url: string, settings = NO_SCHEME) =>
      refs(searchEntries(entries, url, url, settings));

    expect(search('https://github.com/login_page/second')).toEqual([
      'https://github.com/login_page/*',
      'https://github.com/*/second',
      'https://github.com/*',
      'http://github.com/*',
      'github.com/*',
    ]);
    expect(search('https://subdomain.sub.github.com/login_page/second')).toEqual([
      'https://*.github.com/*',
      'https://subdomain.*.github.com/*/second',
      'https://*.sub.github.com/*',
    ]);
    expect(search('https://subdomain.sub.github.com/other_page')).toEqual([
      'https://*.github.com/*',
      'https://*.sub.github.com/*',
    ]);
    expect(search('https://subdomain.yes.github.com/other_page/second')).toEqual([
      'https://*.github.com/*',
      'https://subdomain.*.github.com/*/second',
      'https://subdomain.yes.github.com/*',
    ]);
    expect(search('https://thisisatest.com/login.php')).toEqual([
      '"https://thisisatest.com/login.php"',
    ]);
    expect(search('https://github.com/login_page/second', DEFAULT_MATCH_SETTINGS)).toEqual([
      'https://github.com/login_page/*',
      'https://github.com/*/second',
      'https://github.com/*',
      'github.com/*',
    ]);
  });

  it('ignores invalid entries', () => {
    const urls = [
      'https://github.com/login',
      'https:///github.com/', // extra '/'
      'http://github.com/**//*',
      'http://*.github.com/login',
      '//github.com',
      'github.com/{}<>',
      'http:/example.com',
    ];
    expect(refs(searchEntries(createEntries(urls), site, form))).toEqual([
      'https://github.com/login',
      '//github.com',
    ]);
    expect(urls.slice(0, 6).map((url) => handleUrl(url, site, form))).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it('handles subdomains, www and paths', () => {
    const entries = createEntries([
      'https://www.github.com/login/page.xml',
      'https://login.github.com/',
      'https://github.com',
      'http://www.github.com',
      'http://login.github.com/pathtonowhere',
      '.github.com', // invalid
      'www.github.com/',
      'https://github', // invalid
      'https://hub.com', // should not match
      'https://login.example.com',
    ]);
    expect(refs(searchEntries(entries, site, form, NO_SCHEME))).toEqual(['https://github.com']);
    expect(
      refs(
        searchEntries(
          entries,
          'https://www.github.com',
          'https://www.github.com/session',
          NO_SCHEME,
        ),
      ),
    ).toEqual([
      'https://www.github.com/login/page.xml',
      'https://github.com',
      'http://www.github.com',
      'www.github.com/',
    ]);
    const omitWww = entries.map((entry) => ({ ...entry, omitWww: true }));
    expect(refs(searchEntries(omitWww, site, form, NO_SCHEME))).toEqual([
      'https://www.github.com/login/page.xml',
      'https://github.com',
      'http://www.github.com',
      'www.github.com/',
    ]);
    expect(searchEntries(entries, 'https://login.example.com', '')).toHaveLength(1);
    expect(searchEntries(entries, 'https://another.login.example.com', '')).toHaveLength(1);
    expect(searchEntries(entries, 'https://notlogin.example.com', '')).toHaveLength(0);
    expect(refs(searchEntries(entries, site, form))).toEqual(['https://github.com']);

    const accounts = createEntries([
      'https://accounts.example.com',
      'https://accounts.example.com/path',
      'https://subdomain.example.com/',
      'https://another.accounts.example.com/',
      'https://another.subdomain.example.com/',
      'https://example.com/',
      'https://example', // invalid
    ]);
    expect(refs(searchEntries(accounts, 'https://accounts.example.com/'))).toEqual([
      'https://accounts.example.com',
      'https://accounts.example.com/path',
      'https://example.com/',
    ]);
    expect(refs(searchEntries(accounts, 'https://another.accounts.example.com/'))).toEqual([
      'https://accounts.example.com',
      'https://accounts.example.com/path',
      'https://another.accounts.example.com/',
      'https://example.com/',
    ]);
    // Local files: only an exact form URL matches.
    const local = createEntries(['file:///Users/testUser/tests/test.html']);
    expect(searchEntries(local, 'file://', 'file:///Users/testUser/tests/test.html')).toHaveLength(
      1,
    );
  });

  it('leaves out hidden, HTTP-auth-only and expired entries', () => {
    const [entry] = createEntries(['https://github.com/']);
    expect(searchEntries([entry!], site, form)).toHaveLength(1);
    expect(searchEntries([{ ...entry!, hidden: true }], site, form)).toHaveLength(0);
    expect(searchEntries([{ ...entry!, onlyHttpAuth: true }], site, form)).toHaveLength(0);
    expect(searchEntries([{ ...entry!, expired: true }], site, form)).toHaveLength(0);
    expect(
      searchEntries([{ ...entry!, expired: true }], site, form, {
        ...DEFAULT_MATCH_SETTINGS,
        allowExpired: true,
      }),
    ).toHaveLength(1);
  });

  it('offers nothing on browser pages', () => {
    const entries = createEntries(['https://github.com/', 'chrome://settings']);
    expect(searchEntries(entries, 'chrome://settings')).toEqual([]);
    expect(searchEntries(entries, 'about:blank')).toEqual([]);
  });
});

describe('BrowserService::sortEntries', () => {
  it('keeps only the best matches when asked', () => {
    const entries = createEntries([
      'https://github.com/loginpage',
      'https://github.com/justsomepage',
      'https://github.com/',
    ]);
    for (const url of [
      'https://github.com/loginpage',
      'https://github.com/justsomepage',
      'https://github.com/',
    ]) {
      expect(refs(findMatches(entries, url, url, BEST_ONLY))).toEqual([url]);
    }
    const all = findMatches(entries, 'https://github.com/loginpage');
    expect(all).toHaveLength(3);
    expect(all[0]?.ref).toBe('https://github.com/loginpage');

    const subdomains = [
      ...entries,
      ...createEntries([
        'https://sub.github.com/loginpage',
        'https://sub.github.com/justsomepage',
        'https://bus.github.com/justsomepage',
        'https://subdomain.example.com/',
        'https://subdomain.example.com',
        'https://example.com',
      ]),
    ];
    const best = (url: string) => refs(findMatches(subdomains, url, url, BEST_ONLY));
    expect(best('https://sub.github.com/justsomepage')).toEqual([
      'https://sub.github.com/justsomepage',
    ]);
    expect(best('https://github.com/justsomepage')).toEqual(['https://github.com/justsomepage']);
    expect(best('https://sub.github.com/justsomepage?wehavesomeextra=here')).toEqual([
      'https://sub.github.com/justsomepage',
    ]);
    // A trailing "/" does not matter (KeePassXC returns the tie in reverse order).
    expect(new Set(best('https://subdomain.example.com/'))).toEqual(
      new Set(['https://subdomain.example.com', 'https://subdomain.example.com/']),
    );

    const domain = createEntries([
      'https://example.com',
      'https://example.com',
      'https://other.example.com',
    ]);
    expect(
      findMatches(
        domain,
        'https://subdomain.example.com',
        'https://subdomain.example.com',
        BEST_ONLY,
      ),
    ).toHaveLength(2);

    for (const urls of [
      ['https://example.com/foo', 'https://example.com/bar'], // keepassxc#4754
      ['http://some.domain.tld/somePath', 'http://some.domain.tld/otherPath'], // keepassxc#4734
    ]) {
      const candidates = createEntries(urls);
      for (const url of urls)
        expect(refs(findMatches(candidates, url, url, BEST_ONLY))).toEqual([url]);
    }
  });

  it('ranks by the best of main and additional URLs', () => {
    const entries = createEntries([
      'https://github.com/loginpage',
      'https://test.github.com/',
      'https://github.com/',
    ]);
    entries[0] = { ...entries[0]!, additionalUrls: ['https://test.github.com/anotherpage'] };
    const url = 'https://test.github.com/anotherpage';
    expect(refs(findMatches(entries, url, url, BEST_ONLY))).toEqual([
      'https://github.com/loginpage',
    ]);
  });

  it('flags https logins offered on a plain http page', () => {
    const entries = createEntries(['https://example.com/login']);
    const [match] = sortEntries(
      entries,
      'http://example.com/login',
      'http://example.com/login',
      NO_SCHEME,
    );
    expect(match?.insecure).toBe(true);
    expect(findMatches(entries, 'http://example.com/login')).toEqual([]);
  });
});

describe('originOf', () => {
  it('only gives web origins', () => {
    expect(originOf('https://shop.example.com:8443/login?x=1#y')).toBe(
      'https://shop.example.com:8443',
    );
    expect(originOf('http://example.com')).toBe('http://example.com');
    expect(originOf('chrome://extensions')).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });
});
