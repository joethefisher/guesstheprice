/**
 * Player identity for daily attempts (and Open House later).
 * Spec: daily-7-and-distribution §3 "Identity", §8.
 *
 * playerKey:
 *   - signed in: "u:<userId>"
 *   - anonymous: "a:<pid>", where pid comes from the `gtp_pid` cookie
 *
 * gtp_pid: a random 128-bit id (32 hex chars), HMAC-SHA256 signed with
 * AUTH_SECRET, httpOnly, Secure (in production), SameSite=Lax, 400 days.
 * Cookie value: `<pid>.<base64url sig>`. A forged, unsigned or malformed
 * value is treated as absent, so `ensurePid` re-issues a fresh pid.
 *
 * The identity always comes from the session or this cookie, NEVER from a
 * request body.
 *
 * Rotating AUTH_SECRET invalidates every pid (and signs everyone out of
 * NextAuth anyway); anonymous players then get a new identity.
 *
 * D1: library only. Nothing calls `ensurePid` yet, so production sets no
 * new cookie until the D2 daily routes ship.
 */
import { randomBytes } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { hmacSha256, safeEqual } from "@/lib/hmac";

export const PID_COOKIE = "gtp_pid";
export const PID_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

const PID_RE = /^[0-9a-f]{32}$/;
// Domain separation: AUTH_SECRET is also NextAuth's key material.
const SIG_CONTEXT = "gtp_pid.v1:";

export type PlayerKey = `u:${string}` | `a:${string}`;

function authSecret(): string | null {
  const s = process.env.AUTH_SECRET;
  return s && s.length > 0 ? s : null;
}

/** A fresh random 128-bit pid, as 32 lowercase hex chars. */
export function mintPid(): string {
  return randomBytes(16).toString("hex");
}

/** `<pid>.<sig>`. Throws if AUTH_SECRET is missing (fail closed). */
export function signPid(pid: string, secret: string | null = authSecret()): string {
  if (!secret) throw new Error("AUTH_SECRET is required to sign gtp_pid");
  if (!PID_RE.test(pid)) throw new Error("signPid: malformed pid");
  return `${pid}.${hmacSha256(secret, SIG_CONTEXT + pid)}`;
}

/** Returns the pid if the cookie value is well-formed and correctly signed, else null. */
export function verifyPidCookie(
  value: string | null | undefined,
  secret: string | null = authSecret(),
): string | null {
  if (!value || !secret) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null; // unsigned
  const pid = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!PID_RE.test(pid) || sig.length === 0) return null;
  return safeEqual(sig, hmacSha256(secret, SIG_CONTEXT + pid)) ? pid : null;
}

export function pidCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: PID_MAX_AGE_SECONDS,
  };
}

/** The verified pid from the request's gtp_pid cookie, or null. Never mints. */
export function readPid(req: Pick<NextRequest, "cookies">): string | null {
  return verifyPidCookie(req.cookies.get(PID_COOKIE)?.value);
}

/**
 * Returns the request's verified pid, or mints one and sets the cookie on
 * `res`. Minting happens at most once per browser: once the signed cookie
 * comes back, the same pid is returned and no Set-Cookie is written.
 */
export function ensurePid(
  req: Pick<NextRequest, "cookies">,
  res: Pick<NextResponse, "cookies">,
): { pid: string; minted: boolean } {
  const existing = readPid(req);
  if (existing) return { pid: existing, minted: false };
  const pid = mintPid();
  res.cookies.set(PID_COOKIE, signPid(pid), pidCookieOptions());
  return { pid, minted: true };
}

/** Session user wins over the anonymous pid. Null when neither exists. */
export function playerKeyFor(identity: {
  userId?: string | null;
  pid?: string | null;
}): PlayerKey | null {
  if (identity.userId) return `u:${identity.userId}`;
  if (identity.pid) return `a:${identity.pid}`;
  return null;
}
