/**
 * Flags-off proof (D2 "done" item 2): with DAILY7_START_NUMBER, DAILY_SEED_SECRET,
 * STAFF_FLAG_TOKEN, IP_HASH_SALT and E2E_SECRET all unset (production today),
 * the single-house daily and free play behave exactly as on main:
 *   - every pre-D2 response has the pre-D2 shape and values,
 *   - no DailySet row is read or written, no daily Game is created,
 *   - no gtp_pid cookie is ever set,
 *   - the new daily routes answer 404 not_available and write nothing.
 * A documented A/B run of the same requests against main's code is in the PR.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeDb, seedListings, type FakeDb } from "../../../../test/daily-fake-db";
import { T, pidCookie, req, setNow, stubFlagsOffEnv } from "../../../../test/daily-harness";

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
import { POST as gamesPOST } from "../games/route";
import { PATCH as gamePATCH } from "../games/[id]/route";
import { GET as listingsGET } from "../listings/route";
import { GET as batchGET } from "../listings/batch/route";
import { POST as savedPOST } from "../saved/route";
import { POST as migratePOST } from "../saved/migrate/route";
import { POST as userDailyPOST } from "../user/daily/route";
import { countEligibleListings } from "@/lib/listing-fetch";
import { hashDateString } from "@/lib/daily/service";
import { __resetGuardCacheForTests } from "@/lib/daily/guard";

let db: FakeDb;
const SCORE_KEYS = ["actualPrice", "errorDollars", "errorPct", "exact", "reaction", "score", "streetAddress", "subReaction", "tier"];

beforeEach(() => {
  db = createFakeDb({ listings: seedListings() });
  h.db = db;
  h.session = null;
  stubFlagsOffEnv();
  setNow(T.NOON);
  __resetGuardCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  // The invariants every test in this file must leave intact:
  expect(db.touched.filter((t) => t.startsWith("dailySet."))).toEqual([]);
  expect([...db.state.games.values()].filter((g) => g.gameType === "daily")).toEqual([]);
});

describe("flags off: the single-house daily is unchanged", () => {
  it("GET /api/daily serves the djb2 pick as { dailyNumber, dateET, listing } with no cookie", async () => {
    for (const cookies of [{}, pidCookie(), { gtp_staff: "v1.9999999999.x" }]) {
      const res = await dailyGET(req("/api/daily?preview=1", undefined, { cookies }));
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toBeNull();
      const json = await res.json();
      expect(Object.keys(json).sort()).toEqual(["dailyNumber", "dateET", "listing"]);
      const count = (await countEligibleListings())!;
      const catalog = [...db.state.listings.values()].map((l) => l.id as string).sort();
      expect(json).toMatchObject({ dailyNumber: 212, dateET: "2026-12-07" });
      expect(json.listing.id).toBe(catalog[hashDateString("2026-12-07") % count]);
      expect(json.listing).not.toHaveProperty("listPrice");
      expect(json.listing).not.toHaveProperty("streetAddress");
    }
  });

  it("the daily client's POST /api/score (no gameId) still reveals today's house", async () => {
    const daily = await (await dailyGET(req("/api/daily"))).json();
    const res = await scorePOST(req("/api/score", { listingId: daily.listing.id, guess: 600_000 }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Object.keys(json).sort()).toEqual(SCORE_KEYS);
    expect(json.actualPrice).toBe(db.state.listings.get(daily.listing.id)!.listPrice);
  });
});

describe("flags off: free play is unchanged", () => {
  it("a 5-round anonymous game: create, listings with exclude, score with gameId, rounds written", async () => {
    const { id } = await (await gamesPOST(req("/api/games", { sessionId: "s1" }))).json();
    expect(db.state.games.get(id)).toMatchObject({ gameType: "freeplay", totalRounds: 5, counted: true, dailyNumber: null, playerKey: null });
    const used: string[] = [];
    for (let r = 1; r <= 5; r++) {
      const l = await (await listingsGET(req(`/api/listings?exclude=${used.join(",")}`))).json();
      // exactly the client's exclude list reaches the query (no server additions)
      expect(db.rawRandomCalls.at(-1)!.excluded).toEqual(used);
      used.push(l.id);
      const res = await scorePOST(req("/api/score", { listingId: l.id, guess: 500_000, gameId: id, roundNumber: r }));
      expect(res.status).toBe(200);
      expect(Object.keys(await res.json()).sort()).toEqual(SCORE_KEYS);
    }
    expect([...db.state.rounds.values()].filter((x) => x.gameId === id)).toHaveLength(5);
    expect(new Set(used).size).toBe(5);
  });

  it("signed-in PATCH /api/games/[id] still completes with the client total", async () => {
    h.session = { user: { id: "u1" } };
    const { id } = await (await gamesPOST(req("/api/games", { sessionId: "s1" }))).json();
    const res = await gamePATCH(req(`/api/games/${id}`, { totalScore: 412 }, { method: "PATCH" }), { params: Promise.resolve({ id }) });
    expect(await res.json()).toEqual({ id, totalScore: 412 });
  });

  it("/api/listings/batch passes no exclusions", async () => {
    const res = await batchGET(req("/api/listings/batch?count=5"));
    expect((await res.json()).listings).toHaveLength(5);
    expect(db.rawRandomCalls.at(-1)!.excluded).toEqual([]);
  });

  it("saves and migrations store listPrice exactly as before", async () => {
    h.session = { user: { id: "u1" } };
    const id = [...db.state.listings.keys()][3];
    expect(await (await savedPOST(req("/api/saved", { listingId: id, guess: 1, tier: "yikes", accuracy: 0 }))).json()).toEqual({ ok: true });
    expect([...db.state.saved.values()][0]).toMatchObject({ guess: 1, actualPrice: db.state.listings.get(id)!.listPrice });
    const created: Record<string, unknown>[] = [];
    const orig = db.client.savedHome.create;
    db.client.savedHome.create = ((a: { data: Record<string, unknown> }) => (created.push(a.data), orig(a))) as never;
    const other = [...db.state.listings.keys()][4];
    await migratePOST(req("/api/saved/migrate", { items: [{ listingId: other, guess: 2, tier: "off", accuracy: 1, savedAt: 1_700_000_000_000 }] }));
    expect(created[0]).toMatchObject({ guess: 2, actualPrice: db.state.listings.get(other)!.listPrice });
  });

  it("POST /api/user/daily accepts any date (no server_owned while unset)", async () => {
    h.session = { user: { id: "u1" } };
    const res = await userDailyPOST(req("/api/user/daily", {
      lastPlayedDateET: "2026-12-07", currentStreak: 3, bestStreak: 3, played: 3, history: [], distribution: {},
    }));
    expect(res.status).toBe(200);
  });
});

describe("flags off: the new daily routes are dark", () => {
  it("attempt and guess answer 404 not_available, set no cookie and write nothing", async () => {
    for (const cookies of [{}, pidCookie()]) {
      for (const session of [null, { user: { id: "u1" } }]) {
        h.session = session;
        const a = await attemptPOST(req("/api/daily/attempt", {}, { cookies }));
        expect(a.status).toBe(404);
        expect(await a.json()).toEqual({ error: "not_available" });
        expect(a.headers.get("set-cookie")).toBeNull();
        const g = await guessPOST(req("/api/daily/guess", { round: 1, guess: 1 }, { cookies }));
        expect(g.status).toBe(404);
        expect(g.headers.get("set-cookie")).toBeNull();
      }
    }
    // even an attempted preview: the staff route is disabled, so no staff cookie can exist
    expect((await attemptPOST(req("/api/daily/attempt", { preview: true }))).status).toBe(403);
    expect(db.touched).toEqual([]);
  });
});
