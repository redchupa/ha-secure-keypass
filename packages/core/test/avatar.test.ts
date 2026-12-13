import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio, parseColor } from '../src/contrast';
import { siteAvatar, siteKey, siteTitle } from '../src/theme/avatar';

describe('site avatars (M11)', () => {
  it('uses the registrable domain, so every page of a site looks the same', () => {
    expect(siteKey('https://shop.example.co.uk/cart')).toBe('example.co.uk');
    expect(siteKey('www.example.com')).toBe('example.com');
    expect(siteKey('', 'My Router')).toBe('my router');
    const a = siteAvatar('https://shop.example.com', 'Shop');
    const b = siteAvatar('https://mail.example.com/inbox', 'Mail');
    expect(a.background).toBe(b.background);
    expect(siteAvatar('https://example.org').background).not.toBe(a.background);
  });

  it('shows the first letter of the title, else of the site', () => {
    expect(siteAvatar('https://example.com', 'bank of example').letter).toBe('B');
    expect(siteAvatar('https://example.com').letter).toBe('E');
    expect(siteAvatar('', '  ☆ 은행 ').letter).toBe('은');
    expect(siteAvatar('', '').letter).toBe('');
    expect(siteAvatar('https://192.168.0.1', '').letter).toBe('1');
  });

  it('keeps the letter readable on every colour', () => {
    for (let i = 0; i < 400; i++) {
      const avatar = siteAvatar(`https://site${i}.example${i % 7}.com`, `Site ${i}`);
      expect(avatar.background).toMatch(/^#[0-9a-f]{6}$/);
      const ratio = contrastRatio(parseColor(avatar.foreground)!, parseColor(avatar.background)!);
      expect(ratio).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('names a site from its address', () => {
    expect(siteTitle('https://shop.example.com/login')).toBe('Example');
    expect(siteTitle('github.com')).toBe('Github');
    expect(siteTitle('')).toBe('');
  });
});
