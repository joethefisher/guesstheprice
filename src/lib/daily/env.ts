/**
 * Server-only secrets for the seven-house daily (spec daily-7-and-distribution
 * §3, §7.6, §8). Each reader returns null when its env var is absent or too
 * short to be safe, and every caller treats null as "feature off":
 *
 *   DAILY_SEED_SECRET  HMAC key for the daily pick. Absent = seven-house sets
 *                      can't be frozen (the routes answer 503); never falls
 *                      back to a public hash.
 *   IP_HASH_SALT       salt for Game.ipHash. Absent = ipHash is not stored and
 *                      the anonymous IP cap is off (D1 review item 7c).
 *   E2E_SECRET         `x-gtp-test: <secret>` marks an attempt counted=false
 *                      ("test"). Absent = the header is ignored.
 */
import { createHash } from "node:crypto";
import { safeEqual } from "@/lib/hmac";

type Env = Record<string, string | undefined>;

export const DAILY_SEED_SECRET_MIN_LENGTH = 32;
export const IP_HASH_SALT_MIN_LENGTH = 16;
export const E2E_SECRET_MIN_LENGTH = 32;
export const TEST_HEADER = "x-gtp-test";

function secret(raw: string | undefined, min: number): string | null {
  const t = raw?.trim();
  return t && t.length >= min ? t : null;
}

export function dailySeedSecret(env: Env = process.env): string | null {
  return secret(env.DAILY_SEED_SECRET, DAILY_SEED_SECRET_MIN_LENGTH);
}

export function ipHashSalt(env: Env = process.env): string | null {
  return secret(env.IP_HASH_SALT, IP_HASH_SALT_MIN_LENGTH);
}

export function e2eSecret(env: Env = process.env): string | null {
  return secret(env.E2E_SECRET, E2E_SECRET_MIN_LENGTH);
}

/**
 * sha256(ip | dailyNumber | IP_HASH_SALT), hex. The day is in the hash, so
 * the same IP can't be linked across days, and it can't be reversed without
 * the salt. Null when the salt is unset or the IP is unknown.
 */
export function ipHashFor(ip: string | null, dailyNumber: number, env: Env = process.env): string | null {
  const salt = ipHashSalt(env);
  if (!salt || !ip) return null;
  return createHash("sha256").update(`${ip}|${dailyNumber}|${salt}`).digest("hex");
}

/** True when the request carries the e2e header and it matches E2E_SECRET. */
export function isTestRequest(headerValue: string | null, env: Env = process.env): boolean {
  const s = e2eSecret(env);
  return !!s && !!headerValue && safeEqual(headerValue, s);
}
