/**
 * The Dealer: where an Open House gets its houses (and their answers) and where it posts results.
 * Postgres + Prisma stay the system of record (spec §2, §7); the worker never touches them
 * directly. Two implementations:
 *
 *  - FixtureDealer: local JSON fixtures (fixtures/listings.json). Used in tests, `wrangler dev`
 *    and staging until P1 lands the Vercel side.
 *  - HttpDealer: the spec §8 internal endpoints on the Next app, HMAC-signed
 *    (`x-oh-timestamp` + `x-oh-signature` = hex HMAC-SHA256(secret, `${timestamp}.${body}`),
 *    ±60 s window on the receiver). P1 implements the receiving routes; `verifyInternalHmac`
 *    below is the reference check the Next routes must match (and the unit tests use it).
 *
 * Answers travel only on the server-to-server deal response, never to a browser (spec §9.1).
 */
import { z } from "zod";
import { LatLng, ListingPublic, type RoundResult, type Settings } from "./protocol";

// ---------------------------------------------------------------- contract types

export interface DealRequest {
  code: string;
  /** 1 = first game in this open house, 2+ = rematches. P1: make the endpoint idempotent on (code, seq). */
  seq: number;
  rounds: number;
  /** Every listing already used in this open house (rematch dedupe). */
  excludeListingIds: string[];
  settings: Settings;
}

/**
 * The deal response. Spec §8 lists `{ openHouseGameId, listings, answers }`; the reveal also needs
 * each house's street address and exact pin, which `ListingPublic` deliberately lacks, so the
 * response carries them in `reveal[]` (server-only, same index as `listings`). P1 must return it.
 */
export const DealResponse = z
  .object({
    openHouseGameId: z.string().min(1),
    listings: z.array(ListingPublic).min(1).max(20),
    answers: z.array(z.number().int().positive()),
    reveal: z.array(z.object({ streetAddress: z.string(), exact: LatLng.nullable() })),
  })
  .refine((d) => d.answers.length === d.listings.length && d.reveal.length === d.listings.length, {
    message: "listings, answers and reveal must have the same length",
  })
  .refine((d) => new Set(d.listings.map((l) => l.id)).size === d.listings.length, { message: "duplicate listing" });
export type Deal = z.infer<typeof DealResponse>;

export interface ResultsPlayer {
  playerId: string;
  /** "u:<userId>" | "a:<gtp_pid>": server-to-server only, never sent to a client. */
  playerKey: string;
  name: string;
  signedIn: boolean;
  left: boolean;
  total: number;
  rank: number;
  roundScores: (number | null)[];
}

export interface ResultsPayload {
  code: string;
  seq: number;
  openHouseGameId: string;
  completedAt: number;
  settings: Settings;
  players: ResultsPlayer[];
  rounds: {
    n: number;
    listingId: string;
    actualPrice: number;
    results: (RoundResult & { playerKey: string; lockMs: number | null })[];
  }[];
  /** "staging" deals are swept nightly by P1 (spec §9.8). Set by the shell. */
  env?: string;
}

export interface StatusPayload {
  code: string;
  status: "lobby" | "playing" | "finished" | "expired";
  at: number;
}

export interface Dealer {
  deal(req: DealRequest, signal?: AbortSignal): Promise<Deal>;
  postResults(p: ResultsPayload, signal?: AbortSignal): Promise<void>;
  postStatus(p: StatusPayload, signal?: AbortSignal): Promise<void>;
}

// ---------------------------------------------------------------- FixtureDealer

export interface FixtureHouse {
  listing: ListingPublic;
  answer: number;
  streetAddress: string;
  exact: LatLng | null;
}

/**
 * Deals from a fixed list, skipping excluded ids, in an order picked by `random` (tests pass a
 * seeded one). Records results/status calls so tests (and `GET /_dev/results` in local dev) can
 * inspect them.
 */
export class FixtureDealer implements Dealer {
  readonly results: ResultsPayload[] = [];
  readonly statuses: StatusPayload[] = [];
  private games = 0;
  constructor(
    readonly houses: FixtureHouse[],
    readonly random: () => number = Math.random,
    readonly opts: { failDeals?: number; failResults?: number } = {},
  ) {}

