/**
 * Open House on a REAL Postgres: the deal SQL (playability, exclusions, per-state cap), the
 * unique indexes and FKs from the migration, and concurrent deal/results calls.
 *
 * Skipped unless OH_PG_TEST_URL is a localhost database with every migration applied. It
 * TRUNCATEs tables, so any non-localhost URL is refused. Local run:
 *   OH_PG_TEST_URL=postgresql://postgres@127.0.0.1:54335/oh_test npx vitest run src/lib/open-house/__tests__/open-house.pg.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { prismaRepo, type OpenHouseRepo } from "../repo";
import { memoryStore } from "../store";
import { dealOpenHouse, dailyDatesAround } from "../deal";
import { persistOpenHouseResults } from "../results";
import { sweepStaging } from "../sweep";
import { DEFAULT_SETTINGS } from "../protocol";
import { getDailyNumber, hashDateString } from "@/lib/daily/service";

const h = vi.hoisted(() => ({ db: {} as unknown }));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return h.db;
  },
}));
// Outside Next there is no incremental cache: the real getCachedDaily runs uncached.
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

const URL = process.env.OH_PG_TEST_URL ?? "";
const LOCAL = /^postgres(ql)?:\/\/[^@/]*@(localhost|127\.0\.0\.1):\d+\/[A-Za-z0-9_]+$/.test(URL);
// CI sets REQUIRE_PG=1 so a mistyped URL fails the job instead of silently skipping it.
if (process.env.REQUIRE_PG === "1" && !LOCAL) throw new Error("REQUIRE_PG=1 but OH_PG_TEST_URL is not a localhost Postgres URL");
const STATES = ["TX", "CA", "NY", "FL", "WA", "CO", "IL", "GA", "OR", "AZ"];

describe.skipIf(!LOCAL)("Open House on real Postgres", () => {
  let db: PrismaClient;
  let repo: OpenHouseRepo;
  let store: ReturnType<typeof memoryStore>;
  const now = Date.now();
  const deps = () => ({ repo, store, nowMs: now, env: "production" as const });

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: URL } } });
    await db.$connect();
    h.db = db;
    repo = prismaRepo(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    store = memoryStore();
    await db.$executeRawUnsafe(`TRUNCATE "Round", "Game", "OpenHouseGame", "OpenHouse", "DailySet", "SavedHome", "Photo", "Listing", "User" CASCADE`);
    // 100 playable listings over 10 states, plus 3 unplayable ones that must never be dealt
    await db.listing.createMany({
      data: [
        ...Array.from({ length: 100 }, (_, i) => ({
          id: `pg_${String(i).padStart(3, "0")}`, source: "seed", streetAddress: `${i} Hidden Rd`, city: `C${i}`,
          state: STATES[i % STATES.length], beds: 3, baths: 2, soldPrice: 100_000, listPrice: 500_000 + i * 1_000,
          latitude: 30 + i / 1000, longitude: -97 - i / 1000, isActive: true, qualityScore: 80,
        })),
        { id: "bad_noprice", source: "seed", streetAddress: "x", city: "x", state: "TX", beds: 1, baths: 1, soldPrice: 1, listPrice: null, isActive: true, qualityScore: 80 },
        { id: "bad_inactive", source: "seed", streetAddress: "x", city: "x", state: "TX", beds: 1, baths: 1, soldPrice: 1, listPrice: 1, isActive: false, qualityScore: 80 },
        { id: "bad_quality", source: "seed", streetAddress: "x", city: "x", state: "TX", beds: 1, baths: 1, soldPrice: 1, listPrice: 1, isActive: true, qualityScore: 10 },
      ],
    });
    await db.photo.create({ data: { listingId: "pg_000", url: "http://photos.example/pg_000/0.jpg", ordering: 0 } });
    await db.user.create({ data: { id: "u1", username: "alice", passwordHash: "x" } });
  });

  async function openHouse(code = "K7Q4XM") {
    return repo.createOpenHouse({ code, hostKey: "u:u1", createdByUserId: "u1", settings: DEFAULT_SETTINGS, expiresAt: new Date(now + 86_400_000) });
  }

  it("deals playable houses only, ≤ 2 per state, never the dailies, never a repeat inside the open house", async () => {
    await openHouse();
    // the legacy daily house for each of the 3 dates (same formula as /api/daily), plus a DailySet
    const playable = (await db.listing.findMany({ where: { isActive: true, qualityScore: { gte: 50 }, listPrice: { not: null } }, orderBy: { id: "asc" }, select: { id: true } })).map((l) => l.id);
    const legacy = dailyDatesAround(now).map((d) => playable[hashDateString(d) % playable.length]);
    const today = dailyDatesAround(now)[1];
    await db.dailySet.create({ data: { dailyNumber: getDailyNumber(today), dateET: today, listingIds: ["pg_050", "pg_051"], answers: [1, 2], seedVersion: 2 } });
    const banned = new Set([...legacy, "pg_050", "pg_051", "bad_noprice", "bad_inactive", "bad_quality"]);

    const seen = new Set<string>();
    for (let seq = 1; seq <= 2; seq++) {
      const r = await dealOpenHouse(deps(), { code: "K7Q4XM", seq, rounds: 20, excludeListingIds: [], settings: DEFAULT_SETTINGS });
      expect(r.status).toBe(200);
      if (r.status !== 200) return;
      const d = r.body as { listings: { id: string; state: string; photos: unknown[] }[]; answers: number[]; reveal: { streetAddress: string }[] };
      expect(d.listings).toHaveLength(20); // 10 states × 2
      const perState = new Map<string, number>();
      d.listings.forEach((l, i) => {
        expect(banned.has(l.id)).toBe(false);
        expect(seen.has(l.id)).toBe(false);
        seen.add(l.id);
        perState.set(l.state, (perState.get(l.state) ?? 0) + 1);
        const n = Number(l.id.slice(3));
        expect(d.answers[i]).toBe(500_000 + n * 1_000);
        expect(d.reveal[i].streetAddress).toBe(`${n} Hidden Rd`);
      });
      expect(Math.max(...perState.values())).toBeLessThanOrEqual(2);
    }
    const rows = await db.openHouseGame.findMany({ select: { seq: true, listingIds: true, answers: true, settings: true } });
    expect(rows.map((r) => r.seq).sort()).toEqual([1, 2]);
    expect(rows[0].settings).toMatchObject({ env: "production" });
    expect((await db.openHouse.findUnique({ where: { code: "K7Q4XM" } }))!.status).toBe("playing");
  });

  it("concurrent first deals for one seq: exactly one row, every caller gets the same game", async () => {
    await openHouse();
    const req = { code: "K7Q4XM", seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS };
    const rs = await Promise.all([1, 2, 3, 4].map(() => dealOpenHouse(deps(), req)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const ids = new Set(rs.map((r) => (r.body as { openHouseGameId: string }).openHouseGameId));
    expect(ids.size).toBe(1);
    expect(await db.openHouseGame.count()).toBe(1);
    const [id] = [...ids];
    expect([...store.keys().values()].every((v) => v === id)).toBe(true);
    expect(store.keys().size).toBe(5);
  });

  it("results: one Game per guessing player even under concurrent retries; DB indexes and FKs hold", async () => {
    await openHouse();
    const r = await dealOpenHouse(deps(), { code: "K7Q4XM", seq: 1, rounds: 2, excludeListingIds: [], settings: DEFAULT_SETTINGS });
    const d = r.body as { openHouseGameId: string; listings: { id: string }[]; answers: number[] };
    const payload = {
      code: "K7Q4XM", seq: 1, openHouseGameId: d.openHouseGameId, completedAt: now, settings: DEFAULT_SETTINGS,
      players: [
        { playerId: "p1", playerKey: "u:u1", name: "alice", signedIn: true, left: false, total: 0, rank: 1, roundScores: [0, 0] },
        { playerId: "p2", playerKey: "a:" + "d".repeat(32), name: "Dee", signedIn: false, left: false, total: 0, rank: 2, roundScores: [0, 0] },
      ],
      rounds: d.listings.map((l, i) => ({
        n: i + 1, listingId: l.id, actualPrice: d.answers[i],
        results: [
          { playerId: "p1", playerKey: "u:u1", guess: d.answers[i], score: 100, tier: "expert", errorPct: 0, lockMs: 900 },
          { playerId: "p2", playerKey: "a:" + "d".repeat(32), guess: i === 0 ? d.answers[0] * 2 : null, score: 0, tier: null, errorPct: null, lockMs: null },
        ],
      })),
    };
    const rs = await Promise.all([1, 2, 3].map(() => persistOpenHouseResults({ repo, store, nowMs: now }, payload)));
    expect(rs.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(rs.filter((x) => !(x.body as { duplicate: boolean }).duplicate)).toHaveLength(1);

    const games = await db.game.findMany({ where: { openHouseGameId: d.openHouseGameId }, include: { rounds: { orderBy: { roundNumber: "asc" } } }, orderBy: { playerKey: "asc" } });
    expect(games.map((g) => [g.playerKey, g.userId, g.gameType, g.totalScore, g.totalRounds, g.rounds.length])).toEqual([
      ["a:" + "d".repeat(32), null, "openhouse", 0, 2, 2],
      ["u:u1", "u1", "openhouse", 200, 2, 2],
    ]);
    expect(games[1].rounds.map((x) => x.score)).toEqual([100, 100]);
    expect(games[1].avgAccuracy).toBe(1);

    // the unique index: one Game per (openHouseGameId, playerKey) at the DB level
    await expect(db.game.create({ data: { sessionId: "x", gameType: "openhouse", playerKey: "u:u1", openHouseGameId: d.openHouseGameId } })).rejects.toMatchObject({ code: "P2002" });
    // NULLs don't collide: any number of non-Open-House games with the same playerKey
    await db.game.createMany({ data: [{ sessionId: "s", playerKey: "u:u1" }, { sessionId: "s", playerKey: "u:u1" }] });
    // FKs: deleting the open house cascades to its deals and detaches (not deletes) the Games
    await db.openHouse.delete({ where: { code: "K7Q4XM" } });
    expect(await db.openHouseGame.count()).toBe(0);
    expect(await db.game.count({ where: { gameType: "openhouse" } })).toBe(2);
    expect(await db.game.count({ where: { openHouseGameId: { not: null } } })).toBe(0);
  });

  it("excludes the daily house players are actually served (the cached pick), even after the count moved", async () => {
    // 5 playable houses, one per state: a 5-round deal takes every house it isn't told to skip.
    await db.listing.updateMany({ where: { id: { notIn: ["pg_000", "pg_001", "pg_002", "pg_003", "pg_004"] } }, data: { isActive: false } });
    const fresh = await prismaRepo(db).dailyListingIds(dailyDatesAround(now)); // recomputed picks only
    const cachedPick = ["pg_000", "pg_001", "pg_002", "pg_003", "pg_004"].find((id) => !fresh.includes(id))!;
    expect(cachedPick).toBeTruthy();
    // /api/daily froze `cachedPick` this morning; the eligible count has moved since.
    const drifted = prismaRepo(db, {
      cachedDaily: async (date) =>
        date === dailyDatesAround(now)[1]
          ? { dailyNumber: getDailyNumber(date), dateET: date, listing: { id: cachedPick } as never }
          : { error: "no listings available" },
    });
    await openHouse();
    const r = await dealOpenHouse({ repo: drifted, store, nowMs: now, env: "production" }, { code: "K7Q4XM", seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS });
    expect(r.status).toBe(200);
    const ids = (r.body as { listings: { id: string }[] }).listings.map((l) => l.id).sort();
    expect(ids).not.toContain(cachedPick);
    expect(ids).toEqual(["pg_000", "pg_001", "pg_002", "pg_003", "pg_004"].filter((id) => id !== cachedPick && !fresh.includes(id)));
    // a failing daily read fails the deal (never deal blind)
    const broken = prismaRepo(db, { cachedDaily: async () => ({ error: "db error" }) });
    await expect(dealOpenHouse({ repo: broken, store, nowMs: now, env: "production" }, { code: "K7Q4XM", seq: 2, rounds: 1, excludeListingIds: [], settings: DEFAULT_SETTINGS })).rejects.toThrow(/daily lookup failed/);
  });

  it("sweep: staging rows older than 24 h go (JSON path filters on real Postgres), production and fresh rows stay", async () => {
    const day = 24 * 3600_000;
    const mk = async (code: string, env: string, ageMs: number) => {
      const oh = await db.openHouse.create({ data: { code, hostKey: "u:u1", settings: { ...DEFAULT_SETTINGS, env }, expiresAt: new Date(now), createdAt: new Date(now - ageMs) } });
      await db.openHouseGame.create({ data: { id: `ohg_${code}`, openHouseId: oh.id, seq: 1, settings: { env }, listingIds: ["pg_010"], answers: [1], startedAt: new Date(now - ageMs) } });
    };
    await mk("OLDSTG", "staging", 2 * day);
    await mk("NEWSTG", "staging", 3600_000);
    await mk("OLDPRD", "production", 2 * day);
    await store.claimListings(["pg_010"], "ohg_OLDSTG", 1);
    expect(await sweepStaging({ repo, store, nowMs: now })).toEqual({ dealsDeleted: 1, openHousesDeleted: 1, released: 1, more: false });
    expect((await db.openHouse.findMany({ select: { code: true }, orderBy: { code: "asc" } })).map((o) => o.code)).toEqual(["NEWSTG", "OLDPRD"]);
    expect(await db.openHouseGame.count()).toBe(2);
    expect(store.keys().size).toBe(0);
  });

  it("the deal leaves D1-era daily rows alone", async () => {
    await db.dailySet.create({ data: { dailyNumber: 9, dateET: "2026-05-18", listingIds: ["pg_001"], answers: [501_000], seedVersion: 2 } });
    const g = await db.game.create({ data: { sessionId: "s", gameType: "daily", dailyNumber: 9, playerKey: "a:" + "1".repeat(32), totalRounds: 7 } });
    await openHouse();
    await dealOpenHouse(deps(), { code: "K7Q4XM", seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS });
    expect(await db.game.findUnique({ where: { id: g.id } })).toMatchObject({ dailyNumber: 9, openHouseGameId: null, counted: true });
  });
});
