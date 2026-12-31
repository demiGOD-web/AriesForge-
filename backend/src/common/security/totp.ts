import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s) with no third-party dependency. */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(bytes = 20): string { return base32Encode(randomBytes(bytes)); }

export function hotp(key: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = createHmac('sha1', key).update(msg).digest();
  const offset = h[h.length - 1] & 15;
  const bin = ((h[offset] & 0x7f) << 24) | (h[offset + 1] << 16) | (h[offset + 2] << 8) | h[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export function totpStep(nowMs: number): number { return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS); }

/**
 * Returns the matched time step, or null. Accepts +/- `window` steps of clock drift.
 * Pass `lastUsedStep` to refuse a step that was already used (a code works once).
 */
export function verifyTotp(secret: string, code: string, nowMs: number = Date.now(), window = 1, lastUsedStep?: number | null): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  let key: Buffer;
  try { key = base32Decode(secret); } catch { return null; }
  const current = totpStep(nowMs);
  let matched: number | null = null;
  for (let step = current - window; step <= current + window; step++) {
    const expected = Buffer.from(hotp(key, step));
    const given = Buffer.from(code);
    // Evaluate every candidate (no early exit) so timing does not reveal which step matched.
    if (timingSafeEqual(expected, given) && matched === null && (lastUsedStep == null || step > lastUsedStep)) matched = step;
  }
  return matched;
}

export function otpauthUri(secret: string, accountEmail: string, issuer = 'AriesForge Platform'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountEmail)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&period=${TOTP_PERIOD_SECONDS}&digits=6`;
}
