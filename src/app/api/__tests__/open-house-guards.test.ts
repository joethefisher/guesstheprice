/**
 * Oracle closure (spec §8, §9.2): /api/score refuses a house in a live Open House, and
 * /api/saved + /api/saved/migrate store it without a price. With FEATURE_OPEN_HOUSE off the
 * guard makes no store call and the routes behave exactly as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { memoryStore, type OpenHouseStore } from "@/lib/open-house/store";

const h = vi.hoisted(() => ({
  store: null as OpenHouseStore | null,
  getStore: vi.fn(),
  listing: vi.fn(),
  savedUpsert: vi.fn(),
  savedCreate: vi.fn(),
  listingsMany: vi.fn(),
}));
vi.mock("@/lib/open-house/store", async (orig) => {
  const real = await orig<typeof import("@/lib/open-house/store")>();
  return { ...real, getOpenHouseStore: (...a: unknown[]) => h.getStore(...a) };
});
vi.mock("@/lib/db", () => ({
  prisma: {
    listing: { findUnique: (...a: unknown[]) => h.listing(...a), findMany: (...a: unknown[]) => h.listingsMany(...a) },
    game: { findUnique: vi.fn() },
    round: { upsert: vi.fn() },
    savedHome: {
      findUnique: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
      upsert: (...a: unknown[]) => h.savedUpsert(...a),
      create: (...a: unknown[]) => h.savedCreate(...a),
    },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => ({ user: { id: "usr_1" } })) }));

import { POST as scorePOST } from "../score/route";
import { POST as savedPOST } from "../saved/route";
import { POST as migratePOST } from "../saved/migrate/route";

const LIVE = "lst_live";
const FREE = "lst_free";
const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const row = (id: string) => ({ id, city: "Austin", state: "TX", streetAddress: "1 Secret Lane", latitude: 30.1, longitude: -97.1, listPrice: 512_345, soldPrice: 1, isActive: true, photos: [] });

beforeEach(async () => {
  vi.stubEnv("FEATURE_OPEN_HOUSE", "1");
  const s = memoryStore();
  await s.claimListings([LIVE], "ohg_live", 1);
  h.store = s;
  h.getStore.mockReset().mockImplementation(() => h.store);
  h.listing.mockReset().mockImplementation(async ({ where }: { where: { id: string } }) => row(where.id));
  h.listingsMany.mockReset().mockImplementation(async () => [
    { id: LIVE, listPrice: 512_345 },
    { id: FREE, listPrice: 400_000 },
  ]);
  h.savedUpsert.mockReset().mockResolvedValue({});
  h.savedCreate.mockReset().mockImplementation((x: unknown) => x);
});
afterEach(() => vi.unstubAllEnvs());

describe("/api/score", () => {
  it("409 in_live_game for a house in a live game: no price, address or pin in the body", async () => {
    const res = await scorePOST(post("/api/score", { listingId: LIVE, guess: 500_000 }));
    expect(res.status).toBe(409);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "in_live_game" });
    expect(text).not.toContain("512345");
    expect(h.listing).not.toHaveBeenCalled();
  });

  it("scores every other house as before", async () => {
    const res = await scorePOST(post("/api/score", { listingId: FREE, guess: 512_345 }));
    expect(res.status).toBe(200);
    expect((await res.json()).actualPrice).toBe(512_345);
  });

  it("fails closed (503) when the store errors", async () => {
    h.store = { ...memoryStore(), activeListings: async () => { throw new Error("upstash down"); } };
    expect((await scorePOST(post("/api/score", { listingId: FREE, guess: 1 }))).status).toBe(503);
  });

  it("flag off: no store call at all, and a live house scores like any other (unchanged route)", async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "");
    const res = await scorePOST(post("/api/score", { listingId: LIVE, guess: 512_345 }));
    expect(res.status).toBe(200);
    expect(h.getStore).not.toHaveBeenCalled();
  });

  it("flag on but Upstash unset: nothing can be live, the route is unchanged", async () => {
    h.store = null;
    expect((await scorePOST(post("/api/score", { listingId: LIVE, guess: 1 }))).status).toBe(200);
  });
});

describe("/api/saved", () => {
  const save = (listingId: string) => savedPOST(post("/api/saved", { listingId, guess: 500_000, tier: "solid", accuracy: 97 }));

  it("a live house is saved without guess, tier or price", async () => {
    expect((await save(LIVE)).status).toBe(200);
    const arg = h.savedUpsert.mock.calls[0][0];
    expect(arg.create).toEqual({ userId: "usr_1", listingId: LIVE });
    expect(arg.update).toEqual({});
  });

  it("any other house keeps its reveal-upgrade price", async () => {
    await save(FREE);
    expect(h.savedUpsert.mock.calls[0][0].create).toMatchObject({ guess: 500_000, actualPrice: 512_345 });
  });

  it("flag off: no store call, the live house gets its price as before", async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "");
    await save(LIVE);
    expect(h.savedUpsert.mock.calls[0][0].create).toMatchObject({ actualPrice: 512_345 });
    expect(h.getStore).not.toHaveBeenCalled();
  });

  it("a pre-reveal save (no guess) never asks the store", async () => {
    await savedPOST(post("/api/saved", { listingId: LIVE }));
    expect(h.getStore).not.toHaveBeenCalled();
  });
});

describe("/api/saved/migrate", () => {
  const item = (listingId: string) => ({ listingId, guess: 500_000, tier: "solid", accuracy: 97, savedAt: 1_700_000_000_000 });

  it("migrates a live house without a price, others with theirs", async () => {
    const res = await migratePOST(post("/api/saved/migrate", { items: [item(LIVE), item(FREE)] }));
    expect(await res.json()).toEqual({ migrated: 2, skipped: 0 });
    const data = h.savedCreate.mock.calls.map((c) => c[0].data);
    expect(data.find((d) => d.listingId === LIVE)).toMatchObject({ guess: null, tier: null, accuracy: null, actualPrice: null });
    expect(data.find((d) => d.listingId === FREE)).toMatchObject({ guess: 500_000, actualPrice: 400_000 });
  });

  it("flag off: unchanged, no store call", async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "");
    await migratePOST(post("/api/saved/migrate", { items: [item(LIVE)] }));
    expect(h.savedCreate.mock.calls[0][0].data).toMatchObject({ actualPrice: 512_345 });
    expect(h.getStore).not.toHaveBeenCalled();
  });
});
