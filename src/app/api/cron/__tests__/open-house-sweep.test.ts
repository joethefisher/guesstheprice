/**
 * GET /api/cron/open-house-sweep (spec §9.8): staging rows older than 24 h are deleted and
 * their claims released; production rows and fresh staging rows are untouched.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { fakeRepo, type FakeRepo } from "../../../../../test/open-house-fake";
import { stubOpenHouseEnv } from "../../../../../test/open-house-harness";
import { memoryStore } from "@/lib/open-house/store";

const h = vi.hoisted(() => ({ deps: null as unknown }));
vi.mock("@/lib/open-house/deps", () => ({ openHouseDeps: () => h.deps }));

import { GET } from "../open-house-sweep/route";

const CRON = "cron-secret-0123456789abcdef";
const DAY = 24 * 3600_000;
let f: FakeRepo;
let store: ReturnType<typeof memoryStore>;
const now = Date.now();
const call = (auth: string | null = `Bearer ${CRON}`) =>
  GET(new NextRequest("http://localhost/api/cron/open-house-sweep", { headers: auth ? { authorization: auth } : {} }));

async function seedDeal(code: string, env: string, ageMs: number, listingIds: string[], completed = false) {
  const oh = f.seedOpenHouse(code, { settings: { env }, createdAt: new Date(now - ageMs) });
  const id = `ohg_${code}`;
  await f.repo.createDeal({ id, openHouseId: oh.id, seq: 1, settings: { env }, listingIds, answers: listingIds.map(() => 1) });
  const d = f.deals.get(id)!;
  d.startedAt = new Date(now - ageMs);
  if (completed) d.completedAt = new Date(now - ageMs);
  await store.claimListings(listingIds, id, listingIds.length, 7 * 24 * 3600);
  return id;
}

beforeEach(() => {
  stubOpenHouseEnv({ CRON_SECRET: CRON });
  f = fakeRepo();
  store = memoryStore(() => now);
  h.deps = { repo: f.repo, store, now: () => now };
});
afterEach(() => vi.unstubAllEnvs());

describe("open-house sweep cron", () => {
  it("deletes staging rows older than 24 h and releases their claims; leaves production and fresh staging rows", async () => {
    await seedDeal("OLDSTG", "staging", DAY + 60_000, ["lst_001", "lst_002"]);
    await seedDeal("OLDSG2", "staging", 3 * DAY, ["lst_003"], true);
    await seedDeal("NEWSTG", "staging", 3600_000, ["lst_004"]);
    await seedDeal("OLDPRD", "production", 3 * DAY, ["lst_005"]);
    f.seedOpenHouse("BARESG", { settings: { env: "staging" }, createdAt: new Date(now - 2 * DAY) }); // never dealt

    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ dealsDeleted: 2, openHousesDeleted: 3, released: 2, more: false });
    expect([...f.openHouses.keys()].sort()).toEqual(["NEWSTG", "OLDPRD"]);
    expect([...f.deals.keys()].sort()).toEqual(["ohg_NEWSTG", "ohg_OLDPRD"]);
    const live = await store.activeListings(["lst_001", "lst_002", "lst_003", "lst_004", "lst_005"]);
    expect([...live].sort()).toEqual(["lst_003", "lst_004", "lst_005"]); // lst_003: completed deal's claim isn't touched (already released by results)
  });

  it("never releases a key another game holds now", async () => {
    await seedDeal("OLDSTG", "staging", 2 * DAY, ["lst_001"]);
    await store.releaseListings(["lst_001"], "ohg_OLDSTG");
    await store.claimListings(["lst_001"], "ohg_other", 1);
    await call();
    expect((await store.activeListings(["lst_001"])).has("lst_001")).toBe(true);
  });

  it("auth: wrong or missing bearer 401; no CRON_SECRET 404", async () => {
    expect((await call(null)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    stubOpenHouseEnv({ CRON_SECRET: undefined });
    expect((await call()).status).toBe(404);
    expect((await call("Bearer ")).status).toBe(404);
  });

  it("dark: an authenticated run is a 200 skip that touches nothing; the bearer is still checked first", async () => {
    await seedDeal("OLDSTG", "staging", 2 * DAY, ["lst_001"]);
    stubOpenHouseEnv({ CRON_SECRET: CRON, FEATURE_OPEN_HOUSE: undefined });
    h.deps = new Proxy({}, { get: () => { throw new Error("deps touched while dark"); } });

    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: "feature_off" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect([...f.openHouses.keys()]).toEqual(["OLDSTG"]);

    expect((await call(null)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
  });
});
