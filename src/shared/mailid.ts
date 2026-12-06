// Mail IDs: every message has a permanent, unique number in the database (messages.id). Shown to
// people as "OI-" plus that number in Crockford base32, e.g. OI-3KZ8T-1Q0D0, so it's short, easy to
// read out, and never changes. Search accepts it (id:OI-… or just the ID).

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function mailId(id: number): string {
  let n = Math.floor(id);
  let s = '';
  do {
    s = ALPHABET[n % 32] + s;
    n = Math.floor(n / 32);
  } while (n > 0);
  s = s.padStart(10, '0');
  return `OI-${s.slice(0, -5)}-${s.slice(-5)}`;
}

// The message id inside a mail ID, or null if it isn't one. Forgiving like Crockford's base32:
// any case, dashes optional, O read as 0 and I/L as 1.
export function parseMailId(value: string): number | null {
  const m = /^OI-?([0-9A-Z]{5,8})-?([0-9A-Z]{5})$/i.exec(value.trim());
  if (!m) return null;
  const s = (m[1] + m[2]).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  let n = 0;
  for (const ch of s) {
    const d = ALPHABET.indexOf(ch);
    if (d < 0) return null;
    n = n * 32 + d;
    if (n > Number.MAX_SAFE_INTEGER) return null;
  }
  return n > 0 ? n : null;
}

export function looksLikeMailId(value: string): boolean {
  return parseMailId(value) !== null;
}
