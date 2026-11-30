/**
 * Small HMAC helpers for signed cookies (gtp_pid, gtp_staff).
 *
 * Node runtime only (node:crypto). Routes that use these must not run on
 * the edge runtime.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256 of `message` under `key`, base64url (no padding). */
export function hmacSha256(key: string, message: string): string {
  return createHmac("sha256", key).update(message).digest("base64url");
}

/**
 * Constant-time string equality. Both sides are hashed first so inputs of
 * different lengths compare in constant time too (timingSafeEqual throws on
 * unequal lengths, and an early length check would leak the length).
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}
