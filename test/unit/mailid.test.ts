import { describe, expect, it } from 'vitest';
import { looksLikeMailId, mailId, parseMailId } from '../../src/shared/mailid';
import { parseSearch } from '../../src/shared/search';

describe('mail IDs', () => {
  it('round-trips real message ids', () => {
    for (const id of [1, 31, 32, 120456888518912, 2 ** 50 + 12345, Number.MAX_SAFE_INTEGER - 1]) {
      const s = mailId(id);
      expect(s).toMatch(/^OI-[0-9A-HJKMNP-TV-Z]{5,8}-[0-9A-HJKMNP-TV-Z]{5}$/);
      expect(parseMailId(s)).toBe(id);
    }
  });

  it('is forgiving like Crockford base32', () => {
    const id = 120456888518912;
    const s = mailId(id);
    expect(parseMailId(s.toLowerCase())).toBe(id);
    expect(parseMailId(s.replace(/-/g, ''))).toBe(id);
    expect(parseMailId(s.replace(/0/g, 'O').replace(/^OI/, 'OI'))).toBe(id);
  });

  it('rejects things that are not mail IDs', () => {
    for (const v of ['', 'hello', 'OI-', 'OI-12345', 'OI-UUUUU-UUUUU', 'XX-12345-67890', 'OI-00000-00000']) expect(looksLikeMailId(v)).toBe(false);
  });

  it('is picked up by search, on its own or with id:', () => {
    const id = 120456888518912;
    expect(parseSearch(mailId(id)).ids).toEqual([id]);
    expect(parseSearch(`id:${mailId(id)}`).ids).toEqual([id]);
    expect(parseSearch(`from:maria ${mailId(id)}`)).toMatchObject({ ids: [id], from: ['maria'], terms: [] });
    expect(parseSearch('invoice').ids).toEqual([]);
  });
});
