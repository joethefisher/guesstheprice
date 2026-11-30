/** GET /api/daily on seven-house days and for the staff preview (spec daily-7 §6, §11). */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeDb, seedListings, type FakeDb } from "../../../../../test/daily-fake-db";
import { DAY, DATE_ET, T, req, setNow, staffCookie, stubSevenEnv } from "../../../../../test/daily-harness";

const h = vi.hoisted(() => ({ db: null as unknown as { client: unknown } }));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return h.db.client;
  },
}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));

import { GET } from "../route";
import { hashDateString } from "@/lib/daily/service";
import { pickDailySet } from "@/lib/daily/set";
import { SECRETS } from "../../../../../test/daily-harness";
import { __resetGuardCacheForTests } from "@/lib/daily/guard";

let db: FakeDb;
beforeEach(() => {
  db = createFakeDb({ listings: seedListings() });
  h.db = db;
  stubSevenEnv();
  setNow(T.NOON);
  __resetGuardCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("GET /api/daily v3", () => {
  it("seven-house day: { dailyNumber, dateET, mode: seven, listings[7] } in the frozen play order", async () => {
    const res = await GET(req("/api/daily"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Object.keys(json).sort()).toEqual(["dailyNumber", "dateET", "listings", "mode"]);
    expect(json).toMatchObject({ dailyNumber: DAY, dateET: DATE_ET, mode: "seven" });
    expect(json.listings.map((l: { id: string }) => l.id)).toEqual(db.state.dailySets.get(DAY)!.listingIds);
    // public listing shape only
    for (const l of json.listings) {
      expect(Object.keys(l).sort()).toEqual(
        ["baths", "beds", "city", "homeType", "id", "lotSqft", "map", "neighborhood", "photos", "sqft", "state", "yearBuilt", "yearSold"],
      );
    }
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("the second request reads the frozen row (no second pick)", async () => {
    await GET(req("/api/daily"));
    const creates = db.touched.filter((t) => t === "dailySet.createMany").length;
    const first = db.state.dailySets.get(DAY)!.listingIds;
    // A mid-day catalog change can't move the set.
    for (const l of db.state.listings.values()) l.isActive = false;
    const again = await (await GET(req("/api/daily"))).json();
    expect(again.listings.map((l: { id: string }) => l.id)).toEqual(first);
    expect(db.touched.filter((t) => t === "dailySet.createMany").length).toBe(creates);
  });

  it("503 without DAILY_SEED_SECRET (never a public-hash fallback), and nothing frozen", async () => {
    vi.stubEnv("DAILY_SEED_SECRET", undefined as unknown as string);
    const res = await GET(req("/api/daily"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "daily unavailable" });
    expect(db.state.dailySets.size).toBe(0);
  });

  it("503 when the catalog can't supply 7 houses with ≤ 2 per state", async () => {
    for (const l of db.state.listings.values()) l.state = "TX";
    expect((await GET(req("/api/daily"))).status).toBe(503);
  });

  it("days before DAILY7_START_NUMBER stay single-house", async () => {
    vi.stubEnv("DAILY7_START_NUMBER", String(DAY + 1));
    const json = await (await GET(req("/api/daily"))).json();
    expect(json).not.toHaveProperty("mode");
    expect(json.listing).toBeDefined();
    expect(db.state.dailySets.size).toBe(0);
  });
});

describe("GET /api/daily?preview=1 (staff)", () => {
  it("serves today's preview set at 1_000_000 + n, uncached, separate from the live set", async () => {
    const res = await GET(req("/api/daily?preview=1", undefined, { cookies: staffCookie() }));
    const json = await res.json();
    expect(json).toMatchObject({ dailyNumber: 1_000_000 + DAY, dateET: DATE_ET, mode: "seven", preview: true });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const live = await (await GET(req("/api/daily"))).json();
    expect(live.dailyNumber).toBe(DAY);
    expect(db.state.dailySets.get(1_000_000 + DAY)!.seedVersion).toBe(2);
    expect(json.listings.map((l: { id: string }) => l.id)).not.toEqual(live.listings.map((l: { id: string }) => l.id));
  });

  it("on a single-house day the preview never includes the live daily listing", async () => {
    vi.stubEnv("DAILY7_START_NUMBER", undefined as unknown as string);
    // Choose a catalog size where the live daily (public djb2 pick) is one of
    // the houses the preview seed WOULD pick, so the exclusion must bite.
    let legacyId = "";
    for (let n = 10; n < 200 && !legacyId; n++) {
      const listings = seedListings(n);
      const catalog = listings.map((l) => ({ id: l.id, state: l.state }));
      const candidate = catalog[hashDateString(DATE_ET) % n].id;
      const unexcluded = pickDailySet(catalog, SECRETS.DAILY_SEED_SECRET, `preview:${DATE_ET}`);
      if (unexcluded?.includes(candidate)) {
        db = createFakeDb({ listings });
        h.db = db;
        legacyId = candidate;
      }
    }
    expect(legacyId).not.toBe("");
    const res = await GET(req("/api/daily?preview=1", undefined, { cookies: staffCookie() }));
    const ids = (await res.json()).listings.map((l: { id: string }) => l.id);
    expect(ids).toHaveLength(7);
    expect(ids).not.toContain(legacyId);
    // and the legacy daily is still served to players
    const legacy = await (await GET(req("/api/daily"))).json();
    expect(legacy.listing.id).toBe(legacyId);
  });

  it("without a valid staff cookie the parameter is ignored", async () => {
    const json = await (await GET(req("/api/daily?preview=1", undefined, { cookies: { gtp_staff: "v1.1.x" } }))).json();
    expect(json.dailyNumber).toBe(DAY);
    expect(db.state.dailySets.has(1_000_000 + DAY)).toBe(false);
  });
});
