/**
 * Guards D2 adds to existing routes (spec daily-7 §4.4, §5, §6, §8):
 *   /api/score          409 daily_listing for a guarded house; daily games -> 400 use_daily_guess
 *   PATCH /api/games/id daily games -> 400 (the server owns their total)
 *   /api/saved/migrate  no price for unrevealed guarded houses
 *   /api/listings(+batch) never serve guarded houses
 *   /api/user/daily     409 server_owned from the cutover date
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeDb, seedListings, type FakeDb } from "../../../../test/daily-fake-db";
import { DATE_ET, DAY, T, pidCookie, req, setNow, staffCookie, stubSevenEnv } from "../../../../test/daily-harness";

const h = vi.hoisted(() => ({
  db: null as unknown as { client: unknown },
  session: null as null | { user: { id: string } },
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return h.db.client;
  },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => h.session) }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

import { GET as dailyGET } from "../daily/route";
import { POST as attemptPOST } from "../daily/attempt/route";
import { POST as guessPOST } from "../daily/guess/route";
import { POST as scorePOST } from "../score/route";
import { PATCH as gamePATCH } from "../games/[id]/route";
import { POST as migratePOST } from "../saved/migrate/route";
import { GET as listingsGET } from "../listings/route";
import { GET as batchGET } from "../listings/batch/route";
import { POST as userDailyPOST } from "../user/daily/route";
import { __resetGuardCacheForTests } from "@/lib/daily/guard";

let db: FakeDb;
let ids: string[];
beforeEach(async () => {
  db = createFakeDb({ listings: seedListings() });
  h.db = db;
  h.session = null;
  stubSevenEnv();
  setNow(T.NOON);
  __resetGuardCacheForTests();
  await dailyGET(req("/api/daily"));
  ids = db.state.dailySets.get(DAY)!.listingIds as string[];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("/api/score", () => {
  it("409 daily_listing for every house in today's set, with no answer in the body", async () => {
    for (const id of ids) {
      const res = await scorePOST(req("/api/score", { listingId: id, guess: 500_000 }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "daily_listing" });
    }
  });

  it("other houses still score normally (free play)", async () => {
    const free = [...db.state.listings.keys()].find((id) => !ids.includes(id))!;
    const res = await scorePOST(req("/api/score", { listingId: free, guess: 500_000 }));
    expect(res.status).toBe(200);
    expect((await res.json()).actualPrice).toBe(db.state.listings.get(free)!.listPrice);
  });

  it("yesterday's set stays guarded during the 15-min grace, then is released", async () => {
    setNow(T.GRACE);
    expect((await scorePOST(req("/api/score", { listingId: ids[0], guess: 1 }))).status).toBe(409);
    setNow(T.AFTER_GRACE);
    expect((await scorePOST(req("/api/score", { listingId: ids[0], guess: 1 }))).status).toBe(200);
  });

  it("refuses to write rounds into a daily attempt (400 use_daily_guess)", async () => {
    const att = await (await attemptPOST(req("/api/daily/attempt", {}, { cookies: pidCookie() }))).json();
    const free = [...db.state.listings.keys()].find((id) => !ids.includes(id))!;
    const res = await scorePOST(req("/api/score", { listingId: free, guess: 1, gameId: att.attemptId, roundNumber: 1 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "use_daily_guess" });
    expect(db.state.rounds.size).toBe(0);
  });
});

describe("staff preview guard: the preview session only (review #16 item 4)", () => {
  const PREVIEW = 1_000_000 + DAY;
  const dailySetTouches = () => db.touched.filter((t) => t.startsWith("dailySet.")).length;

  beforeEach(async () => {
    vi.stubEnv("DAILY7_START_NUMBER", undefined as unknown as string); // preview-only, as on a staging deploy
    __resetGuardCacheForTests();
    expect((await dailyGET(req("/api/daily?preview=1", undefined, { cookies: staffCookie() }))).status).toBe(200);
    expect(db.state.dailySets.has(PREVIEW)).toBe(true);
  });

  it("other players keep the seven preview houses in free play, with no DailySet query", async () => {
    __resetGuardCacheForTests(); // a cold instance
    const before = dailySetTouches();
    const preview = db.state.dailySets.get(PREVIEW)!.listingIds as string[];
    for (const id of preview) {
      const res = await scorePOST(req("/api/score", { listingId: id, guess: 500_000 }, { cookies: pidCookie() }));
      expect(res.status).toBe(200);
    }
    await listingsGET(req("/api/listings"));
    await batchGET(req("/api/listings/batch?count=5"));
    expect(db.rawRandomCalls.at(-1)!.excluded).toEqual([]);
    expect(dailySetTouches()).toBe(before);
  });

  it("the staff cookie holder's free play still refuses and never serves their preview houses", async () => {
    const preview = db.state.dailySets.get(PREVIEW)!.listingIds as string[];
    const cookies = staffCookie();
    for (const id of preview) {
      const res = await scorePOST(req("/api/score", { listingId: id, guess: 500_000 }, { cookies }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "daily_listing" });
    }
    await listingsGET(req("/api/listings", undefined, { cookies }));
    for (const id of preview) expect(db.rawRandomCalls.at(-1)!.excluded).toContain(id);
    // a forged staff cookie is just another player
    const forged = { gtp_staff: `${cookies.gtp_staff.slice(0, -2)}00` };
    expect((await scorePOST(req("/api/score", { listingId: preview[0], guess: 1 }, { cookies: forged }))).status).toBe(200);
  });

  it("staff requests reuse the cached preview row (no query per request)", async () => {
    const cookies = staffCookie();
    const free = [...db.state.listings.keys()].find((id) => !(db.state.dailySets.get(PREVIEW)!.listingIds as string[]).includes(id))!;
    const before = dailySetTouches();
    for (let i = 0; i < 5; i++) await scorePOST(req("/api/score", { listingId: free, guess: 1 }, { cookies }));
    expect(dailySetTouches()).toBe(before);
  });
});

describe("PATCH /api/games/[id]", () => {
  it("can't overwrite a daily attempt's server total", async () => {
    h.session = { user: { id: "u1" } };
    const att = await (await attemptPOST(req("/api/daily/attempt", {}))).json();
    const res = await gamePATCH(req(`/api/games/${att.attemptId}`, { totalScore: 99_999 }, { method: "PATCH" }), {
      params: Promise.resolve({ id: att.attemptId }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "use_daily_guess" });
    expect(db.state.games.get(att.attemptId)!.totalScore).toBeNull();
  });
});

describe("/api/saved/migrate", () => {
  it("imports guarded houses without a price until the user's attempt reveals them", async () => {
    h.session = { user: { id: "u1" } };
    await attemptPOST(req("/api/daily/attempt", {}));
    await guessPOST(req("/api/daily/guess", { round: 1, guess: 400_000 }));
    const free = [...db.state.listings.keys()].find((id) => !ids.includes(id))!;
    const item = (listingId: string) => ({ listingId, guess: 400_000, tier: "solid", accuracy: 80, savedAt: 1_700_000_000_000 });
    const created: Record<string, unknown>[] = [];
    const orig = db.client.savedHome.create;
    db.client.savedHome.create = ((a: { data: Record<string, unknown> }) => {
      created.push(a.data);
      return orig(a);
    }) as never;
    const res = await migratePOST(req("/api/saved/migrate", { items: [item(ids[0]), item(ids[1]), item(free)] }));
    expect(await res.json()).toEqual({ migrated: 3, skipped: 0 });
    const answers = db.state.dailySets.get(DAY)!.answers as number[];
    const by = (id: string) => created.find((c) => c.listingId === id);
    expect(by(ids[0])).toMatchObject({ guess: 400_000, actualPrice: answers[0] }); // revealed: snapshot price
    expect(by(ids[1])).toMatchObject({ guess: null, tier: null, accuracy: null, actualPrice: null }); // not yet
    expect(by(free)).toMatchObject({ guess: 400_000, actualPrice: db.state.listings.get(free)!.listPrice }); // unchanged path
  });
});

describe("/api/listings and /api/listings/batch", () => {
  it("never serve a guarded house and pass the full set as an uncapped server-side exclude", async () => {
    const clientExclude = Array.from({ length: 60 }, (_, i) => `x${i}`).join(",");
    for (let i = 0; i < 40; i++) {
      const l = await (await listingsGET(req(`/api/listings?exclude=${clientExclude}`))).json();
      expect(ids).not.toContain(l.id);
    }
    const last = db.rawRandomCalls.at(-1)!.excluded;
    expect(last.filter((x) => x.startsWith("x"))).toHaveLength(50); // client list still capped at 50
    for (const id of ids) expect(last).toContain(id);
    const batch = await (await batchGET(req("/api/listings/batch?count=10"))).json();
    for (const l of batch.listings) expect(ids).not.toContain(l.id);
  });
});

describe("POST /api/user/daily", () => {
  // DAILY7_START_NUMBER=200 → cutover date 2026-11-25
  const body = (lastPlayedDateET: string | null, over: Record<string, unknown> = {}) => ({
    lastPlayedDateET, lastResult: null, currentStreak: 9999, bestStreak: 9999, played: 99_999, history: [], distribution: {},
    ...over,
  });
  const post = (b: unknown) => userDailyPOST(req("/api/user/daily", b));
  const legacyResult = { dailyNumber: 199, accuracy: 80, bucket: "80" }; // v1 shape

  /** Play today's seven houses as u1, so the server credits the streak. */
  async function serverCredit() {
    h.session = { user: { id: "u1" } };
    await attemptPOST(req("/api/daily/attempt", {}));
    const answers = db.state.dailySets.get(DAY)!.answers as number[];
    for (let k = 1; k <= 7; k++) {
      expect((await guessPOST(req("/api/daily/guess", { round: k, guess: answers[k - 1] }))).status).toBe(200);
    }
    const row = { ...db.state.udp.get("u1")! };
    expect((row.lastResult as { v: number }).v).toBe(2);
    return row;
  }

  it("409 server_owned for progress dated on/after the cutover; earlier imports still accepted", async () => {
    h.session = { user: { id: "u1" } };
    expect((await post(body("2026-11-25"))).status).toBe(409);
    expect(await (await post(body("2026-12-07"))).json()).toEqual({ error: "server_owned" });
    expect(db.state.udp.size).toBe(0);
    const ok = await post(body("2026-11-24"));
    expect(ok.status).toBe(200);
  });

  it("once the server has credited the row, every client write is 409: pre-cutover, null, future dates", async () => {
    const credited = await serverCredit();
    for (const date of ["2026-11-24", "2025-01-01", null, "2026-12-31"]) {
      const res = await post(body(date));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "server_owned" });
    }
    const omitted = body(null) as Record<string, unknown>;
    delete omitted.lastPlayedDateET;
    expect((await post(omitted)).status).toBe(409);
    // nothing overwritten: streak, v2 result and history are the server's
    expect(db.state.udp.get("u1")).toEqual(credited);
  });

  it("a row carrying a cutover-or-later day is server-owned even with a legacy result (late credit)", async () => {
    h.session = { user: { id: "u1" } };
    db.state.udp.set("u1", { userId: "u1", ...body("2026-12-08", { lastResult: legacyResult, currentStreak: 3, played: 10 }) });
    expect((await post(body("2026-11-24"))).status).toBe(409);
    expect(db.state.udp.get("u1")!.currentStreak).toBe(3);
  });

  it("a client can't write a v2 (server-format) result, whatever the date", async () => {
    h.session = { user: { id: "u1" } };
    const forged = { v: 2, dailyNumber: 199, dateET: "2026-11-24", accuracy: 100, streakBefore: { lastPlayedDateET: null, currentStreak: 9998 } };
    expect((await post(body("2026-11-24", { lastResult: forged }))).status).toBe(409);
    expect((await post(body(null, { lastResult: forged }))).status).toBe(409);
    expect(db.state.udp.size).toBe(0);
  });

  it("a fresh, not-server-owned row keeps the legacy import behaviour", async () => {
    h.session = { user: { id: "u1" } };
    db.state.udp.set("u1", { userId: "u1", ...body("2026-11-20", { lastResult: legacyResult, currentStreak: 2, bestStreak: 7, played: 10 }) });
    const ok = await post(body("2026-11-24", { lastResult: legacyResult, currentStreak: 3, bestStreak: 3, played: 11 }));
    expect(ok.status).toBe(200);
    expect(db.state.udp.get("u1")).toMatchObject({ lastPlayedDateET: "2026-11-24", currentStreak: 3, bestStreak: 7, played: 11 });
    expect((await post(body(null, { played: 12 }))).status).toBe(200); // null date still accepted pre-credit
    expect((await post(body("2026-11-24", { played: 5 }))).status).toBe(400); // anti-rollback unchanged
    // the import and the check share the server credit's per-user lock
    expect(db.touched).toContain("$transaction");
    expect(db.touched).toContain("$executeRaw");
  });

  it("the server credit still lands on a legacy-imported row and then owns it", async () => {
    h.session = { user: { id: "u1" } };
    expect((await post(body("2026-11-24", { currentStreak: 4, bestStreak: 4, played: 10 }))).status).toBe(200);
    const credited = await serverCredit();
    expect(credited).toMatchObject({ lastPlayedDateET: DATE_ET, played: 11 });
    expect((await post(body("2026-11-24", { played: 12 }))).status).toBe(409);
  });
});
