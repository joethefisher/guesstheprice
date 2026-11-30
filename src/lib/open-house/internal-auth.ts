/**
 * Authentication for the worker → Next internal routes (spec §8, §9.6). The scheme is the live
 * worker's (live/src/dealer.ts `signInternal` / `verifyInternalHmac`, the contract):
 *
 *   x-oh-timestamp: unix seconds
 *   x-oh-signature: hex HMAC-SHA256(OPEN_HOUSE_INTERNAL_SECRET, `${timestamp}.${body}`)
 *
 * accepted within ±60 s of our clock. On top of the reference check, each signature is accepted
 * ONCE (replay guard in the store), and cookies are never consulted: a browser session can't
 * reach these routes.
 *
 * Order of refusals: dark (flag off / secret missing) → 404, store missing → 503, body too big →
 * 413, bad or stale signature → 401, replay → 401, then the route's own validation.
 *
 * Node runtime only (node:crypto).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { internalSecret, notFound, openHouseServerOn } from "@/lib/open-house/config";
import { sigKey, SIG_TTL_S, type OpenHouseStore } from "@/lib/open-house/store";

export const HMAC_WINDOW_S = 60;
const TS_RE = /^\d{1,12}$/;
const SIG_RE = /^[0-9a-f]{64}$/;

/** hex HMAC-SHA256(secret, `${timestamp}.${body}`): byte-for-byte the worker's signInternal. */
export function signInternal(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/** The worker's verifyInternalHmac, in Node: format check, ±60 s window, constant-time compare. */
export function verifyInternalSignature(
  secret: string,
  timestampHeader: string | null,
  signatureHeader: string | null,
  body: string,
  nowMs: number,
): boolean {
  if (!timestampHeader || !signatureHeader || !TS_RE.test(timestampHeader) || !SIG_RE.test(signatureHeader)) return false;
  const ts = Number(timestampHeader);
  if (Math.abs(nowMs / 1000 - ts) > HMAC_WINDOW_S) return false;
  const expected = createHmac("sha256", secret).update(`${ts}.${body}`).digest();
  const given = Buffer.from(signatureHeader, "hex");
  // Both are exactly 32 bytes here (SIG_RE), so timingSafeEqual never throws on length.
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type InternalAuth = { ok: true; json: unknown; store: OpenHouseStore } | { ok: false; res: NextResponse };

const err = (status: number, error: string) => ({ ok: false as const, res: NextResponse.json({ error }, { status }) });

export async function authenticateInternal(
  req: NextRequest,
  opts: { store: OpenHouseStore | null; nowMs: number; maxBytes: number; env?: Record<string, string | undefined> },
): Promise<InternalAuth> {
  const env = opts.env ?? process.env;
  const secret = internalSecret(env);
  if (!openHouseServerOn(env) || !secret) return { ok: false, res: notFound() };
  if (!opts.store) return err(503, "store_unavailable");

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > opts.maxBytes) return err(413, "too_large");
  const body = await req.text();
  if (Buffer.byteLength(body, "utf8") > opts.maxBytes) return err(413, "too_large");

  const sig = req.headers.get("x-oh-signature");
  if (!verifyInternalSignature(secret, req.headers.get("x-oh-timestamp"), sig, body, opts.nowMs)) {
    return err(401, "unauthorized");
  }
  // Only a correctly signed request reaches the replay guard, so nobody can pre-spend a key.
  let first: boolean;
  try {
    first = await opts.store.firstUse(sigKey(sig!), SIG_TTL_S);
  } catch {
    return err(503, "store_unavailable");
  }
  if (!first) return err(401, "replayed");

  try {
    return { ok: true, json: JSON.parse(body), store: opts.store };
  } catch {
    return err(400, "invalid_json");
  }
}
