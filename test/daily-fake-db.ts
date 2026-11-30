/**
 * In-memory stand-in for the Prisma client, covering exactly the calls the
 * daily routes (and the guarded existing routes) make. It enforces the
 * constraints the code relies on:
 *   - Game @@unique([dailyNumber, playerKey])  -> P2002
 *   - Round @@unique([gameId, roundNumber])     -> P2002
 *   - DailySet @id dailyNumber (createMany skipDuplicates = ON CONFLICT DO NOTHING)
 *   - SavedHome @@unique([userId, listingId])
 * Interactive transactions run one at a time and roll back on throw.
 *
 * `dailySetReads` records every DailySet select so tests can assert that
 * `answers` is only read by the scoring path. `touched` records every
 * model.method call so flags-off tests can assert zero daily DB access.
 */
import type { Prisma } from "@prisma/client";

type Row = Record<string, unknown>;

export interface FakeListing {
  id: string;
  state: string;
  city: string;
  neighborhood?: string | null;
  streetAddress: string;
  listPrice: number | null;
  soldPrice: number;
  latitude?: number | null;
  longitude?: number | null;
  isActive?: boolean;
  qualityScore?: number;
  beds?: number;
  baths?: number;
}

function p2002(target: string): Error {
  return Object.assign(new Error(`Unique constraint failed on ${target}`), { code: "P2002" });
}

function pick(row: Row, select?: Record<string, unknown>): Row {
  if (!select) return { ...row };
  const out: Row = {};
  for (const [k, v] of Object.entries(select)) if (v) out[k] = row[k];
  return out;
}

function matchValue(actual: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== "object" || cond instanceof Date || Array.isArray(cond)) {
    return actual === cond;
  }
  const c = cond as Record<string, unknown>;
  if ("in" in c) return (c.in as unknown[]).includes(actual);
  if ("not" in c) return !matchValue(actual, c.not);
  if ("has" in c) return Array.isArray(actual) && actual.includes(c.has);
  if ("gte" in c) return typeof actual === "number" && actual >= (c.gte as number);
  return false;
}

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (!matchValue(row[k], cond)) return false;
  }
  return true;
}

let idSeq = 0;
const cuid = (p: string) => `${p}${(++idSeq).toString(36).padStart(6, "0")}`;

