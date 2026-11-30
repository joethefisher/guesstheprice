/** Spec daily-7 §3 "Set selection" / "Freezing", §8 (HMAC seed). */
import { describe, it, expect, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  DAILY_SET_SIZE, DailySetError, MAX_PER_STATE, SEED_VERSION, SET_PUBLIC_SELECT,
  freezeDailySet, pickDailySet, seedInputFor, seedOffset, type CatalogEntry,
} from "../set";
import { hashDateString } from "../service";
import { createFakeDb, seedListings } from "../../../../test/daily-fake-db";

vi.mock("@/lib/db", () => ({ prisma: {} }));

const SECRET = "seed-secret-0123456789abcdef0123456789abcdef";
const STATES = ["TX", "CA", "NY", "FL", "WA", "CO", "IL", "GA", "OR", "AZ"];
const catalog = (n: number, states = STATES): CatalogEntry[] =>
  Array.from({ length: n }, (_, i) => ({ id: `c${String(i).padStart(4, "0")}`, state: states[i % states.length] }));
const dates = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 11, 1 + i));
  return d.toISOString().slice(0, 10);
});

describe("seedOffset (HMAC-SHA256)", () => {
  it("is HMAC-SHA256(secret, seedInput:i) over the full digest, mod count", () => {
    for (const [input, i, count] of [["2026-12-07", 0, 997], ["2026-12-07", 5, 13], ["preview:2026-12-07", 2, 1000]] as const) {
      const digest = createHmac("sha256", SECRET).update(`${input}:${i}`).digest("hex");
      expect(seedOffset(SECRET, input, i, count)).toBe(Number(BigInt("0x" + digest) % BigInt(count)));
    }
  });

  it("rejects an empty catalog", () => {
    expect(() => seedOffset(SECRET, "x", 0, 0)).toThrow(RangeError);
  });
});

describe("pickDailySet", () => {
  const big = catalog(500);

  it("is deterministic: the same date and secret give the same 7, in the same order", () => {
    for (const d of dates.slice(0, 10)) {
      expect(pickDailySet(big, SECRET, d)).toEqual(pickDailySet(big, SECRET, d));
    }
  });

  it("golden: pins the algorithm (seedVersion 2) for a fixed catalog/secret/date", () => {
    expect(SEED_VERSION).toBe(2);
    expect(pickDailySet(catalog(50), SECRET, "2026-12-07")).toEqual(["c0009", "c0047", "c0003", "c0030", "c0001", "c0039", "c0006"]);
  });

  it("always 7 distinct catalog ids, at most 2 per state, none excluded", () => {
    const exclude = new Set(big.slice(0, 100).map((c) => c.id));
    for (const d of dates) {
      const ids = pickDailySet(big, SECRET, d, { exclude })!;
      expect(ids).toHaveLength(DAILY_SET_SIZE);
      expect(new Set(ids).size).toBe(DAILY_SET_SIZE);
      const byId = new Map(big.map((c) => [c.id, c.state]));
      const perState = new Map<string, number>();
      for (const id of ids) {
        expect(byId.has(id)).toBe(true);
        expect(exclude.has(id)).toBe(false);
        perState.set(byId.get(id)!, (perState.get(byId.get(id)!) ?? 0) + 1);
      }
      expect(Math.max(...perState.values())).toBeLessThanOrEqual(MAX_PER_STATE);
    }
  });

  it("different dates, a different secret, and the preview seed all give different sets", () => {
    const sets = new Set(dates.map((d) => pickDailySet(big, SECRET, d)!.join()));
    expect(sets.size).toBe(dates.length);
    let sameWithOtherSecret = 0;
    for (const d of dates) {
      if (pickDailySet(big, SECRET + "x", d)!.join() === pickDailySet(big, SECRET, d)!.join()) sameWithOtherSecret++;
      expect(pickDailySet(big, SECRET, seedInputFor(d, true))).not.toEqual(pickDailySet(big, SECRET, seedInputFor(d, false)));
    }
    expect(sameWithOtherSecret).toBe(0);
  });

  it("can't be precomputed from public data: guessable secrets and the public djb2 hash don't reproduce it", () => {
    const guesses = ["", "secret", "guesstheprice", "2026-12-07", SECRET.slice(0, -1)];
    for (const d of dates.slice(0, 20)) {
      const real = pickDailySet(big, SECRET, d)!;
      for (const g of guesses) {
        if (g === "") continue; // HMAC with an empty key is still a valid (wrong) key
        expect(pickDailySet(big, g, d)).not.toEqual(real);
      }
      // The legacy public pick (djb2(date) % count) isn't the first house either, beyond chance.
      expect(real[0] === big[hashDateString(d) % big.length].id && real[1] === big[(hashDateString(d) + 1) % big.length].id).toBe(false);
    }
  });

  it("first offsets are spread (no state/price stratification): the first house covers most of the catalog over many days", () => {
    const firsts = new Set<string>();
    for (let i = 0; i < 400; i++) firsts.add(pickDailySet(catalog(40), SECRET, `d${i}`)![0]);
    expect(firsts.size).toBeGreaterThan(30);
  });

  it("returns null when 7 can't be filled (too few listings, or too few states)", () => {
    expect(pickDailySet([], SECRET, "2026-12-07")).toBeNull();
    expect(pickDailySet(catalog(6), SECRET, "2026-12-07")).toBeNull();
    expect(pickDailySet(catalog(100, ["TX", "CA", "NY"]), SECRET, "2026-12-07")).toBeNull(); // max 6
    expect(pickDailySet(catalog(100, ["TX", "CA", "NY", "FL"]), SECRET, "2026-12-07")).toHaveLength(7);
    const all = catalog(20);
    expect(pickDailySet(all, SECRET, "2026-12-07", { exclude: all.slice(0, 14).map((c) => c.id) })).toBeNull();
  });
});

