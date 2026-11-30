/**
 * Every database read/write Open House does, behind one interface so the route logic is tested
 * against an in-memory fake (CI, no DB) and this Prisma implementation against a real Postgres
 * (src/lib/open-house/__tests__/open-house.pg.test.ts, local).
 *
 * SECURITY: `OpenHouseGame.answers` is read here and only ever leaves through the HMAC-signed
 * internal deal response. Every OpenHouseGame read uses an explicit select.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { fetchDealHouses, pickOpenHousePool, PLAYABLE_SQL, type DealHouse } from "@/lib/listing-fetch";
import { hashDateString, getDailyNumber } from "@/lib/daily/service";
import { getCachedDaily as defaultCachedDaily, type DailyPayload } from "@/lib/daily/legacy-daily";
import { DAILY_PREVIEW_OFFSET } from "@/lib/flags";

export type OpenHouseStatus = "lobby" | "playing" | "finished" | "expired";

export interface OpenHouseRow {
  id: string;
  code: string;
  hostKey: string;
  createdByUserId: string | null;
  status: string;
  expiresAt: Date;
}

export interface DealRow {
  id: string;
  openHouseId: string;
  code: string;
  seq: number;
  settings: unknown;
  listingIds: string[];
  answers: number[];
  startedAt: Date;
  completedAt: Date | null;
}

export interface ResultsGameWrite {
  playerKey: string;
  userId: string | null;
  totalScore: number;
  totalRounds: number;
  aggregates: {
    avgAccuracy: number | null;
    avgErrorPct: number | null;
    bestRoundScore: number | null;
    worstRoundScore: number | null;
    bestRoundAcc: number | null;
  };
  durationMs: number;
  rounds: {
    listingId: string;
    roundNumber: number;
    guess: number | null;
    score: number;
    accuracy: number | null;
    guessedAt: Date | null;
    listingCity: string | null;
    listingState: string | null;
  }[];
}

export interface ResultsWrite {
  dealId: string;
  openHouseId: string;
  startedAt: Date;
  completedAt: Date;
  standings: Prisma.InputJsonValue;
  games: ResultsGameWrite[];
}

export interface OpenHouseRepo {
  /** Throws Prisma P2002 when the code is taken. */
  createOpenHouse(d: { code: string; hostKey: string; createdByUserId: string | null; settings: Prisma.InputJsonValue; expiresAt: Date }): Promise<{ id: string; code: string }>;
  findOpenHouse(code: string): Promise<OpenHouseRow | null>;
  username(userId: string): Promise<string | null>;
  findDeal(openHouseId: string, seq: number): Promise<DealRow | null>;
  findDealById(id: string): Promise<DealRow | null>;
  /** Every listing any game of this open house was dealt. */
  usedListingIds(openHouseId: string): Promise<string[]>;
  /** Deals of this open house that never got results. */
  incompleteDeals(openHouseId: string): Promise<{ id: string; listingIds: string[] }[]>;
  /** Listing ids of the dailies on these ET dates: the legacy single house and any DailySet. */
  dailyListingIds(datesET: string[]): Promise<string[]>;
  pickPool(exclude: string[], limit: number): Promise<{ id: string; state: string }[]>;
  dealHouses(ids: string[], opts: { playableOnly: boolean }): Promise<DealHouse[]>;
  /** Throws Prisma P2002 when (openHouseId, seq) exists. */
  createDeal(d: { id: string; openHouseId: string; seq: number; settings: Prisma.InputJsonValue; listingIds: string[]; answers: number[] }): Promise<void>;
  /** No-op on an expired open house (terminal). */
  setStatus(openHouseId: string, status: OpenHouseStatus, at: Date): Promise<void>;
  listingLocales(ids: string[]): Promise<Map<string, { city: string; state: string }>>;
  existingUserIds(ids: string[]): Promise<Set<string>>;
  /** One transaction; false when the deal already had results (idempotent). */
  persistResults(w: ResultsWrite): Promise<boolean>;
  /** Deals made by a non-production deployment (settings.env "staging") started before `before`. */
  staleStagingDeals(before: Date, limit: number): Promise<{ id: string; listingIds: string[]; completedAt: Date | null }[]>;
  deleteDeals(ids: string[]): Promise<number>;
  /** Open houses created by a non-production deployment before `before` (cascades to their deals). */
  deleteStaleStagingOpenHouses(before: Date, limit: number): Promise<number>;
}

