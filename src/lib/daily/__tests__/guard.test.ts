/** Which daily sets are guarded, and when (spec daily-7 §6, §8; grace §3). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DAY_GRACE_MS, __resetGuardCacheForTests, dailyClock, guardedDailyNumbers, guardedListingIds,
  guardedSets, revealedDailyAnswers,
} from "../guard";
import { etMidnightUtcMs } from "../service";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const NOON = Date.parse("2026-12-07T17:00:00Z"); // #212
const MIDNIGHT = etMidnightUtcMs("2026-12-08"); // start of #213
const TOKEN = "staff-token-0123456789abcdef0123456789abcdef";

beforeEach(() => __resetGuardCacheForTests());

describe("dailyClock", () => {
  it("grace is exactly [midnight, midnight + 15 min)", () => {
    expect(dailyClock(MIDNIGHT - 1)).toMatchObject({ today: 212, inGrace: false, todayET: "2026-12-07" });
    expect(dailyClock(MIDNIGHT)).toMatchObject({ today: 213, yesterday: 212, inGrace: true, yesterdayET: "2026-12-07" });
    expect(dailyClock(MIDNIGHT + DAY_GRACE_MS - 1).inGrace).toBe(true);
    expect(dailyClock(MIDNIGHT + DAY_GRACE_MS).inGrace).toBe(false);
  });
});

describe("guardedDailyNumbers", () => {
  it("flags off (no DAILY7_START_NUMBER, no STAFF_FLAG_TOKEN): nothing guarded", () => {
    expect(guardedDailyNumbers(NOON, {})).toEqual([]);
    expect(guardedDailyNumbers(MIDNIGHT, { DAILY7_START_NUMBER: "" })).toEqual([]);
  });

  it("seven-house days only from the start number; yesterday too during the grace", () => {
    expect(guardedDailyNumbers(NOON, { DAILY7_START_NUMBER: "213" })).toEqual([]);
    expect(guardedDailyNumbers(NOON, { DAILY7_START_NUMBER: "212" })).toEqual([212]);
    expect(guardedDailyNumbers(MIDNIGHT + 60_000, { DAILY7_START_NUMBER: "200" })).toEqual([213, 212]);
    expect(guardedDailyNumbers(MIDNIGHT + 60_000, { DAILY7_START_NUMBER: "213" })).toEqual([213]);
    expect(guardedDailyNumbers(MIDNIGHT + DAY_GRACE_MS, { DAILY7_START_NUMBER: "200" })).toEqual([213]);
  });

  it("preview sets are guarded whenever staff previews are possible", () => {
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: TOKEN })).toEqual([1_000_212]);
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: "short" })).toEqual([]);
    expect(guardedDailyNumbers(MIDNIGHT, { STAFF_FLAG_TOKEN: TOKEN, DAILY7_START_NUMBER: "1" })).toEqual([213, 212, 1_000_213, 1_000_212]);
  });
});

describe("guardedSets / guardedListingIds", () => {
  function fakeDb(rows: { dailyNumber: number; listingIds: string[] }[]) {
    const findMany = vi.fn(async (a: { where: { dailyNumber: { in: number[] } } }) =>
      rows.filter((r) => a.where.dailyNumber.in.includes(r.dailyNumber)),
    );
    return { db: { dailySet: { findMany } } as never, findMany };
  }

  it("inactive: returns null and never queries", async () => {
    const { db, findMany } = fakeDb([]);
    expect(await guardedSets(db, NOON, {})).toBeNull();
    expect(await guardedListingIds(db, NOON, {})).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
  });

  it("selects only dailyNumber + listingIds (never answers), caches frozen rows, re-queries missing ones", async () => {
    const rows: { dailyNumber: number; listingIds: string[] }[] = [];
    const { db, findMany } = fakeDb(rows);
    const env = { DAILY7_START_NUMBER: "200" };
    expect(await guardedListingIds(db, NOON, env)).toEqual(new Set());
    expect(findMany.mock.calls[0][0]).toEqual({ where: { dailyNumber: { in: [212] } }, select: { dailyNumber: true, listingIds: true } });
    rows.push({ dailyNumber: 212, listingIds: ["a", "b"] }); // frozen meanwhile
    expect(await guardedListingIds(db, NOON, env)).toEqual(new Set(["a", "b"])); // guarded on the very next call
    expect(await guardedListingIds(db, NOON, env)).toEqual(new Set(["a", "b"]));
    expect(findMany).toHaveBeenCalledTimes(2); // third call served from cache
  });
});

describe("revealedDailyAnswers", () => {
  it("null when inactive; null entry for unrevealed houses; snapshot answer for revealed ones; absent otherwise", async () => {
    const db = {
      dailySet: {
        findMany: async () => [{ dailyNumber: 212, listingIds: ["h1", "h2", "h3", "h4", "h5", "h6", "h7"] }],
        findUnique: async () => ({ answers: [101, 202, 303, 404, 505, 606, 707] }),
      },
      game: { findUnique: async (a: { where: { dailyNumber_playerKey: { playerKey: string } } }) => (a.where.dailyNumber_playerKey.playerKey === "u:u1" ? { id: "g1" } : null) },
      round: { findMany: async () => [{ roundNumber: 2, listingId: "h2" }] },
    } as never;
    expect(await revealedDailyAnswers(db, "u1", ["h1"], NOON, {})).toBeNull();
    const env = { DAILY7_START_NUMBER: "200" };
    const m = (await revealedDailyAnswers(db, "u1", ["h1", "h2", "zz"], NOON, env))!;
    expect([...m.entries()]).toEqual([["h1", null], ["h2", 202]]);
    const other = (await revealedDailyAnswers(db, "u2", ["h2"], NOON, env))!;
    expect(other.get("h2")).toBeNull();
  });
});
