/**
 * Join tickets (spec §6, §9.4): short-lived HS256 JWTs minted by the Next app's
 * `POST /api/open-house/[code]/ticket` (P1) and checked here at the WebSocket upgrade, before any
 * Durable Object is touched. `signTicket` is the reference minting code for P1 and the tests.
 *
 * Claims: { v: 1, code, pk: playerKey ("u:<id>" | "a:<pid>"), name, si: signed in,
 *           host: true when pk is the open house's creator, iat, exp } (seconds).
 * Only HS256 is accepted; exp − iat may not exceed TICKET_MAX_LIFETIME_S.
 */
import { z } from "zod";
import { cleanName } from "./protocol";
import { normalizeCode } from "./codes";

/** Spec §8: tickets live 10 min. P1 should also add a `jti` and the DO keep it single-use (follow-up). */
export const TICKET_MAX_LIFETIME_S = 10 * 60;
/** Clock skew tolerated on `iat` (a Vercel clock slightly ahead of ours). */
const SKEW_S = 30;

export const TicketClaims = z.object({
  v: z.literal(1),
  code: z.string(),
  pk: z.string().regex(/^[ua]:[A-Za-z0-9_-]{1,64}$/),
  name: z.string(),
  si: z.boolean(),
  host: z.boolean().optional(),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type TicketClaims = z.infer<typeof TicketClaims>;

/** What the worker forwards to the Durable Object after a successful check. */
export interface Player {
  code: string;
  pk: string;
  name: string;
  si: boolean;
  host: boolean;
}

const enc = new TextEncoder();

function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const HEADER = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));

export async function signTicket(claims: TicketClaims, secret: string): Promise<string> {
  const body = `${HEADER}.${b64urlEncode(enc.encode(JSON.stringify(claims)))}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
  return `${body}.${b64urlEncode(sig)}`;
}

export type TicketCheck = { ok: true; player: Player } | { ok: false; reason: "malformed" | "signature" | "expired" | "code" | "claims" };

/**
 * Verify a ticket for `pathCode` (already normalized). Signature first (constant-time via
 * crypto.subtle.verify), then claims: exp in the future, lifetime ≤ 10 min, code matches.
 */
export async function verifyTicket(token: string | null, secret: string, pathCode: string, nowMs: number): Promise<TicketCheck> {
  if (!token || token.length > 2048) return { ok: false, reason: "malformed" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [h, p, sg] = parts;
  const hb = b64urlDecode(h);
  const pb = b64urlDecode(p);
  const sb = b64urlDecode(sg);
  if (!hb || !pb || !sb) return { ok: false, reason: "malformed" };
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(hb));
    payload = JSON.parse(new TextDecoder().decode(pb));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!header || typeof header !== "object" || (header as { alg?: unknown }).alg !== "HS256") return { ok: false, reason: "malformed" };
  const valid = await crypto.subtle.verify("HMAC", await key(secret), sb, enc.encode(`${h}.${p}`));
  if (!valid) return { ok: false, reason: "signature" };
  const c = TicketClaims.safeParse(payload);
  if (!c.success) return { ok: false, reason: "claims" };
  const now = Math.floor(nowMs / 1000);
  const t = c.data;
  if (t.exp <= now || t.iat > now + SKEW_S || t.exp - t.iat > TICKET_MAX_LIFETIME_S) return { ok: false, reason: "expired" };
  if (normalizeCode(t.code) !== pathCode) return { ok: false, reason: "code" };
  const name = cleanName(t.name);
  if (!name) return { ok: false, reason: "claims" };
  return { ok: true, player: { code: pathCode, pk: t.pk, name, si: t.si, host: t.host === true } };
}
