/**
 * Open House feature flag and secrets (spec multiplayer §8, §9.6, §12).
 *
 *   FEATURE_OPEN_HOUSE          unset / anything else = OFF: every Open House route 404s, and
 *                               /api/score + /api/saved make no extra call (unchanged behaviour).
 *                               "staff" = the public routes need a valid gtp_staff cookie; the
 *                               internal (worker) routes and the answer guards are on.
 *                               "1" = on for everyone.
 *   OPEN_HOUSE_INTERNAL_SECRET  HMAC key shared with the live worker (dealer.ts). Missing or
 *                               shorter than 32 chars = the internal routes 404 (disabled).
 *   OPEN_HOUSE_TOKEN_SECRET     HS256 key for join tickets (the worker's ticket.ts verifies).
 *                               Missing or short = the ticket route answers 503 not_configured.
 *   OPEN_HOUSE_WS_URL           wss origin of the live worker, e.g. wss://live.guesstheprice.ai.
 *
 * Read on the server only. The client gets the result as a prop (spec §12: no NEXT_PUBLIC mirror).
 */
import { NextResponse } from "next/server";
import { STAFF_COOKIE, verifyStaffCookie } from "@/lib/flags";

type Env = Record<string, string | undefined>;

export type OpenHouseFlag = "off" | "staff" | "on";

/** Secrets shorter than this are treated as unset: no brute-forceable keys. */
export const OPEN_HOUSE_SECRET_MIN_LENGTH = 32;

export function openHouseFlag(env: Env = process.env): OpenHouseFlag {
  const v = env.FEATURE_OPEN_HOUSE?.trim();
  if (v === "1") return "on";
  if (v === "staff") return "staff";
  return "off";
}

/** Server-side features (internal routes, the /api/score + /api/saved guards): any value but off. */
export function openHouseServerOn(env: Env = process.env): boolean {
  return openHouseFlag(env) !== "off";
}

/** Public routes: on for everyone, or "staff" plus a valid gtp_staff cookie. */
export function openHousePublicOn(
  req: { cookies: { get(name: string): { value: string } | undefined } },
  env: Env = process.env,
  nowMs: number = Date.now(),
): boolean {
  const f = openHouseFlag(env);
  if (f === "on") return true;
  if (f === "staff") return verifyStaffCookie(req.cookies.get(STAFF_COOKIE)?.value ?? null, nowMs, env);
  return false;
}

function secret(raw: string | undefined): string | null {
  const s = raw?.trim();
  return s && s.length >= OPEN_HOUSE_SECRET_MIN_LENGTH ? s : null;
}

export function internalSecret(env: Env = process.env): string | null {
  return secret(env.OPEN_HOUSE_INTERNAL_SECRET);
}

export function tokenSecret(env: Env = process.env): string | null {
  return secret(env.OPEN_HOUSE_TOKEN_SECRET);
}

/** `wss://host` (no trailing slash), or null when unset / not a ws(s) URL. */
export function liveWsOrigin(env: Env = process.env): string | null {
  const raw = env.OPEN_HOUSE_WS_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "wss:" && u.protocol !== "ws:") return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/**
 * Deal rows made by a non-production deployment (a preview + the staging worker) are flagged
 * `settings.env = "staging"` so the nightly sweep can drop them (spec §9.8).
 */
export function dealEnv(env: Env = process.env): "production" | "staging" {
  return env.VERCEL_ENV === "production" ? "production" : "staging";
}

/** The response for every Open House route while it is dark: indistinguishable from no route. */
export function notFound(): NextResponse {
  return NextResponse.json({ error: "not found" }, { status: 404 });
}

export const NO_STORE = { "cache-control": "no-store" } as const;