  async deal(req: DealRequest): Promise<Deal> {
    if (this.opts.failDeals && this.opts.failDeals > 0) {
      this.opts.failDeals--;
      throw new Error("fixture deal failure");
    }
    const exclude = new Set(req.excludeListingIds);
    const pool = this.houses.filter((h) => !exclude.has(h.listing.id));
    // Fisher-Yates with the injected random
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const picked = pool.slice(0, req.rounds);
    if (picked.length === 0) throw new Error("no houses left to deal");
    this.games++;
    return DealResponse.parse({
      openHouseGameId: `fx_${req.code}_${req.seq}_${this.games}`,
      listings: picked.map((h) => h.listing),
      answers: picked.map((h) => h.answer),
      reveal: picked.map((h) => ({ streetAddress: h.streetAddress, exact: h.exact })),
    });
  }

  async postResults(p: ResultsPayload): Promise<void> {
    if (this.opts.failResults && this.opts.failResults > 0) {
      this.opts.failResults--;
      throw new Error("fixture results failure");
    }
    this.results.push(p);
  }

  async postStatus(p: StatusPayload): Promise<void> {
    this.statuses.push(p);
  }
}

// ---------------------------------------------------------------- HMAC (spec §8, §9.6)

export const HMAC_WINDOW_S = 60;
const enc = new TextEncoder();

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** hex HMAC-SHA256(secret, `${timestamp}.${body}`) */
export async function signInternal(secret: string, timestamp: number, body: string): Promise<string> {
  return hex(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${timestamp}.${body}`)));
}

/**
 * The receiver's check (reference for P1's Next routes): timestamp within ±60 s and a
 * constant-time signature compare (crypto.subtle.verify).
 */
export async function verifyInternalHmac(secret: string, timestampHeader: string | null, signatureHeader: string | null, body: string, nowMs: number): Promise<boolean> {
  if (!timestampHeader || !signatureHeader || !/^\d{1,12}$/.test(timestampHeader) || !/^[0-9a-f]{64}$/.test(signatureHeader)) return false;
  const ts = Number(timestampHeader);
  if (Math.abs(nowMs / 1000 - ts) > HMAC_WINDOW_S) return false;
  const sig = new Uint8Array(signatureHeader.match(/../g)!.map((h) => parseInt(h, 16)));
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, enc.encode(`${ts}.${body}`));
}

// ---------------------------------------------------------------- HttpDealer

export interface HttpDealerOpts {
  /** The Next app origin, e.g. https://guesstheprice.ai (staging: the preview deployment). */
  baseUrl: string;
  /** OPEN_HOUSE_INTERNAL_SECRET */
  secret: string;
  /** Vercel deployment-protection bypass for preview deployments (spec §9.8). */
  vercelBypass?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export class DealerHttpError extends Error {
  constructor(readonly status: number, readonly path: string) {
    super(`dealer ${path} → ${status}`);
  }
}

export class HttpDealer implements Dealer {
  constructor(readonly opts: HttpDealerOpts) {}

  private async post(path: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
    const body = JSON.stringify(payload);
    const ts = Math.floor((this.opts.now ?? Date.now)() / 1000);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-oh-timestamp": String(ts),
      "x-oh-signature": await signInternal(this.opts.secret, ts, body),
    };
    if (this.opts.vercelBypass) headers["x-vercel-protection-bypass"] = this.opts.vercelBypass;
    const f = this.opts.fetch ?? fetch;
    const res = await f(new URL(path, this.opts.baseUrl).toString(), { method: "POST", headers, body, signal });
    if (!res.ok) throw new DealerHttpError(res.status, path);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async deal(req: DealRequest, signal?: AbortSignal): Promise<Deal> {
    const raw = await this.post("/api/internal/open-house/deal", req, signal);
    const d = DealResponse.parse(raw);
    if (d.listings.length > req.rounds) throw new Error("deal returned more listings than rounds");
    if (d.listings.some((l) => req.excludeListingIds.includes(l.id))) throw new Error("deal returned an excluded listing");
    return d;
  }

  async postResults(p: ResultsPayload, signal?: AbortSignal): Promise<void> {
    await this.post("/api/internal/open-house/results", p, signal);
  }

  async postStatus(p: StatusPayload, signal?: AbortSignal): Promise<void> {
    await this.post("/api/internal/open-house/status", p, signal);
  }
}
