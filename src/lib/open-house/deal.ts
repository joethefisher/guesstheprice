/**
 * The deal (spec §8 `POST /api/internal/open-house/deal`): the worker asks for `rounds` houses
 * for game `seq` of open house `code`. Contract: live/src/dealer.ts (DealRequest → DealResponse,
 * including `reveal[]`: each house's street address and exact pin, server-only, same order).
 *
 * Picks random playable listings, excluding the dailies (yesterday/today/tomorrow ET, so a game
 * that runs across midnight can't hold the next daily house), every listing this open house has
 * used, and the worker's `excludeListingIds`; at most 2 per state. Each house is claimed in the
 * store (`oh:active`) BEFORE the deal row exists or any answer leaves, so /api/score and
 * /api/saved refuse it for the whole game: the claim lasts as long as the open house can
 * (its remaining lifetime, ≤ 24 h, so even an untimed round can't outlive it; spec §8 said
 * 6 h) and is released early by results / an expiry status. Staging deals claim for 2 h.
 *
 * Idempotent on (code, seq): a repeat returns the same game (same houses, the answer SNAPSHOT,
 * same id) and refreshes its claims. Two concurrent first calls race on the unique index; the
 * loser releases its claims and returns the winner's deal.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { MAX_AGE_MS, ROUNDS_MAX, ROUNDS_MIN, Settings } from "@/lib/open-house/protocol";
import { normalizeCode } from "@/lib/open-house/codes";
import type { OpenHouseRepo } from "@/lib/open-house/repo";
import type { OpenHouseStore } from "@/lib/open-house/store";
import type { ListingPublic } from "@/lib/game";

export const MAX_PER_STATE = 2;
/** Random playable listings fetched per deal, before the per-state cap and the claims. */
export const POOL_SIZE = 200;
export const MAX_EXCLUDE = 5000;
export const DEAL_MAX_BYTES = 256 * 1024;

export const DealRequestBody = z.object({
  code: z.string().max(16),
  seq: z.number().int().min(1).max(10_000),
  rounds: z.number().int().min(ROUNDS_MIN).max(ROUNDS_MAX),
  excludeListingIds: z.array(z.string().min(1).max(64)).max(MAX_EXCLUDE),
  settings: Settings,
});
export type DealRequestBody = z.infer<typeof DealRequestBody>;

export interface DealResponseBody {
  openHouseGameId: string;
  listings: ListingPublic[];
  answers: number[];
  reveal: { streetAddress: string; exact: { lat: number; lng: number } | null }[];
}

export type ServiceResult<T> = { status: 200; body: T } | { status: number; body: { error: string } };

const fail = (status: number, error: string) => ({ status, body: { error } });