describe("freezeDailySet", () => {
  const opts = { dailyNumber: 212, dateET: "2026-12-07", preview: false, secret: SECRET };

  it("creates the row with the 7 ids and a listPrice snapshot; never returns the answers", async () => {
    const db = createFakeDb({ listings: seedListings() });
    const set = await freezeDailySet(db.client as never, opts);
    expect(Object.keys(set).sort()).toEqual(["dailyNumber", "dateET", "listingIds", "seedVersion"]);
    const row = db.state.dailySets.get(212)!;
    expect(row.listingIds).toEqual(set.listingIds);
    expect(row.answers).toEqual((set.listingIds as string[]).map((id) => db.state.listings.get(id)!.listPrice));
    expect(row.seedVersion).toBe(2);
    expect(SET_PUBLIC_SELECT).not.toHaveProperty("answers");
  });

  it("the frozen set survives eligibility and price changes", async () => {
    const db = createFakeDb({ listings: seedListings() });
    const first = await freezeDailySet(db.client as never, opts);
    const answers = [...(db.state.dailySets.get(212)!.answers as number[])];
    for (const l of db.state.listings.values()) {
      l.isActive = false;
      l.listPrice = 1;
    }
    expect(await freezeDailySet(db.client as never, opts)).toEqual(first);
    expect(db.state.dailySets.get(212)!.answers).toEqual(answers);
  });

  it("is idempotent under concurrent creation: one row, every caller gets it, even if the catalog changes mid-race", async () => {
    const db = createFakeDb({ listings: seedListings(40) });
    // Interleave: the catalog changes after the first callers have read it,
    // so later callers compute a DIFFERENT pick. ON CONFLICT DO NOTHING keeps
    // the first insert and everyone returns the stored row.
    const origQuery = db.client.$queryRaw;
    let calls = 0;
    db.client.$queryRaw = (async (sql: never) => {
      if (++calls === 4) for (const l of [...db.state.listings.values()].slice(0, 20)) l.isActive = false;
      return origQuery(sql);
    }) as never;
    const attempted: string[] = [];
    const origCreate = db.client.dailySet.createMany;
    db.client.dailySet.createMany = (async (a: { data: { listingIds: string[] }[]; skipDuplicates?: boolean }) => {
      attempted.push(a.data[0].listingIds.join());
      return origCreate(a as never);
    }) as never;
    const results = await Promise.all(Array.from({ length: 12 }, () => freezeDailySet(db.client as never, opts)));
    expect(db.state.dailySets.size).toBe(1);
    const stored = db.state.dailySets.get(212)!.listingIds as string[];
    for (const r of results) expect(r.listingIds).toEqual(stored);
    expect(attempted.length).toBe(12); // every caller raced to insert
    expect(new Set(attempted).size).toBe(2); // with two different picks
    expect(stored.join()).toBe(attempted[0]); // the first insert won; nobody overwrote it
  });

  it("refuses to pick without a secret (no public-hash fallback) but still serves an already frozen set", async () => {
    const db = createFakeDb({ listings: seedListings() });
    await expect(freezeDailySet(db.client as never, { ...opts, secret: null })).rejects.toThrow(DailySetError);
    expect(db.state.dailySets.size).toBe(0);
    await freezeDailySet(db.client as never, opts);
    await expect(freezeDailySet(db.client as never, { ...opts, secret: null })).resolves.toMatchObject({ dailyNumber: 212 });
  });

  it("errors: insufficient catalog, missing price in the snapshot, preview/number mismatch, wrong date", async () => {
    const tiny = createFakeDb({ listings: seedListings(5) });
    await expect(freezeDailySet(tiny.client as never, opts)).rejects.toMatchObject({ code: "insufficient_listings" });

    const db = createFakeDb({ listings: seedListings() });
    const orig = db.client.listing.findMany;
    db.client.listing.findMany = (async (a: never) => (await orig(a)).map((r: Record<string, unknown>, i: number) => (i === 0 ? { ...r, listPrice: null } : r))) as never;
    await expect(freezeDailySet(db.client as never, opts)).rejects.toMatchObject({ code: "snapshot_failed" });
    expect(db.state.dailySets.size).toBe(0);

    await expect(freezeDailySet(db.client as never, { ...opts, preview: true })).rejects.toThrow(RangeError);
    await expect(freezeDailySet(db.client as never, { ...opts, dailyNumber: 1_000_212 })).rejects.toThrow(RangeError);

    const ok = createFakeDb({ listings: seedListings() });
    await freezeDailySet(ok.client as never, opts);
    await expect(freezeDailySet(ok.client as never, { ...opts, dateET: "2026-12-08" })).rejects.toMatchObject({ code: "snapshot_failed" });
  });

  it("the preview set uses the preview seed and its own row", async () => {
    const db = createFakeDb({ listings: seedListings(80) });
    const live = await freezeDailySet(db.client as never, opts);
    const preview = await freezeDailySet(db.client as never, { ...opts, dailyNumber: 1_000_212, preview: true });
    expect(preview.dailyNumber).toBe(1_000_212);
    expect(preview.listingIds).not.toEqual(live.listingIds);
  });
});
