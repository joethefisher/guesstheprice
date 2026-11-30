/**
 * Join tickets (spec §6, §8, §9.4): short-lived HS256 JWTs the worker checks at the WebSocket
 * upgrade (live/src/ticket.ts `verifyTicket`, the contract this file must match; a contract test
 * runs the worker's verifier on tickets minted here).
 *
 * Claims: { v: 1, code, pk, name, si, host?: true, iat, exp, jti } (seconds).
 *  - pk is the playerKey ("u:<userId>" | "a:<gtp_pid>"). Server-to-server only: the worker never
 *    broadcasts it; peers see a random per-game playerId.
 *  - exp − iat = 10 min, the worker's maximum.
 *  - jti: 128 random bits, unique per ticket. NOT ENFORCED YET: today a ticket is signed and
 *    expires after 10 min, but it replays within that window (the worker's TicketClaims schema
 *    strips jti, and nothing calls the `JtiLedger` below). Single-use, the Durable Object
 *    spending each jti on first use, lands in P2 (issue #19; live README "Known gaps"). A ticket
 *    is bound to one code, so only that one object can ever see it, and a per-object ledger will
 *    be complete.
 *
 * Node runtime only (node:crypto).
 */
import { createHmac, randomBytes } from "node:crypto";

export const TICKET_LIFETIME_S = 10 * 60;

export interface TicketClaims {
  v: 1;
  code: string;
  pk: string;
  name: string;
  si: boolean;
  host?: true;
  iat: number;
  exp: number;
  jti: string;
}

/** The worker's pk rule (live/src/ticket.ts TicketClaims.pk). */
export const PLAYER_KEY_RE = /^[ua]:[A-Za-z0-9_-]{1,64}$/;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const HEADER = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));

export function newJti(): string {
  return randomBytes(16).toString("base64url");
}

export function signTicket(claims: TicketClaims, secret: string): string {
  if (!PLAYER_KEY_RE.test(claims.pk)) throw new Error("signTicket: malformed playerKey");
  const body = `${HEADER}.${b64url(JSON.stringify(claims))}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}

export function mintTicket(
  input: { code: string; pk: string; name: string; signedIn: boolean; host: boolean },
  secret: string,
  nowMs: number = Date.now(),
): { token: string; claims: TicketClaims } {
  const iat = Math.floor(nowMs / 1000);
  const claims: TicketClaims = {
    v: 1,
    code: input.code,
    pk: input.pk,
    name: input.name,
    si: input.signedIn,
    ...(input.host ? { host: true as const } : {}),
    iat,
    exp: iat + TICKET_LIFETIME_S,
    jti: newJti(),
  };
  return { token: signTicket(claims, secret), claims };
}

/**
 * Single-use ledger for ticket ids, for the Durable Object that owns one code (not wired yet:
 * P2, issue #19). `use` returns false for a jti it has already seen (a replayed ticket) and
 * records it otherwise. Entries are kept until the ticket's own `exp` (after that the signature
 * check refuses it anyway), so the ledger never holds more than ~10 minutes of joins. Plain JSON,
 * so it fits DO storage.
 */
export class JtiLedger {
  private seen: Map<string, number>;

  constructor(entries: Record<string, number> = {}) {
    this.seen = new Map(Object.entries(entries));
  }

  /** `exp` and `nowS` in seconds. */
  use(jti: string, exp: number, nowS: number): boolean {
    this.prune(nowS);
    if (!jti || this.seen.has(jti)) return false;
    this.seen.set(jti, exp);
    return true;
  }

  prune(nowS: number): void {
    for (const [k, exp] of this.seen) if (exp <= nowS) this.seen.delete(k);
  }

  get size(): number {
    return this.seen.size;
  }

  toJSON(): Record<string, number> {
    return Object.fromEntries(this.seen);
  }
}
