/**
 * The security property of D2 (spec daily-7 §8, checklist item 1-2):
 * before house k is guessed, NO response from ANY route contains answer k.
 *
 * A player plays the seven-house daily while also probing every oracle we
 * know of (/api/daily, attempt resume, /api/score, /api/saved +
 * /api/saved/migrate + GET /api/saved, /api/listings, /api/listings/batch).
 * Every response body is recorded. After each step the FULL JSON of every
 * response so far is scanned for each unguessed house's answer (as a whole
 * number token), its street address, its soldPrice, and the forbidden keys.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createFakeDb, seedListings, type FakeDb } from "../../../../../test/daily-fake-db";
import { DAY, T, allKeys, pidCookie, req, setNow, stubSevenEnv } from "../../../../../test/daily-harness";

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

import { GET as dailyGET } from "../route";
import { POST as attemptPOST } from "../attempt/route";
import { POST as guessPOST } from "../guess/route";
import { POST as scorePOST } from "../../score/route";
import { GET as savedGET, POST as savedPOST } from "../../saved/route";
import { POST as migratePOST } from "../../saved/migrate/route";
import { GET as listingsGET } from "../../listings/route";
import { GET as batchGET } from "../../listings/batch/route";
import { __resetGuardCacheForTests } from "@/lib/daily/guard";

let db: FakeDb;
const bodies: { step: string; text: string }[] = [];
// Bodies before this index were already scanned. A body that held no answer
// for rounds > g when recorded can't gain one later, so scanning each body
// once, against the rounds unguessed at the time it was received, checks
// exactly "no response before reveal k contains answer k".
let scanned = 0;

async function record(step: string, resP: Promise<Response> | Response) {
  const res = await resP;
  const text = await res.text();
  bodies.push({ step, text });
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const hasNumber = (text: string, n: number) => new RegExp(`(?<![0-9])${n}(?![0-9])`).test(text);
const FORBIDDEN_KEYS = ["listPrice", "soldPrice", "answers", "seedVersion"];

/** Assert no body received since the last check reveals any house with round > guessedThrough. */
function assertNoLeak(guessedThrough: number, label: string) {
  const set = db.state.dailySets.get(DAY)!;
  const ids = set.listingIds as string[];
  const answers = set.answers as number[];
  const fresh = bodies.slice(scanned);
  scanned = bodies.length;
  for (const { step, text } of fresh) {
    const keys = allKeys(text ? JSON.parse(text) : null);
    for (const k of FORBIDDEN_KEYS) expect(keys.has(k), `${label}: key "${k}" in ${step}`).toBe(false);
    for (let j = guessedThrough + 1; j <= 7; j++) {
      const l = db.state.listings.get(ids[j - 1])!;
      expect(hasNumber(text, answers[j - 1]), `${label}: answer ${j} in ${step}`).toBe(false);
      expect(hasNumber(text, l.listPrice as number), `${label}: live listPrice ${j} in ${step}`).toBe(false);
      expect(hasNumber(text, l.soldPrice as number), `${label}: soldPrice ${j} in ${step}`).toBe(false);
      expect(text.includes(l.streetAddress as string), `${label}: address ${j} in ${step}`).toBe(false);
    }
  }
}

