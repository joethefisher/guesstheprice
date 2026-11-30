/**
 * Server-read feature flags. Spec: daily-7-and-distribution §4.3, §11.
 * Read on the server and pass the result down as props; never read in a
 * client component.
 *
 *   DAILY7_START_NUMBER   positive integer. Daily numbers >= it run the
 *                         seven-house daily. Global per day, never per user.
 *                         Unset or invalid = never (legacy single house).
 *   FEATURE_FREE_ENDLESS  "1" = endless Free mode for everyone. Anything
 *                         else = off.
 *   gtp_staff cookie      set by GET /api/flags/staff?token=STAFF_FLAG_TOKEN.
 *                         Staff get endless Free mode and the preview daily
 *                         set (dailyNumber = 1_000_000 + n, never counted).
 *
 * Staff cookie value: `v1.<expEpochSeconds>.<sig>`, where sig is
 * HMAC-SHA256 over "gtp_staff.v1:<exp>" keyed by STAFF_FLAG_TOKEN. The
 * 30-day expiry is inside the signed payload, so editing Max-Age or the
 * value client-side doesn't extend it. Rotating or unsetting
 * STAFF_FLAG_TOKEN revokes every staff cookie at once.
 *
 * D1: defined and tested, consumed nowhere yet, so production behaviour is
 * unchanged with every env var absent.
 */
import type { NextRequest } from "next/server";
import { hmacSha256, safeEqual } from "@/lib/hmac";

export const STAFF_COOKIE = "gtp_staff";
export const STAFF_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
/** Shorter tokens are treated as unset (route disabled): no brute-forceable tokens. */
export const STAFF_TOKEN_MIN_LENGTH = 32;
/** Staff preview daily sets live at 1_000_000 + n so they never mix with live days. */
export const DAILY_PREVIEW_OFFSET = 1_000_000;

const STAFF_SIG_CONTEXT = "gtp_staff.v1:";
// Allowed clock skew when checking an expiry that is suspiciously far out.
const SKEW_SECONDS = 60;

type Env = Record<string, string | undefined>;

export interface Flags {
  /** First daily number that runs seven-house, or null = never. */
  daily7StartNumber: number | null;
  /** Endless Free mode (env flag, or staff override). */
  freeEndless: boolean;
  /** Request carries a valid gtp_staff cookie. */
  staff: boolean;
  /** May play the preview daily set (staff only). */
  dailyPreview: boolean;
}

export function parseDaily7StartNumber(raw: string | undefined): number | null {
  if (raw == null) return null;
  const t = raw.trim();
  // Positive integer, no sign/decimals/exponent, below 1_000_000 (the preview range).
  if (!/^[1-9]\d{0,5}$/.test(t)) return null;
  return Number(t);
}

/** Whether live daily `dailyNumber` runs seven-house. Always false while the flag is unset. */
export function isSevenHouseDay(
  dailyNumber: number,
  flags: Pick<Flags, "daily7StartNumber">,
): boolean {
  return flags.daily7StartNumber !== null && dailyNumber >= flags.daily7StartNumber;
}

/** The configured staff token, or null (missing or too short = staff route disabled). */
export function staffToken(env: Env = process.env): string | null {
  const t = env.STAFF_FLAG_TOKEN?.trim();
  return t && t.length >= STAFF_TOKEN_MIN_LENGTH ? t : null;
}

/** A signed staff cookie value valid for 30 days, or null when staff flags are disabled. */
export function signStaffCookie(
  nowMs: number = Date.now(),
  env: Env = process.env,
): { value: string; expiresAt: Date } | null {
  const key = staffToken(env);
  if (!key) return null;
  const exp = Math.floor(nowMs / 1000) + STAFF_COOKIE_MAX_AGE_SECONDS;
  const payload = `v1.${exp}`;
  return {
    value: `${payload}.${hmacSha256(key, STAFF_SIG_CONTEXT + exp)}`,
    expiresAt: new Date(exp * 1000),
  };
}

/** True only for an untampered, unexpired cookie signed with the current token. */
export function verifyStaffCookie(
  value: string | null | undefined,
  nowMs: number = Date.now(),
  env: Env = process.env,
): boolean {
  const key = staffToken(env);
  if (!value || !key) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !/^\d{1,12}$/.test(parts[1])) return false;
  if (!safeEqual(parts[2], hmacSha256(key, STAFF_SIG_CONTEXT + parts[1]))) return false;
  const exp = Number(parts[1]);
  const now = Math.floor(nowMs / 1000);
  return exp > now && exp <= now + STAFF_COOKIE_MAX_AGE_SECONDS + SKEW_SECONDS;
}

export function staffCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: STAFF_COOKIE_MAX_AGE_SECONDS,
  };
}

export function getFlags(
  opts: { staffCookie?: string | null; env?: Env; nowMs?: number } = {},
): Flags {
  const env = opts.env ?? process.env;
  const staff = verifyStaffCookie(opts.staffCookie, opts.nowMs ?? Date.now(), env);
  return {
    daily7StartNumber: parseDaily7StartNumber(env.DAILY7_START_NUMBER),
    freeEndless: env.FEATURE_FREE_ENDLESS === "1" || staff,
    staff,
    dailyPreview: staff,
  };
}

/** Flags for a route handler request (reads the gtp_staff cookie). */
export function getRequestFlags(req: Pick<NextRequest, "cookies">, env: Env = process.env): Flags {
  return getFlags({ staffCookie: req.cookies.get(STAFF_COOKIE)?.value ?? null, env });
}
