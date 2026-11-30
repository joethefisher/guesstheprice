/**
 * Invite codes (spec §4): 6 characters from a 31-symbol alphabet without 0 O 1 I L
 * (31^6 ≈ 887M). Typing is case-insensitive. The Next app (P1) generates and stores codes
 * (unique in the DB); the worker only normalizes and validates the one in the URL.
 */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LEN = 6;

const VALID = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LEN}}$`);

/** Upper-cased, trimmed code, or null when it can't be one. */
export function normalizeCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const c = raw.trim().toUpperCase();
  return VALID.test(c) ? c : null;
}

/** A uniformly random code (rejection sampling, no modulo bias). */
export function generateCode(randomBytes: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = "";
  while (out.length < CODE_LEN) {
    for (const b of randomBytes(16)) {
      if (b >= 248) continue; // 248 = 31 * 8
      out += CODE_ALPHABET[b % 31];
      if (out.length === CODE_LEN) break;
    }
  }
  return out;
}

/** A random URL-safe id (player ids, connection ids, round tokens). */
export function randomId(len = 12, randomBytes: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const A = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let out = "";
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b >= 248) continue; // 248 = 62 * 4
      out += A[b % 62];
      if (out.length === len) break;
    }
  }
  return out;
}
