/**
 * Daily-7 against a REAL Postgres: concurrency and constraint behaviour the
 * in-memory fake can only approximate.
 *
 * Skipped unless DAILY_PG_TEST_URL is set to a localhost database with every
 * migration applied. It TRUNCATEs the game tables, so it refuses any
 * non-localhost URL. Local run:
 *   DAILY_PG_TEST_URL=postgresql://postgres@localhost:54332/d2_test npx vitest run src/lib/daily/__tests__/daily.pg.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { freezeDailySet } from "../set";
import { startOrResumeAttempt, submitGuess, DailyHttpError, type DailyTarget } from "../attempt";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const URL = process.env.DAILY_PG_TEST_URL ?? "";
const LOCAL = /^postgres(ql)?:\/\/[^@/]*@(localhost|127\.0\.0\.1):\d+\/[A-Za-z0-9_]+$/.test(URL);
const SECRET = "seed-secret-0123456789abcdef0123456789abcdef";
const target: DailyTarget = { dailyNumber: 212, liveNumber: 212, dateET: "2026-12-07", preview: false, resumeOnly: false };
const counting = { counted: true, excludeReason: null };

describe.skipIf(!LOCAL)("daily-7 on real Postgres", () => {
  let db: PrismaClient;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: URL } } });
    await db.$connect();
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  beforeEach(async () => {
    await db.$executeRawUnsafe(`TRUNCATE "Round", "Game", "DailySet", "UserDailyProgress", "SavedHome", "Photo", "Listing", "User" CASCADE`);
    const states = ["TX", "CA", "NY", "FL", "WA", "CO", "IL", "GA"];
    await db.listing.createMany({
      data: Array.from({ length: 40 }, (_, i) => ({
        id: `pg_${String(i).padStart(3, "0")}`, source: "seed", streetAddress: `${i} Test St`, city: `C${i}`,
        state: states[i % states.length], beds: 3, baths: 2, soldPrice: 100_000 + i, listPrice: 500_000 + i * 1_000,
        isActive: true, qualityScore: 80,
      })),
    });
    await db.user.create({ data: { id: "u1", username: "u1", passwordHash: "x" } });
  });

  async function answers() {
    return (await db.dailySet.findUnique({ where: { dailyNumber: 212 }, select: { answers: true } }))!.answers;
  }
  async function freeze() {
    return freezeDailySet(db, { dailyNumber: 212, dateET: "2026-12-07", preview: false, secret: SECRET });
  }

  it("25 concurrent first requests freeze exactly one set and all return it", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => freeze()));
    expect(await db.dailySet.count()).toBe(1);
    const row = (await db.dailySet.findUnique({ where: { dailyNumber: 212 } }))!;
    for (const r of results) expect(r.listingIds).toEqual(row.listingIds);
    const prices = await db.listing.findMany({ where: { id: { in: row.listingIds } }, select: { id: true, listPrice: true } });
    expect(row.answers).toEqual(row.listingIds.map((id) => prices.find((p) => p.id === id)!.listPrice));
  });

  it("one attempt per (dailyNumber, playerKey): 10 concurrent starts → 1 row", async () => {
    await freeze();
    const states = await Promise.all(
      Array.from({ length: 10 }, () => startOrResumeAttempt(db, { target, userId: null, pid: "a".repeat(32), counting, ipHash: null })),
    );
    expect(new Set(states.map((s) => s.attemptId)).size).toBe(1);
    expect(await db.game.count({ where: { dailyNumber: 212 } })).toBe(1);
  });

  it("a concurrent double submit of one round: one 200, one 409 already_guessed (Round unique)", async () => {
    await freeze();
    await startOrResumeAttempt(db, { target, userId: null, pid: "a".repeat(32), counting, ipHash: null });
    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, (_, i) => submitGuess(db, { target, playerKey: `a:${"a".repeat(32)}`, round: 1, guess: 400_000 + i, nowMs: Date.now() })),
    );
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    for (const o of outcomes.filter((o) => o.status === "rejected")) {
      expect((o as PromiseRejectedResult).reason).toBeInstanceOf(DailyHttpError);
      expect((o as PromiseRejectedResult).reason.code).toBe("already_guessed");
    }
    expect(await db.round.count()).toBe(1);
  });

  it("7 rounds complete and credit the streak in one transaction (JSON round-trips)", async () => {
    await freeze();
    await db.userDailyProgress.create({ data: { userId: "u1", lastPlayedDateET: "2026-12-06", currentStreak: 4, bestStreak: 4, played: 10 } });
    await startOrResumeAttempt(db, { target, userId: "u1", pid: null, counting, ipHash: null });
    const a = await answers();
    let last;
    for (let k = 1; k <= 7; k++) last = await submitGuess(db, { target, playerKey: "u:u1", round: k, guess: a[k - 1], nowMs: Date.now() });
    expect(last!.completion).toMatchObject({ totalScore: 700, avgAccuracy: 100, progress: { outcome: "continued", currentStreak: 5 } });
    const udp = (await db.userDailyProgress.findUnique({ where: { userId: "u1" } }))!;
    expect(udp).toMatchObject({ lastPlayedDateET: "2026-12-07", currentStreak: 5, played: 11 });
    expect((udp.lastResult as { v: number }).v).toBe(2);
    expect((udp.history as unknown[]).length).toBe(35);
  });

  it("IP cap holds under concurrent completions (advisory lock): exactly 3 of 6 counted", async () => {
    await freeze();
    const a = await answers();
    const pids = ["1", "2", "3", "4", "5", "6"].map((c) => c.repeat(32));
    for (const pid of pids) {
      await startOrResumeAttempt(db, { target, userId: null, pid, counting, ipHash: "samehash" });
      for (let k = 1; k <= 6; k++) await submitGuess(db, { target, playerKey: `a:${pid}`, round: k, guess: a[k - 1], nowMs: Date.now() });
    }
    await Promise.all(pids.map((pid) => submitGuess(db, { target, playerKey: `a:${pid}`, round: 7, guess: a[6], nowMs: Date.now() })));
    const done = await db.game.findMany({ where: { dailyNumber: 212 }, select: { counted: true, excludeReason: true, completedAt: true } });
    expect(done.every((g) => g.completedAt !== null)).toBe(true);
    expect(done.filter((g) => g.counted)).toHaveLength(3);
    expect(done.filter((g) => g.excludeReason === "ip_cap")).toHaveLength(3);
  });

  describe("Game_daily_identity_check (migration 20261202000000)", () => {
    const daily = (over: Partial<Prisma.GameUncheckedCreateInput> = {}) => ({
      sessionId: "s", gameType: "daily", totalRounds: 7, dailyNumber: 212, playerKey: "a:x", ...over,
    });
    const code = async (p: Promise<unknown>) => {
      try {
        await p;
        return "ok";
      } catch (e) {
        const known = (e as { code?: string }).code; // P2002 etc.
        if (known) return known;
        // CHECK violations surface as PrismaClientUnknownRequestError; read the SQLSTATE.
        return /code: "(\w+)"/.exec(String(e))?.[1] ?? String(e);
      }
    };

    it("7a: a daily row without playerKey (which the unique index can't see) is rejected", async () => {
      await freeze();
      expect(await code(db.game.create({ data: daily({ playerKey: null }) }))).toBe("23514");
      expect(await code(db.game.create({ data: daily({ gameType: "freeplay", playerKey: null }) }))).toBe("23514");
      expect(await code(db.game.create({ data: daily({ gameType: "daily", dailyNumber: null, playerKey: null }) }))).toBe("23514");
      // legacy free play and a future Open House row (playerKey, no day) still insert
      expect(await code(db.game.create({ data: { sessionId: "s" } }))).toBe("ok");
      expect(await code(db.game.create({ data: { sessionId: "s", gameType: "openhouse", playerKey: "u:u1" } }))).toBe("ok");
      expect(await code(db.game.create({ data: daily() }))).toBe("ok");
      expect(await code(db.game.create({ data: daily() }))).toBe("P2002");
    });

    it("7b: deleting a DailySet that has attempts is refused (no orphans); an unplayed set can go", async () => {
      await freeze();
      await db.game.create({ data: daily() });
      expect(await code(db.dailySet.delete({ where: { dailyNumber: 212 } }))).toBe("23514");
      expect(await db.dailySet.count()).toBe(1);
      expect(await db.game.count({ where: { dailyNumber: 212 } })).toBe(1);
      await freezeDailySet(db, { dailyNumber: 1_000_212, dateET: "2026-12-07", preview: true, secret: SECRET });
      expect(await code(db.dailySet.delete({ where: { dailyNumber: 1_000_212 } }))).toBe("ok");
    });
  });
});