const DEAL_SELECT = {
  id: true,
  openHouseId: true,
  seq: true,
  settings: true,
  listingIds: true,
  answers: true,
  startedAt: true,
  completedAt: true,
  openHouse: { select: { code: true } },
} satisfies Prisma.OpenHouseGameSelect;

type DealSelected = Prisma.OpenHouseGameGetPayload<{ select: typeof DEAL_SELECT }>;
const toDeal = (d: DealSelected): DealRow => ({
  id: d.id,
  openHouseId: d.openHouseId,
  code: d.openHouse.code,
  seq: d.seq,
  settings: d.settings,
  listingIds: d.listingIds,
  answers: d.answers,
  startedAt: d.startedAt,
  completedAt: d.completedAt,
});

export interface PrismaRepoOpts {
  /** GET /api/daily's cached pick (injectable for tests that run outside Next). */
  cachedDaily?: (dateET: string) => Promise<DailyPayload | { error: string }>;
}

export function prismaRepo(db: PrismaClient, opts: PrismaRepoOpts = {}): OpenHouseRepo {
  const cachedDaily = opts.cachedDaily ?? defaultCachedDaily;
  return {
    createOpenHouse: (d) => db.openHouse.create({ data: d, select: { id: true, code: true } }),

    findOpenHouse: (code) =>
      db.openHouse.findUnique({
        where: { code },
        select: { id: true, code: true, hostKey: true, createdByUserId: true, status: true, expiresAt: true },
      }),

    async username(userId) {
      return (await db.user.findUnique({ where: { id: userId }, select: { username: true } }))?.username ?? null;
    },

    async findDeal(openHouseId, seq) {
      const d = await db.openHouseGame.findUnique({ where: { openHouseId_seq: { openHouseId, seq } }, select: DEAL_SELECT });
      return d ? toDeal(d) : null;
    },

    async findDealById(id) {
      const d = await db.openHouseGame.findUnique({ where: { id }, select: DEAL_SELECT });
      return d ? toDeal(d) : null;
    },

    async usedListingIds(openHouseId) {
      const rows = await db.openHouseGame.findMany({ where: { openHouseId }, select: { listingIds: true } });
      return [...new Set(rows.flatMap((r) => r.listingIds))];
    },

    incompleteDeals: (openHouseId) =>
      db.openHouseGame.findMany({ where: { openHouseId, completedAt: null }, select: { id: true, listingIds: true } }),

    async dailyListingIds(datesET) {
      const out = new Set<string>();
      // Legacy single-house daily (GET /api/daily). What players are served is the CACHED pick
      // (24 h), which a recomputation misses once the eligible count moves (weekly ingest, a
      // listing going inactive). So: the cached pick for every date but the last (tomorrow is
      // never seeded from here: /api/daily computes it at tomorrow's first request), plus a
      // fresh pick for every date. A failed read throws: a daily house we failed to exclude
      // could land in a live game and 409 the daily.
      for (const date of datesET.slice(0, -1)) {
        const r = await cachedDaily(date);
        if ("error" in r) {
          if (r.error === "db error") throw new Error("daily lookup failed");
        } else out.add(r.listing.id);
      }
      const count = await db.listing.count({ where: { isActive: true, qualityScore: { gte: 50 }, listPrice: { not: null } } });
      if (count > 0) {
        for (const date of datesET) {
          const offset = hashDateString(date) % count;
          const rows = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT id FROM "Listing" WHERE ${PLAYABLE_SQL} ORDER BY id LIMIT 1 OFFSET ${offset}
          `);
          if (rows[0]) out.add(rows[0].id);
        }
      }
      // Seven-house daily sets (live and staff preview), once D2 writes them.
      const numbers = datesET.map((d) => getDailyNumber(d)).flatMap((n) => [n, DAILY_PREVIEW_OFFSET + n]);
      const sets = await db.dailySet.findMany({ where: { dailyNumber: { in: numbers } }, select: { listingIds: true } });
      for (const s of sets) for (const id of s.listingIds) out.add(id);
      return [...out];
    },

    pickPool: (exclude, limit) => pickOpenHousePool(exclude, limit),

    dealHouses: (ids, opts) => fetchDealHouses(ids, opts),

    async createDeal(d) {
      await db.openHouseGame.create({ data: d, select: { id: true } });
    },

    async setStatus(openHouseId, status, at) {
      await db.openHouse.updateMany({
        where: { id: openHouseId, status: { not: "expired" } },
        data: { status, lastActiveAt: at, ...(status === "expired" ? { expiresAt: at } : {}) },
      });
    },

    async listingLocales(ids) {
      const rows = await db.listing.findMany({ where: { id: { in: ids } }, select: { id: true, city: true, state: true } });
      return new Map(rows.map((r) => [r.id, { city: r.city, state: r.state }]));
    },

    async existingUserIds(ids) {
      if (ids.length === 0) return new Set();
      const rows = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true } });
      return new Set(rows.map((r) => r.id));
    },

    persistResults: (w) =>
      db.$transaction(
        async (tx) => {
          // The gate: the first results call flips completedAt, a retry (or a concurrent call,
          // which waits on this row lock) finds it set and writes nothing.
          const gate = await tx.openHouseGame.updateMany({
            where: { id: w.dealId, completedAt: null },
            data: { completedAt: w.completedAt, standings: w.standings },
          });
          if (gate.count === 0) return false;
          for (const g of w.games) {
            const game = await tx.game.upsert({
              where: { openHouseGameId_playerKey: { openHouseGameId: w.dealId, playerKey: g.playerKey } },
              create: {
                sessionId: `oh:${w.dealId}`,
                userId: g.userId,
                gameType: "openhouse",
                totalRounds: g.totalRounds,
                startedAt: w.startedAt,
                completedAt: w.completedAt,
                totalScore: g.totalScore,
                ...g.aggregates,
                durationMs: g.durationMs,
                playerKey: g.playerKey,
                openHouseGameId: w.dealId,
              },
              update: {},
              select: { id: true },
            });
            if (g.rounds.length > 0) {
              await tx.round.createMany({ data: g.rounds.map((r) => ({ ...r, gameId: game.id })), skipDuplicates: true });
            }
          }
          await tx.openHouse.updateMany({
            where: { id: w.openHouseId, status: { not: "expired" } },
            data: { status: "finished", lastActiveAt: w.completedAt },
          });
          return true;
        },
        // ~2 statements per player; Prisma's 5 s default is too tight for a big roster.
        { timeout: 30_000, maxWait: 10_000 },
      ),

    staleStagingDeals: (before, limit) =>
      db.openHouseGame.findMany({
        where: { settings: { path: ["env"], equals: "staging" }, startedAt: { lt: before } },
        select: { id: true, listingIds: true, completedAt: true },
        orderBy: { startedAt: "asc" },
        take: limit,
      }),

    async deleteDeals(ids) {
      if (ids.length === 0) return 0;
      return (await db.openHouseGame.deleteMany({ where: { id: { in: ids } } })).count;
    },

    async deleteStaleStagingOpenHouses(before, limit) {
      const rows = await db.openHouse.findMany({
        where: { settings: { path: ["env"], equals: "staging" }, createdAt: { lt: before } },
        select: { id: true },
        take: limit,
      });
      if (rows.length === 0) return 0;
      return (await db.openHouse.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } })).count;
    },
  };
}
