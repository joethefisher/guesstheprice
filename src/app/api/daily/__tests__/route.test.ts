import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { cacheCalls } = vi.hoisted(() => ({ cacheCalls: [] as { keyParts: string[] }[] }));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...a: unknown[]) => unknown, keyParts: string[]) => {
    cacheCalls.push({ keyParts });
    return fn;
  },
}));

const countEligibleListings = vi.fn(async () => 10);
const fetchDailyListing = vi.fn(async (offset: number) => ({ id: `l${offset}` }));
const fetchListingsByIds = vi.fn();
vi.mock("@/lib/listing-fetch", () => ({
  countEligibleListings: () => countEligibleListings(),
  fetchDailyListing: (o: number) => fetchDailyListing(o),
  fetchListingsByIds: (ids: string[]) => fetchListingsByIds(ids),
  PLAYABLE_SQL: {},
}));
// Any DailySet access while the flags are off is a failure.
const dbTouched: string[] = [];
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, { get: (_t, p) => { dbTouched.push(String(p)); throw new Error(`prisma.${String(p)} touched`); } }),
}));

import { GET } from "../route";

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/daily", () => {
  it("keeps the v2 cache key for the single-house daily (v3 is a separate entry)", () => {
    expect(cacheCalls.map((c) => c.keyParts)).toEqual([["api:daily:v2"], ["api:daily:v3"]]);
  });

  it("picks via the eligible (listPrice-gated) count and fetch", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(countEligibleListings).toHaveBeenCalled();
    const offset = fetchDailyListing.mock.calls[0][0];
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(10);
  });
});

describe("GET /api/daily with DAILY7_START_NUMBER unset (flags off)", () => {
  function stubOff() {
    for (const k of ["DAILY7_START_NUMBER", "DAILY_SEED_SECRET", "STAFF_FLAG_TOKEN"]) vi.stubEnv(k, undefined as unknown as string);
  }

  it("returns exactly the legacy payload, sets no cookie and never touches the database directly", async () => {
    stubOff();
    for (const url of ["http://localhost/api/daily", "http://localhost/api/daily?preview=1"]) {
      const res = await GET(new NextRequest(url, { headers: { cookie: "gtp_staff=v1.9999999999.forged" } }));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(Object.keys(json).sort()).toEqual(["dailyNumber", "dateET", "listing"]);
      expect(json).not.toHaveProperty("mode");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(fetchListingsByIds).not.toHaveBeenCalled();
    expect(dbTouched).toEqual([]);
  });

  it("an invalid DAILY7_START_NUMBER is treated as unset", async () => {
    for (const v of ["", "0", "-5", "abc", "1e3", "12.5", "1000000"]) {
      vi.stubEnv("DAILY7_START_NUMBER", v);
      const json = await (await GET()).json();
      expect(json, v).not.toHaveProperty("mode");
    }
    expect(dbTouched).toEqual([]);
  });
});
