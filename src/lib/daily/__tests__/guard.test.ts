/** Which daily sets are guarded, and when (spec daily-7 §6, §8; grace §3). */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  DAY_GRACE_MS, PREVIEW_MISS_TTL_MS, PUBLIC_VIEWER, __resetGuardCacheForTests, dailyClock, guardViewer,
  guardedDailyNumbers, guardedListingIds, guardedSets, rememberFrozenSet, revealedDailyAnswers,
} from "../guard";
import { etMidnightUtcMs } from "../service";
import { STAFF_COOKIE, signStaffCookie } from "@/lib/flags";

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

  it("preview sets are guarded for the staff preview session only", () => {
    const staff = { staff: true };
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: TOKEN }, staff)).toEqual([1_000_212]);
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: "short" }, staff)).toEqual([]);
    expect(guardedDailyNumbers(MIDNIGHT, { STAFF_FLAG_TOKEN: TOKEN, DAILY7_START_NUMBER: "1" }, staff)).toEqual([213, 212, 1_000_213, 1_000_212]);
    // every other player: no preview set, so nothing at all while DAILY7_START_NUMBER is unset
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: TOKEN })).toEqual([]);
    expect(guardedDailyNumbers(NOON, { STAFF_FLAG_TOKEN: TOKEN }, PUBLIC_VIEWER)).toEqual([]);
    expect(guardedDailyNumbers(MIDNIGHT, { STAFF_FLAG_TOKEN: TOKEN, DAILY7_START_NUMBER: "1" })).toEqual([213, 212]);
  });
});

describe("guardViewer", () => {
  const reqWith = (value?: string) => ({ cookies: { get: (n: string) => (n === STAFF_COOKIE && value ? { value } : undefined) } });
  it("staff only with a valid gtp_staff cookie signed by the configured token", () => {
    const env = { STAFF_FLAG_TOKEN: TOKEN };
    const good = signStaffCookie(NOON, env)!.value;
    expect(guardViewer(reqWith(good), NOON, env)).toEqual({ staff: true });
    expect(guardViewer(reqWith(), NOON, env)).toEqual({ staff: false });
    expect(guardViewer(reqWith(good.slice(0, -1) + "0"), NOON, env)).toEqual({ staff: false });
    expect(guardViewer(reqWith(good), NOON, {})).toEqual({ staff: false }); // token unset revokes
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

  it("STAFF_FLAG_TOKEN set: other players' requests do no DailySet query at all, even with a frozen preview", async () => {
    const { db, findMany } = fakeDb([{ dailyNumber: 1_000_212, listingIds: ["p1", "p2"] }]);
    const env = { STAFF_FLAG_TOKEN: TOKEN };
    for (let i = 0; i < 5; i++) expect(await guardedListingIds(db, NOON, env)).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
    // with seven-house days on, the live set is the only lookup, and it is cached once frozen
    const env7 = { ...env, DAILY7_START_NUMBER: "200" };
    rememberFrozenSet(212, ["a"]);
    expect(await guardedListingIds(db, NOON, env7)).toEqual(new Set(["a"]));
    expect(findMany).not.toHaveBeenCalled();
  });

  it("staff: a missing preview set is negative-cached for PREVIEW_MISS_TTL_MS; a freeze here is seen at once", async () => {
    const rows: { dailyNumber: number; listingIds: string[] }[] = [];
    const { db, findMany } = fakeDb(rows);
    const env = { STAFF_FLAG_TOKEN: TOKEN };
    const staff = { staff: true };
    expect(await guardedListingIds(db, NOON, env, staff)).toEqual(new Set());
    expect(await guardedListingIds(db, NOON + 1_000, env, staff)).toEqual(new Set());
    expect(findMany).toHaveBeenCalledTimes(1); // the miss is remembered
    rows.push({ dailyNumber: 1_000_212, listingIds: ["p1"] }); // frozen by another instance
    expect(await guardedListingIds(db, NOON + PREVIEW_MISS_TTL_MS - 1, env, staff)).toEqual(new Set());
    expect(await guardedListingIds(db, NOON + PREVIEW_MISS_TTL_MS, env, staff)).toEqual(new Set(["p1"]));
    expect(findMany).toHaveBeenCalledTimes(2);
    // a freeze on this instance (freezeDailySet -> rememberFrozenSet) clears the negative entry at once
    __resetGuardCacheForTests();
    const { db: empty, findMany: emptyFind } = fakeDb([]);
    expect(await guardedListingIds(empty, NOON, env, staff)).toEqual(new Set());
    rememberFrozenSet(1_000_212, ["p9"]);
    expect(await guardedListingIds(empty, NOON + 1, env, staff)).toEqual(new Set(["p9"]));
    expect(emptyFind).toHaveBeenCalledTimes(1);
  });

  it("a missing LIVE set is never negative-cached (a just-frozen set is guarded on the next request)", async () => {
    const rows: { dailyNumber: number; listingIds: string[] }[] = [];
    const { db, findMany } = fakeDb(rows);
    const env = { DAILY7_START_NUMBER: "200", STAFF_FLAG_TOKEN: TOKEN };
    expect(await guardedListingIds(db, NOON, env)).toEqual(new Set());
    rows.push({ dailyNumber: 212, listingIds: ["a"] });
    expect(await guardedListingIds(db, NOON + 1, env)).toEqual(new Set(["a"]));
    expect(findMany).toHaveBeenCalledTimes(2);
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
