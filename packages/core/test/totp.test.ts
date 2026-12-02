/**
 * TOTP: RFC 6238 Appendix B vectors and the KeePassXC TestTotp cases
 * (parsing of otpauth, KeeOtp and legacy settings, Steam codes).
 */
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  defaultTotp,
  generateTotp,
  otpauthUri,
  parseTotpSettings,
  readTotp,
  sanitizeBase32,
  secondsRemaining,
  totpAttributes,
  validateTotp,
  writeTotpSettings,
  type TotpAlgorithm,
} from '../src/totp';
import { qrMatrix, qrPath } from '../src/totp/qr';

const ascii = (text: string) => base32Encode(new TextEncoder().encode(text));

describe('RFC 6238 test vectors (8 digits, 30 s)', () => {
  const seeds: Record<TotpAlgorithm, string> = {
    SHA1: ascii('12345678901234567890'),
    SHA256: ascii('12345678901234567890123456789012'),
    SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const vectors: [number, string, string, string][] = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  for (const [time, sha1, sha256, sha512] of vectors) {
    it(`T=${time}`, async () => {
      const expected = { SHA1: sha1, SHA256: sha256, SHA512: sha512 };
      for (const algorithm of ['SHA1', 'SHA256', 'SHA512'] as const) {
        const settings = { ...defaultTotp(seeds[algorithm]), digits: 8, algorithm };
        expect(await generateTotp(settings, time)).toBe(expected[algorithm]);
      }
    });
  }

  it('6 digits (KeePassXC testTotpCode)', async () => {
    const settings = defaultTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(await generateTotp(settings, 1234567890)).toBe('005924');
    expect(await generateTotp(settings, 1111111109)).toBe('081804');
  });
});

describe('Steam Guard codes (KeePassXC testSteamTotp)', () => {
  it('parses the legacy and otpauth forms and generates the app codes', async () => {
    const legacy = parseTotpSettings('30;S', '63BEDWCQZKTQWPESARIERL5DTTQFCJTK')!;
    expect(legacy).toMatchObject({ encoder: 'steam', format: 'legacy', digits: 5, period: 30 });
    const uri =
      'otpauth://totp/test:test@example.com?secret=63BEDWCQZKTQWPESARIERL5DTTQFCJTK' +
      '&issuer=Valve&algorithm=SHA1&digits=5&period=30&encoder=steam';
    const settings = parseTotpSettings(uri)!;
    expect(settings).toMatchObject({ encoder: 'steam', format: 'otpauth', digits: 5 });
    expect(await generateTotp(settings, 1511200518)).toBe('FR8RV');
    expect(await generateTotp(settings, 1511200714)).toBe('9P3VP');
    expect(await generateTotp(legacy, 1511200518)).toBe('FR8RV');
  });
});

describe('settings parsing (KeePassXC testParseSecret)', () => {
  it('otpauth URI', () => {
    const uri =
      'otpauth://totp/ACME%20Co:john@example.com?secret=HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ' +
      '&issuer=ACME%20Co&algorithm=SHA1&digits=6&period=30';
    expect(parseTotpSettings(uri)).toEqual({
      secret: 'HXDMVJECJJWSRB3HWIZR4IFUGFTMXBOZ',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      encoder: 'default',
      format: 'otpauth',
    });
    expect(parseTotpSettings(uri.replace('SHA1', 'SHA512'))?.algorithm).toBe('SHA512');
    expect(parseTotpSettings(uri.replace('period=30', 'period=90000'))?.period).toBe(86400);
  });

  it('KeeOtp', () => {
    expect(parseTotpSettings('key=HXDMVJECJJWSRBY%3d&step=25&size=8&otpHashMode=Sha256')).toEqual({
      secret: 'HXDMVJECJJWSRBY=',
      algorithm: 'SHA256',
      digits: 8,
      period: 25,
      encoder: 'default',
      format: 'keeotp',
    });
  });

  it('legacy seed + settings, and empty input', () => {
    const seed = 'gezdgnbvgy3tqojqgezdgnbvgy3tqojq';
    expect(parseTotpSettings('30;8', seed)).toMatchObject({
      format: 'legacy',
      digits: 8,
      period: 30,
    });
    expect(parseTotpSettings('', seed)).toMatchObject({ format: 'legacy', digits: 6, period: 30 });
    expect(parseTotpSettings('', '')).toBeNull();
    expect(parseTotpSettings('30;8', '')).toBeNull();
  });

  it('reads the attribute formats in KeePassXC order', () => {
    const attrs = (map: Record<string, string>) => (name: string) => map[name];
    expect(readTotp(attrs({ otp: 'otpauth://totp/x:y?secret=GEZDGNBV' }))?.secret).toBe('GEZDGNBV');
    expect(readTotp(attrs({ 'TOTP Seed': 'GEZDGNBV', 'TOTP Settings': '60;7' }))).toMatchObject({
      period: 60,
      digits: 7,
      format: 'legacy',
    });
    expect(
      readTotp(
        attrs({
          'TimeOtp-Secret-Base32': 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
          'TimeOtp-Algorithm': 'HMAC-SHA-256',
          'TimeOtp-Length': '8',
        }),
      ),
    ).toMatchObject({ algorithm: 'SHA256', digits: 8, period: 30 });
    expect(readTotp(attrs({}))).toBeNull();
  });
});

describe('writing settings', () => {
  it('writes otpauth with issuer and account like KeePassXC', () => {
    const settings = { ...defaultTotp('gezd gnbv'), digits: 8, algorithm: 'SHA256' as const };
    expect(writeTotpSettings(settings, 'ACME Co', 'john@example.com')).toBe(
      'otpauth://totp/ACME%20Co:john%40example.com?secret=GEZDGNBV&period=30&digits=8&issuer=ACME%20Co&algorithm=SHA256',
    );
    expect(writeTotpSettings(defaultTotp('AAAA'), '', '')).toBe(
      'otpauth://totp/KeePassXC:none?secret=AAAA&period=30&digits=6&issuer=KeePassXC',
    );
  });

  it('writes the legacy and KeeOtp forms', () => {
    expect(writeTotpSettings({ ...defaultTotp('A'), format: 'legacy' }, 't', 'u')).toBe('30;6');
    expect(
      writeTotpSettings({ ...defaultTotp('A'), format: 'legacy', encoder: 'steam' }, 't', 'u'),
    ).toBe('30;S');
    expect(
      writeTotpSettings({ ...defaultTotp('ab'), format: 'keeotp', algorithm: 'SHA512' }, 't', 'u'),
    ).toBe('key=AB&size=6&step=30&otpHashMode=SHA512');
  });

  it('turns settings into attributes (Entry::setTotp)', () => {
    expect(totpAttributes(defaultTotp('AAAA'), 'T', 'U')).toEqual({
      set: [{ name: 'otp', value: expect.stringContaining('secret=AAAA'), protected: true }],
      remove: ['otp', 'TOTP Seed', 'TOTP Settings'],
    });
    expect(totpAttributes({ ...defaultTotp('AAAA'), format: 'legacy' }, 'T', 'U').set).toEqual([
      { name: 'TOTP Seed', value: 'AAAA', protected: true },
      { name: 'TOTP Settings', value: '30;6', protected: false },
    ]);
    expect(totpAttributes(null, 'T', 'U').set).toEqual([]);
  });

  it('round-trips through the otpauth URI', () => {
    const settings = { ...defaultTotp('JBSWY3DPEHPK3PXP'), period: 60, digits: 7 };
    const parsed = parseTotpSettings(otpauthUri(settings, '예시 사이트', 'user@example.com'))!;
    expect(parsed).toMatchObject({ secret: 'JBSWY3DPEHPK3PXP', period: 60, digits: 7 });
    expect(otpauthUri(settings, '예시 사이트', 'user')).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe('base32 and helpers', () => {
  it('sanitises like Base32::sanitizeInput', () => {
    expect(sanitizeBase32('ab 01 8=-x')).toBe('ABOLBX');
  });

  it('decodes and encodes', () => {
    const bytes = new TextEncoder().encode('hello world');
    expect(base32Encode(bytes)).toBe('NBSWY3DPEB3W64TMMQ');
    expect(new TextDecoder().decode(base32Decode('nbswy3dpeb3w64tmmq======')!)).toBe('hello world');
    expect(base32Decode('')).toBeNull();
  });

  it('validates', () => {
    expect(validateTotp(defaultTotp(''))).toBe('totp_invalid_key');
    expect(validateTotp({ ...defaultTotp('AAAA'), period: 0 })).toBe('totp_invalid_period');
    expect(validateTotp({ ...defaultTotp('AAAA'), digits: 11 })).toBe('totp_invalid_digits');
    expect(validateTotp(defaultTotp('AAAA'))).toBeNull();
  });

  it('counts the seconds left in the period', () => {
    expect(secondsRemaining(30, 61_000)).toBe(29);
    expect(secondsRemaining(30, 90_000)).toBe(30);
  });

  it('draws a QR matrix for an otpauth URI and refuses non-ASCII text', () => {
    const matrix = qrMatrix(otpauthUri(defaultTotp('JBSWY3DPEHPK3PXP'), 'Example', 'user'));
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(qrPath(matrix)).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(() => qrMatrix('비밀')).toThrow(RangeError);
  });
});
