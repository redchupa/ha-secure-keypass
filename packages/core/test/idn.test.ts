/** How host names are shown (M7): Unicode only when it cannot pass for another name. */
import { describe, expect, it } from 'vitest';
import { decodePunycode, displayHost } from '../src/urlmatch/idn';

/** The ASCII form the browser gives a Unicode host (UTS #46). */
const ascii = (unicode: string): string => new URL(`http://${unicode}/`).hostname;

describe('decodePunycode (RFC 3492)', () => {
  it('decodes the RFC 3492 §7.1 samples', () => {
    expect(decodePunycode('egbpdaj6bu4bxfgehfvwxn')).toBe('ليهمابتكلموشعربي؟');
    expect(decodePunycode('ihqwcrb4cv8a8dqg056pqjye')).toBe('他们为什么不说中文');
    expect(decodePunycode('3B-ww4c5e180e575a65lsy2b')).toBe('3年B組金八先生');
    expect(decodePunycode('-> $1.00 <--')).toBe('-> $1.00 <-');
    expect(decodePunycode('d9juau41awczczp')).toBe('そのスピードで');
  });

  it('round-trips what the URL parser encodes', () => {
    for (const unicode of [
      'bücher',
      'münchen',
      '日本語',
      '한국어',
      'пример',
      'παράδειγμα',
      'ёлка',
    ]) {
      expect(decodePunycode(ascii(`${unicode}.example`).split('.')[0]!.slice(4))).toBe(unicode);
    }
  });

  it('rejects invalid input instead of guessing', () => {
    expect(decodePunycode('-')).toBeNull();
    expect(decodePunycode('99999999999')).toBeNull();
    expect(decodePunycode('ab!')).toBeNull();
    expect(decodePunycode('ü-abc')).toBeNull();
  });
});

describe('displayHost', () => {
  it('shows single-script names in Unicode', () => {
    for (const unicode of [
      'bücher.example',
      'mañana.com',
      '日本語.jp',
      '한국어.kr',
      'テスト.example',
      'пример.рф',
      'παράδειγμα.δοκιμή',
      'ёлка.com',
      '中国.cn',
    ]) {
      expect(displayHost(ascii(unicode)), unicode).toBe(unicode);
    }
  });

  it('allows Latin with one Chinese, Japanese or Korean set, and Han with Hangul', () => {
    expect(displayHost(ascii('abcテスト.com'))).toBe('abcテスト.com');
    expect(displayHost(ascii('abc한국.com'))).toBe('abc한국.com');
    expect(displayHost(ascii('中文한국.com'))).toBe('中文한국.com');
  });

  it('keeps the ASCII form of names that could pass for others', () => {
    for (const spoof of [
      'аррӏе.com', // Cyrillic letters only, reads as "apple"
      'ορυχ.com', // Greek letters only, reads as "opux"
      'gοogle.com', // Latin with one Greek omicron
      'pаypal.com', // Latin with one Cyrillic a
      'ǃexample.com', // a Latin click letter that looks like "!"
      'テスト한국.com', // Japanese with Korean
    ]) {
      const host = ascii(spoof);
      expect(host.includes('xn--'), spoof).toBe(true);
      expect(displayHost(host), spoof).toBe(host);
    }
  });

  it('lets a Cyrillic look-alike label through under a Cyrillic top-level domain', () => {
    expect(displayHost(ascii('сор.рф'))).toBe('сор.рф');
    expect(displayHost(ascii('сор.com'))).toBe(ascii('сор.com'));
  });

  it('keeps symbols and emoji in ASCII form', () => {
    expect(displayHost('xn--ls8h.la')).toBe('xn--ls8h.la');
  });

  it('keeps the port and leaves ASCII names, IP addresses and broken labels alone', () => {
    expect(displayHost(`${ascii('例え.テスト')}:8443`)).toBe('例え.テスト:8443');
    expect(displayHost('example.com:8123')).toBe('example.com:8123');
    expect(displayHost('192.0.2.10:8123')).toBe('192.0.2.10:8123');
    expect(displayHost('[::1]:8123')).toBe('[::1]:8123');
    expect(displayHost('xn--.example')).toBe('xn--.example');
    expect(displayHost('xn--abc!.example')).toBe('xn--abc!.example');
    // "xn--a" decodes to U+0080, which the browser would not accept in a name.
    expect(displayHost('xn--a.example')).toBe('xn--a.example');
  });
});