beforeEach(() => {
  db = createFakeDb({ listings: seedListings() });
  h.db = db;
  h.session = null;
  bodies.length = 0;
  scanned = 0;
  stubSevenEnv();
  setNow(T.NOON);
  __resetGuardCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function probeOracles(cookies: Record<string, string>, ids: string[], k: number, signedIn: boolean) {
  for (let j = k; j <= 7; j++) {
    const id = ids[j - 1];
    const s = await record(`score r${j}`, scorePOST(req("/api/score", { listingId: id, guess: 500_000 }, { cookies })));
    expect(s.status, `score r${j}`).toBe(409);
    expect(s.json).toEqual({ error: "daily_listing" });
    if (signedIn) {
      await record(`saved POST r${j}`, savedPOST(req("/api/saved", { listingId: id, guess: 500_000, tier: "solid", accuracy: 80 }, { cookies })));
      await record(
        `migrate r${j}`,
        migratePOST(req("/api/saved/migrate", { items: [{ listingId: id, guess: 1, tier: "yikes", accuracy: 0, savedAt: 1_700_000_000_000 }] }, { cookies })),
      );
    }
  }
  if (signedIn) await record(`saved GET before r${k}`, savedGET());
  for (let i = 0; i < 12; i++) {
    const l = await record(`listings #${i}`, listingsGET(req("/api/listings?exclude=", undefined, { cookies })));
    expect(ids.slice(k - 1)).not.toContain(l.json.id);
  }
  const b = await record(`batch before r${k}`, batchGET(req("/api/listings/batch?count=10", undefined, { cookies })));
  for (const l of b.json.listings) expect(ids.slice(k - 1)).not.toContain(l.id);
}

for (const signedIn of [false, true]) {
  describe(`answer never present before its house is guessed (${signedIn ? "signed in" : "anonymous"})`, () => {
    it("holds across /api/daily, attempt, guess, score, saved, migrate and listings", async () => {
      const cookies = pidCookie("dddddddddddddddddddddddddddddddd");
      if (signedIn) h.session = { user: { id: "u1" } };

      const daily = await record("GET /api/daily", dailyGET(req("/api/daily", undefined, { cookies })));
      expect(daily.json.mode).toBe("seven");
      expect(daily.json.listings).toHaveLength(7);
      const ids = daily.json.listings.map((l: { id: string }) => l.id);
      expect(ids).toEqual(db.state.dailySets.get(DAY)!.listingIds);
      // no exact coords before the reveal: only the obfuscated map block
      expect(allKeys(daily.json).has("exact")).toBe(false);
      expect(allKeys(daily.json).has("streetAddress")).toBe(false);
      assertNoLeak(0, "after GET /api/daily");

      await record("attempt", attemptPOST(req("/api/daily/attempt", {}, { cookies })));
      assertNoLeak(0, "after attempt");

      const answers = db.state.dailySets.get(DAY)!.answers as number[];
      for (let k = 1; k <= 7; k++) {
        await probeOracles(cookies, ids, k, signedIn);
        assertNoLeak(k - 1, `before guess ${k}`);

        const g = await record(`guess ${k}`, guessPOST(req("/api/daily/guess", { round: k, guess: 400_000 }, { cookies })));
        expect(g.status).toBe(200);
        expect(g.json.actualPrice).toBe(answers[k - 1]);
        assertNoLeak(k, `after guess ${k}`);

        const resumed = await record(`resume after ${k}`, attemptPOST(req("/api/daily/attempt", {}, { cookies })));
        expect(resumed.json.revealed).toHaveLength(k);
        assertNoLeak(k, `after resume ${k}`);
      }

      // Post-reveal, a save stores the snapshot price (the house is revealed).
      if (signedIn) {
        await savedPOST(req("/api/saved", { listingId: ids[0], guess: 400_000, tier: "off", accuracy: 50 }, { cookies }));
        const saved = [...db.state.saved.values()].find((s) => s.listingId === ids[0])!;
        expect(saved.actualPrice).toBe(answers[0]);
      }
      // Sanity: the scan is live (it would fail if it scanned for revealed rounds).
      expect(bodies.some((b) => hasNumber(b.text, answers[6]))).toBe(true);
      expect(scanned).toBe(bodies.length);
    }, 30_000);
  });
}

it("pre-reveal saves are stored with no score; the price appears only after that round is guessed", async () => {
  h.session = { user: { id: "u1" } };
  const cookies = pidCookie();
  await dailyGET(req("/api/daily", undefined, { cookies }));
  await attemptPOST(req("/api/daily/attempt", {}, { cookies }));
  const ids = db.state.dailySets.get(DAY)!.listingIds as string[];
  const answers = db.state.dailySets.get(DAY)!.answers as number[];

  const pre = await savedPOST(req("/api/saved", { listingId: ids[0], guess: 123_456, tier: "solid", accuracy: 80 }, { cookies }));
  expect(pre.status).toBe(200);
  expect([...db.state.saved.values()][0]).toMatchObject({ listingId: ids[0], guess: null, actualPrice: null, tier: null, accuracy: null });

  await guessPOST(req("/api/daily/guess", { round: 1, guess: 123_456 }, { cookies }));
  await savedPOST(req("/api/saved", { listingId: ids[0], guess: 123_456, tier: "solid", accuracy: 80 }, { cookies }));
  expect([...db.state.saved.values()][0]).toMatchObject({ guess: 123_456, actualPrice: answers[0] });

  // Another user who hasn't played gets no price for the same house.
  h.session = { user: { id: "u2" } };
  await savedPOST(req("/api/saved", { listingId: ids[0], guess: 1, tier: "yikes", accuracy: 0 }, { cookies: {} }));
  const u2 = [...db.state.saved.values()].find((s) => s.userId === "u2")!;
  expect(u2).toMatchObject({ guess: null, actualPrice: null });
});

it("answers are only ever read by scoring code, never by a public DTO select", async () => {
  const cookies = pidCookie();
  await dailyGET(req("/api/daily", undefined, { cookies }));
  const publicReads = db.dailySetReads.length;
  expect(db.dailySetReads.slice(0, publicReads).every((s) => !("answers" in s) && !("*" in s))).toBe(true);
  await attemptPOST(req("/api/daily/attempt", {}, { cookies }));
  // No round guessed yet: the attempt path didn't need the snapshot either.
  expect(db.dailySetReads.every((s) => !("answers" in s) && !("*" in s))).toBe(true);
});