/** YYYY-MM-DD in America/New_York at `ms`. */
export function dateETAtMs(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

function shiftDate(dateET: string, days: number): string {
  const d = new Date(dateET + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The ET dates whose daily houses a deal at `nowMs` must avoid. */
export function dailyDatesAround(nowMs: number): string[] {
  const today = dateETAtMs(nowMs);
  return [shiftDate(today, -1), today, shiftDate(today, 1)];
}

/** Keep pool order; at most `max` listings per state. */
export function capPerState<T extends { state: string }>(pool: T[], max = MAX_PER_STATE): T[] {
  const n = new Map<string, number>();
  return pool.filter((l) => {
    const c = n.get(l.state) ?? 0;
    if (c >= max) return false;
    n.set(l.state, c + 1);
    return true;
  });
}

export const STAGING_CLAIM_TTL_S = 2 * 60 * 60;
const CLAIM_MARGIN_S = 5 * 60;

/** Seconds an `oh:active` claim lives for a deal in an open house expiring at `expiresAt`. */
export function claimTtlS(expiresAt: Date, nowMs: number, env: "production" | "staging"): number {
  if (env === "staging") return STAGING_CLAIM_TTL_S;
  const left = Math.ceil((expiresAt.getTime() - nowMs) / 1000) + CLAIM_MARGIN_S;
  return Math.max(CLAIM_MARGIN_S, Math.min(MAX_AGE_MS / 1000 + CLAIM_MARGIN_S, left));
}

export const newDealId = () => `ohg_${randomBytes(12).toString("base64url")}`;

async function resend(
  repo: OpenHouseRepo,
  store: OpenHouseStore,
  deal: { id: string; listingIds: string[]; answers: number[] },
  ttlS: number,
): Promise<ServiceResult<DealResponseBody>> {
  const houses = await repo.dealHouses(deal.listingIds, { playableOnly: false });
  if (houses.length !== deal.listingIds.length) return fail(409, "deal_unavailable");
  // Refresh this game's guards (a no-op on a key another game has taken since).
  await store.claimListings(deal.listingIds, deal.id, deal.listingIds.length, ttlS);
  return {
    status: 200,
    body: {
      openHouseGameId: deal.id,
      listings: houses.map((h) => h.listing),
      answers: deal.answers,
      reveal: houses.map((h) => ({ streetAddress: h.streetAddress, exact: h.exact })),
    },
  };
}

export async function dealOpenHouse(
  deps: { repo: OpenHouseRepo; store: OpenHouseStore; nowMs: number; env: "production" | "staging" },
  input: unknown,
): Promise<ServiceResult<DealResponseBody>> {
  const parsed = DealRequestBody.safeParse(input);
  if (!parsed.success) return fail(400, "invalid_request");
  const req = parsed.data;
  const code = normalizeCode(req.code);
  if (!code) return fail(400, "invalid_request");
  const { repo, store, nowMs } = deps;

  const oh = await repo.findOpenHouse(code);
  if (!oh) return fail(404, "not_found");
  if (oh.status === "expired" || oh.expiresAt.getTime() <= nowMs) return fail(410, "expired");

  const ttlS = claimTtlS(oh.expiresAt, nowMs, deps.env);
  const existing = await repo.findDeal(oh.id, req.seq);
  if (existing) {
    if (existing.completedAt) return fail(409, "already_completed");
    return resend(repo, store, existing, ttlS);
  }

  const exclude = new Set(req.excludeListingIds);
  for (const id of await repo.usedListingIds(oh.id)) exclude.add(id);
  for (const id of await repo.dailyListingIds(dailyDatesAround(nowMs))) exclude.add(id);

  const pool = capPerState(await repo.pickPool([...exclude], POOL_SIZE));
  const id = newDealId();
  const claimed = await store.claimListings(pool.map((p) => p.id), id, req.rounds, ttlS);
  const release = () => store.releaseListings(claimed, id).catch(() => 0);

  let houses;
  try {
    houses = claimed.length ? await repo.dealHouses(claimed, { playableOnly: true }) : [];
  } catch (e) {
    await release();
    throw e;
  }
  if (houses.length === 0) {
    await release();
    return fail(409, "no_listings");
  }
  const dropped = claimed.filter((c) => !houses.some((h) => h.listing.id === c));
  if (dropped.length) await store.releaseListings(dropped, id).catch(() => 0);

  try {
    await repo.createDeal({
      id,
      openHouseId: oh.id,
      seq: req.seq,
      settings: { ...req.settings, env: deps.env },
      listingIds: houses.map((h) => h.listing.id),
      answers: houses.map((h) => h.answer),
    });
  } catch (e) {
    await release();
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await repo.findDeal(oh.id, req.seq);
      if (winner && !winner.completedAt) return resend(repo, store, winner, ttlS);
      return fail(409, "already_completed");
    }
    throw e;
  }
  await repo.setStatus(oh.id, "playing", new Date(nowMs));

  return {
    status: 200,
    body: {
      openHouseGameId: id,
      listings: houses.map((h) => h.listing),
      answers: houses.map((h) => h.answer),
      reveal: houses.map((h) => ({ streetAddress: h.streetAddress, exact: h.exact })),
    },
  };
}