export function createFakeDb(seed: { listings: FakeListing[] }) {
  const state = {
    listings: new Map<string, Row>(),
    dailySets: new Map<number, Row>(),
    games: new Map<string, Row>(),
    rounds: new Map<string, Row>(),
    udp: new Map<string, Row>(),
    saved: new Map<string, Row>(),
  };
  for (const l of seed.listings) {
    state.listings.set(l.id, {
      neighborhood: null, latitude: 30.1, longitude: -97.7, isActive: true, qualityScore: 80,
      beds: 3, baths: 2, sqft: 1500, lotSqft: null, yearBuilt: 1990, homeType: "single_family",
      soldDate: null, photos: [{ url: `https://photos.example/${l.id}/0.jpg`, thumbnailUrl: null, caption: null }],
      ...l,
    });
  }

  const touched: string[] = [];
  const rawRandomCalls: { excluded: string[] }[] = [];
  const dailySetReads: Record<string, unknown>[] = [];
  const touch = (s: string) => touched.push(s);

  const playable = () =>
    [...state.listings.values()]
      .filter((l) => l.isActive && (l.qualityScore as number) >= 50 && l.listPrice != null)
      .sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));

  const dailySet = {
    findUnique: async (a: { where: { dailyNumber: number }; select?: Record<string, unknown> }) => {
      touch("dailySet.findUnique");
      dailySetReads.push(a.select ?? { "*": true });
      const r = state.dailySets.get(a.where.dailyNumber);
      return r ? pick(r, a.select) : null;
    },
    findMany: async (a: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      touch("dailySet.findMany");
      dailySetReads.push(a.select ?? { "*": true });
      return [...state.dailySets.values()].filter((r) => matches(r, a.where)).map((r) => pick(r, a.select));
    },
    createMany: async (a: { data: Row[]; skipDuplicates?: boolean }) => {
      touch("dailySet.createMany");
      let count = 0;
      for (const d of a.data) {
        const n = d.dailyNumber as number;
        if (state.dailySets.has(n)) {
          if (!a.skipDuplicates) throw p2002("DailySet_pkey");
          continue;
        }
        state.dailySets.set(n, { createdAt: new Date(), ...d, listingIds: [...(d.listingIds as string[])], answers: [...(d.answers as number[])] });
        count++;
      }
      return { count };
    },
  };

  const listing = {
    findUnique: async (a: { where: { id: string }; select?: Record<string, unknown>; include?: unknown }) => {
      touch("listing.findUnique");
      const r = state.listings.get(a.where.id);
      return r ? pick(r, a.select) : null;
    },
    findMany: async (a: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      touch("listing.findMany");
      return [...state.listings.values()].filter((r) => matches(r, a.where)).map((r) => pick(r, a.select));
    },
    count: async () => playable().length,
  };

  const GAME_DEFAULTS: Row = {
    userId: null, gameType: "freeplay", totalRounds: 5, completedAt: null, totalScore: null,
    avgAccuracy: null, avgErrorPct: null, bestRoundScore: null, worstRoundScore: null, bestRoundAcc: null,
    durationMs: null, dailyNumber: null, playerKey: null, counted: true, excludeReason: null,
    percentileAtFinish: null, ipHash: null,
  };

  function gameUniqueClash(row: Row, ignoreId?: string): boolean {
    if (row.dailyNumber == null || row.playerKey == null) return false;
    for (const g of state.games.values()) {
      if (g.id !== ignoreId && g.dailyNumber === row.dailyNumber && g.playerKey === row.playerKey) return true;
    }
    return false;
  }

  function findGame(where: Record<string, unknown>): Row | null {
    if (typeof where.id === "string") return state.games.get(where.id) ?? null;
    const k = where.dailyNumber_playerKey as { dailyNumber: number; playerKey: string } | undefined;
    if (k) {
      for (const g of state.games.values()) {
        if (g.dailyNumber === k.dailyNumber && g.playerKey === k.playerKey) return g;
      }
    }
    return null;
  }

  const game = {
    findUnique: async (a: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      touch("game.findUnique");
      const g = findGame(a.where);
      return g ? pick(g, a.select) : null;
    },
    create: async (a: { data: Row; select?: Record<string, unknown> }) => {
      touch("game.create");
      const row: Row = { ...GAME_DEFAULTS, id: cuid("g"), startedAt: new Date(), ...a.data };
      if (row.gameType === "daily" && (row.dailyNumber == null || !state.dailySets.has(row.dailyNumber as number))) {
        throw Object.assign(new Error("FK"), { code: "P2003" });
      }
      if (gameUniqueClash(row)) throw p2002("Game_dailyNumber_playerKey_key");
      state.games.set(row.id as string, row);
      return pick(row, a.select);
    },
    update: async (a: { where: { id: string }; data: Row; select?: Record<string, unknown> }) => {
      touch("game.update");
      const g = state.games.get(a.where.id);
      if (!g) throw Object.assign(new Error("not found"), { code: "P2025" });
      const next = { ...g, ...a.data };
      if (gameUniqueClash(next, g.id as string)) throw p2002("Game_dailyNumber_playerKey_key");
      state.games.set(g.id as string, next);
      return pick(next, a.select);
    },
    updateMany: async (a: { where: Record<string, unknown>; data: Row }) => {
      touch("game.updateMany");
      let count = 0;
      for (const g of state.games.values()) {
        if (matches(g, a.where)) {
          state.games.set(g.id as string, { ...g, ...a.data });
          count++;
        }
      }
      return { count };
    },
    count: async (a: { where: Record<string, unknown> }) => {
      touch("game.count");
      return [...state.games.values()].filter((g) => matches(g, a.where)).length;
    },
  };

  const round = {
    findMany: async (a: { where: Record<string, unknown>; select?: Record<string, unknown>; orderBy?: unknown }) => {
      touch("round.findMany");
      return [...state.rounds.values()]
        .filter((r) => matches(r, a.where))
        .sort((x, y) => (x.roundNumber as number) - (y.roundNumber as number))
        .map((r) => pick(r, a.select));
    },
    count: async (a: { where: Record<string, unknown> }) => {
      touch("round.count");
      return [...state.rounds.values()].filter((r) => matches(r, a.where)).length;
    },
    create: async (a: { data: Row }) => {
      touch("round.create");
      for (const r of state.rounds.values()) {
        if (r.gameId === a.data.gameId && r.roundNumber === a.data.roundNumber) throw p2002("Round_gameId_roundNumber_key");
      }
      const row = { id: cuid("r"), ...a.data };
      state.rounds.set(row.id as string, row);
      return row;
    },
    upsert: async (a: { where: { gameId_roundNumber: { gameId: string; roundNumber: number } }; create: Row; update: Row }) => {
      touch("round.upsert");
      const k = a.where.gameId_roundNumber;
      for (const r of state.rounds.values()) {
        if (r.gameId === k.gameId && r.roundNumber === k.roundNumber) {
          Object.assign(r, a.update);
          return r;
        }
      }
      const row = { id: cuid("r"), ...a.create };
      state.rounds.set(row.id as string, row);
      return row;
    },
  };

  const userDailyProgress = {
    findUnique: async (a: { where: { userId: string } }) => {
      touch("userDailyProgress.findUnique");
      const r = state.udp.get(a.where.userId);
      return r ? { ...r } : null;
    },
    upsert: async (a: { where: { userId: string }; create: Row; update: Row }) => {
      touch("userDailyProgress.upsert");
      const prev = state.udp.get(a.where.userId);
      const row = prev ? { ...prev, ...a.update, updatedAt: new Date() } : { ...a.create, updatedAt: new Date() };
      state.udp.set(a.where.userId, row);
      return row;
    },
  };

  const savedKey = (userId: string, listingId: string) => `${userId}|${listingId}`;
  const savedHome = {
    findUnique: async (a: { where: { userId_listingId: { userId: string; listingId: string } } }) => {
      touch("savedHome.findUnique");
      const k = a.where.userId_listingId;
      const r = state.saved.get(savedKey(k.userId, k.listingId));
      return r ? { id: r.id } : null;
    },
    count: async (a: { where: { userId: string } }) => {
      touch("savedHome.count");
      return [...state.saved.values()].filter((r) => r.userId === a.where.userId).length;
    },
    findMany: async (a: { where: { userId: string; listingId?: { in: string[] } }; include?: { listing?: unknown } }) => {
      touch("savedHome.findMany");
      return [...state.saved.values()]
        .filter((r) => r.userId === a.where.userId && (!a.where.listingId || a.where.listingId.in.includes(r.listingId as string)))
        .map((r) => {
          if (!a.include?.listing) return { ...r };
          const l = state.listings.get(r.listingId as string)!;
          // GET /api/saved selects only these listing fields
          return {
            ...r,
            listing: {
              neighborhood: l.neighborhood,
              city: l.city,
              state: l.state,
              photos: (l.photos as { url: string }[]).slice(0, 1).map((p) => ({ url: p.url })),
            },
          };
        });
    },
    upsert: async (a: { where: { userId_listingId: { userId: string; listingId: string } }; create: Row; update: Row }) => {
      touch("savedHome.upsert");
      const k = savedKey(a.where.userId_listingId.userId, a.where.userId_listingId.listingId);
      const prev = state.saved.get(k);
      const row = prev ? { ...prev, ...a.update } : { id: cuid("s"), savedAt: new Date(), guess: null, actualPrice: null, tier: null, accuracy: null, ...a.create };
      state.saved.set(k, row);
      return row;
    },
    create: (a: { data: Row }) => {
      touch("savedHome.create");
      return { kind: "savedHome.create", data: a.data };
    },
  };

  // $queryRaw: the two raw reads the daily code makes.
  async function $queryRaw(sql: Prisma.Sql) {
    touch("$queryRaw");
    const text = sql.sql;
    if (text.includes('SELECT id, state FROM "Listing"')) {
      return playable().map((l) => ({ id: l.id, state: l.state }));
    }
    if (text.includes("WITH picked AS")) {
      const strings = sql.values.filter((v): v is string => typeof v === "string");
      const numbers = sql.values.filter((v): v is number => typeof v === "number");
      let ids: string[];
      if (text.includes("ORDER BY RANDOM()")) {
        // fetchOneListing / fetchListingsBatch: playable, NOT IN (strings), LIMIT n
        const excluded = new Set(strings);
        const limit = text.includes("LIMIT 1") ? 1 : (numbers.at(-1) ?? 1);
        ids = playable().map((l) => l.id as string).filter((id) => !excluded.has(id));
        rawRandomCalls.push({ excluded: [...excluded] });
        // rotate so repeated draws cover the catalog
        const start = rawRandomCalls.length % Math.max(1, ids.length);
        ids = [...ids.slice(start), ...ids.slice(0, start)].slice(0, limit);
      } else if (text.includes("OFFSET")) {
        ids = [playable()[numbers.at(-1) ?? 0]?.id as string].filter(Boolean);
      } else {
        ids = strings.filter((v) => state.listings.has(v)); // WHERE id IN (...)
      }
      // Deliberately returns the FULL row (answers included): the code under
      // test must strip everything that isn't public.
      return ids.map((id) => ({ ...state.listings.get(id)! }));
    }
    throw new Error(`fake $queryRaw: unsupported SQL: ${text.slice(0, 80)}`);
  }

  async function $executeRaw() {
    touch("$executeRaw");
    return 1;
  }

  let txQueue: Promise<unknown> = Promise.resolve();
  function snapshot() {
    return {
      dailySets: new Map([...state.dailySets].map(([k, v]) => [k, { ...v }])),
      games: new Map([...state.games].map(([k, v]) => [k, { ...v }])),
      rounds: new Map([...state.rounds].map(([k, v]) => [k, { ...v }])),
      udp: new Map([...state.udp].map(([k, v]) => [k, { ...v }])),
      saved: new Map([...state.saved].map(([k, v]) => [k, { ...v }])),
    };
  }

  const client = {
    dailySet, listing, game, round, userDailyProgress, savedHome,
    $queryRaw, $executeRaw,
    async $transaction(arg: unknown) {
      touch("$transaction");
      if (Array.isArray(arg)) return Promise.all(arg);
      const fn = arg as (tx: unknown) => Promise<unknown>;
      const run = async () => {
        const snap = snapshot();
        try {
          return await fn(client);
        } catch (e) {
          Object.assign(state, snap);
          throw e;
        }
      };
      const result = txQueue.then(run, run);
      txQueue = result.catch(() => undefined);
      return result;
    },
  };

  return { client, state, touched, dailySetReads, rawRandomCalls };
}

export type FakeDb = ReturnType<typeof createFakeDb>;

/** Seven-plus listings across states, with distinctive answers that can't collide with other JSON. */
export function seedListings(n = 24): FakeListing[] {
  const states = ["TX", "CA", "NY", "FL", "WA", "CO", "IL", "GA"];
  return Array.from({ length: n }, (_, i) => ({
    id: `lst_${String(i).padStart(3, "0")}`,
    state: states[i % states.length],
    city: `City${i}`,
    streetAddress: `${100 + i} Secret Ln`,
    // e.g. 731_337, 742_437, ... distinctive digit strings
    listPrice: 731_337 + i * 11_100,
    soldPrice: 222_222 + i,
    latitude: 30 + i / 100,
    longitude: -97 - i / 100,
  }));
}
