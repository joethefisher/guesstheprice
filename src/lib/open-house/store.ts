/**
 * Open House state in Upstash Redis (spec §8, §9.2, §9.6):
 *
 *  - `oh:active:{listingId}` = openHouseGameId, TTL = the open house's remaining lifetime
 *    (deal.ts claimTtlS; ≤ 24 h, 2 h for staging). Set by the deal before any answer
 *    leaves the server, cleared early by results (or an expiry status). While it exists,
 *    /api/score refuses the listing and /api/saved stores it without a price, so a player can't
 *    look up a live round's answer. One live game per listing: a claim only succeeds on a free
 *    key (or one this game already holds), so two games never share a house and one game's
 *    results can't clear another game's guard.
 *  - `oh:sig:{signature}`, TTL 3 min: each signed internal request is accepted once (replay
 *    guard; the signature window is ±60 s).
 *
 * Open House needs this store: without Upstash the internal routes answer 503 (the deal can't
 * guard its houses), and nothing can be live, so the guards have nothing to check.
 */
import { Redis } from "@upstash/redis";

/** Fallback claim TTL when a caller passes none (the deal always passes claimTtlS). */
export const ACTIVE_TTL_S = 6 * 60 * 60;
export const SIG_TTL_S = 3 * 60;

export const activeKey = (listingId: string) => `oh:active:${listingId}`;
export const sigKey = (sig: string) => `oh:sig:${sig}`;

export interface OpenHouseStore {
  /**
   * Claim up to `need` of `candidates` (in order) for `gameId`. A key is claimable when free or
   * already held by `gameId` (an idempotent re-deal refreshes it). Atomic. Returns the claimed ids.
   */
  claimListings(candidates: string[], gameId: string, need: number, ttlS?: number): Promise<string[]>;
  /** Delete the keys `gameId` holds (compare-and-delete: another game's key is left alone). */
  releaseListings(listingIds: string[], gameId: string): Promise<number>;
  /** The subset of `listingIds` that is in a live game. */
  activeListings(listingIds: string[]): Promise<Set<string>>;
  /** True the first time `key` is seen within `ttlS`. */
  firstUse(key: string, ttlS: number): Promise<boolean>;
}

/** KEYS = candidate keys, ARGV = [gameId, ttlS, need] → 1-based indexes of the claimed keys. */
const CLAIM_LUA = `
local got = {}
local need = tonumber(ARGV[3])
for i, k in ipairs(KEYS) do
  if #got >= need then break end
  local v = redis.call('GET', k)
  if (not v) or v == ARGV[1] then
    redis.call('SET', k, ARGV[1], 'EX', tonumber(ARGV[2]))
    table.insert(got, i)
  end
end
return got
`;

/** KEYS = keys, ARGV = [gameId] → number deleted. */
const RELEASE_LUA = `
local n = 0
for _, k in ipairs(KEYS) do
  if redis.call('GET', k) == ARGV[1] then
    redis.call('DEL', k)
    n = n + 1
  end
end
return n
`;

/** The slice of the Upstash client this store uses (tests pass a fake). */
export interface RedisLike {
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
  mget(...keys: string[]): Promise<unknown[]>;
  set(key: string, value: string, opts: { nx: true; ex: number }): Promise<unknown>;
}

export function upstashStore(redis: RedisLike): OpenHouseStore {
  return {
    async claimListings(candidates, gameId, need, ttlS = ACTIVE_TTL_S) {
      if (candidates.length === 0 || need <= 0) return [];
      const idx = (await redis.eval(CLAIM_LUA, candidates.map(activeKey), [gameId, String(ttlS), String(need)])) as number[] | null;
      return (idx ?? []).map((i) => candidates[Number(i) - 1]).filter((x): x is string => typeof x === "string");
    },
    async releaseListings(listingIds, gameId) {
      if (listingIds.length === 0) return 0;
      return Number((await redis.eval(RELEASE_LUA, listingIds.map(activeKey), [gameId])) ?? 0);
    },
    async activeListings(listingIds) {
      if (listingIds.length === 0) return new Set();
      const vals = await redis.mget(...listingIds.map(activeKey));
      return new Set(listingIds.filter((_, i) => vals[i] != null));
    },
    async firstUse(key, ttlS) {
      return (await redis.set(key, "1", { nx: true, ex: ttlS })) != null;
    },
  };
}

let cached: { url: string; store: OpenHouseStore } | null = null;

/**
 * Local development only (`next dev` + OPEN_HOUSE_DEV_MEMORY_STORE=1, no Upstash configured):
 * one in-process memoryStore, kept on globalThis so every route bundle shares it. Lets the
 * end-to-end suite and local play run the real deal route without touching a real Redis.
 * Never active in a build: `next build` / Vercel run with NODE_ENV=production.
 */
export function devMemoryStore(env: Record<string, string | undefined> = process.env): OpenHouseStore | null {
  if (env.NODE_ENV !== "development" || env.OPEN_HOUSE_DEV_MEMORY_STORE !== "1") return null;
  const g = globalThis as { __openHouseDevStore?: OpenHouseStore };
  g.__openHouseDevStore ??= memoryStore();
  return g.__openHouseDevStore;
}

/** The Upstash-backed store, or null when Upstash isn't configured (see devMemoryStore). */
export function getOpenHouseStore(env: Record<string, string | undefined> = process.env): OpenHouseStore | null {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return devMemoryStore(env);
  if (cached?.url === url) return cached.store;
  // automaticDeserialization off: values are plain strings (game ids), never JSON.
  const redis = new Redis({ url, token, automaticDeserialization: false });
  const store = upstashStore(redis as unknown as RedisLike);
  cached = { url, store };
  return store;
}

/** In-memory store with the same semantics, for tests and local dev. */
export function memoryStore(now: () => number = Date.now): OpenHouseStore & { keys(): Map<string, string> } {
  const m = new Map<string, { v: string; exp: number }>();
  const get = (k: string) => {
    const e = m.get(k);
    if (!e) return null;
    if (e.exp <= now()) {
      m.delete(k);
      return null;
    }
    return e.v;
  };
  return {
    async claimListings(candidates, gameId, need, ttlS = ACTIVE_TTL_S) {
      const got: string[] = [];
      for (const id of candidates) {
        if (got.length >= need) break;
        const v = get(activeKey(id));
        if (v === null || v === gameId) {
          m.set(activeKey(id), { v: gameId, exp: now() + ttlS * 1000 });
          got.push(id);
        }
      }
      return got;
    },
    async releaseListings(listingIds, gameId) {
      let n = 0;
      for (const id of listingIds) {
        if (get(activeKey(id)) === gameId) {
          m.delete(activeKey(id));
          n++;
        }
      }
      return n;
    },
    async activeListings(listingIds) {
      return new Set(listingIds.filter((id) => get(activeKey(id)) !== null));
    },
    async firstUse(key, ttlS) {
      if (get(key) !== null) return false;
      m.set(key, { v: "1", exp: now() + ttlS * 1000 });
      return true;
    },
    keys() {
      const out = new Map<string, string>();
      for (const k of [...m.keys()]) {
        const v = get(k);
        if (v !== null) out.set(k, v);
      }
      return out;
    },
  };
}
