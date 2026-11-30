/**
 * The worker → Next internal routes (spec §8, §9.6): HMAC, replay, the flag/secret kill
 * switches, then deal / results / status behaviour against the in-memory repo + store.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeRepo, listing, type FakeRepo } from "../../../../../../test/open-house-fake";
import { INTERNAL_SECRET, signedReq, stubOpenHouseEnv } from "../../../../../../test/open-house-harness";
import { memoryStore, activeKey, type OpenHouseStore } from "@/lib/open-house/store";
import { DEFAULT_SETTINGS } from "@/lib/open-house/protocol";
import { signStaffCookie, STAFF_COOKIE } from "@/lib/flags";

const h = vi.hoisted(() => ({ deps: null as unknown }));
vi.mock("@/lib/open-house/deps", () => ({ openHouseDeps: () => h.deps }));

import { POST as dealPOST } from "../deal/route";
import { POST as resultsPOST } from "../results/route";
import { POST as statusPOST } from "../status/route";

const CODE = "K7Q4XM";
let f: FakeRepo;
let store: ReturnType<typeof memoryStore>;
let clock = Date.now();

/** Only the oh:active guards (the store also holds the replay guard's oh:sig keys). */
const activeKeys = () => new Map([...store.keys()].filter(([k]) => k.startsWith("oh:active:")));

function setDeps(o: { store?: OpenHouseStore | null } = {}) {
  h.deps = { repo: f.repo, store: o.store === undefined ? store : o.store, now: () => clock };
}

const dealBody = (over: Record<string, unknown> = {}) => ({ code: CODE, seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS, ...over });
const deal = (body: unknown = dealBody(), o: Parameters<typeof signedReq>[2] = {}) => dealPOST(signedReq("/api/internal/open-house/deal", body, { nowMs: clock, ...o }));

beforeEach(() => {
  clock = Date.now();
  stubOpenHouseEnv();
  f = fakeRepo({ users: { usr_1: "alice" } });
  f.seedOpenHouse(CODE);
  store = memoryStore(() => clock);
  setDeps();
});
afterEach(() => vi.unstubAllEnvs());

describe("internal routes: dark and kill switches", () => {
  const routes = [
    ["deal", dealPOST, "/api/internal/open-house/deal"],
    ["results", resultsPOST, "/api/internal/open-house/results"],
    ["status", statusPOST, "/api/internal/open-house/status"],
  ] as const;

  it.each(routes)("%s: 404 with FEATURE_OPEN_HOUSE unset, even correctly signed", async (_n, POST, path) => {
    stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: undefined });
    const res = await POST(signedReq(path, { code: CODE }, { nowMs: clock }));
    expect(res.status).toBe(404);
  });

  it.each(routes)("%s: 404 when OPEN_HOUSE_INTERNAL_SECRET is missing or too short (routes disabled)", async (_n, POST, path) => {
    stubOpenHouseEnv({ OPEN_HOUSE_INTERNAL_SECRET: undefined });
    expect((await POST(signedReq(path, { code: CODE }, { nowMs: clock }))).status).toBe(404);
    stubOpenHouseEnv({ OPEN_HOUSE_INTERNAL_SECRET: "short-secret" });
    expect((await POST(signedReq(path, { code: CODE }, { nowMs: clock, secret: "short-secret" }))).status).toBe(404);
  });

  it.each(routes)("%s: 503 without the store (Upstash unset)", async (_n, POST, path) => {
    setDeps({ store: null });
    expect((await POST(signedReq(path, { code: CODE }, { nowMs: clock }))).status).toBe(503);
  });

  it("FEATURE_OPEN_HOUSE=staff turns the internal routes on (the worker has no cookie)", async () => {
    stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: "staff" });
    expect((await deal()).status).toBe(200);
  });
});

describe("internal routes: HMAC", () => {
  it("missing signature or timestamp → 401", async () => {
    expect((await deal(dealBody(), { signature: null })).status).toBe(401);
    expect((await deal(dealBody(), { timestamp: null })).status).toBe(401);
  });

  it("wrong secret, tampered body, malformed signature → 401", async () => {
    expect((await deal(dealBody(), { secret: "x".repeat(40) })).status).toBe(401);
    const ts = Math.floor(clock / 1000);
    const good = signedReq("/api/internal/open-house/deal", dealBody(), { nowMs: clock });
    const sig = good.headers.get("x-oh-signature")!;
    expect((await deal(undefined, { rawBody: JSON.stringify(dealBody({ rounds: 6 })), ts, signature: sig })).status).toBe(401);
    expect((await deal(dealBody(), { signature: sig.toUpperCase() })).status).toBe(401);
    expect((await deal(dealBody(), { signature: sig.slice(0, 62) })).status).toBe(401);
    expect((await deal(dealBody(), { timestamp: "12.5" })).status).toBe(401);
  });

  it("timestamp window is ±60 s", async () => {
    clock = Math.floor(clock / 1000) * 1000; // the window is exact at whole seconds (reference semantics)
    const ts = clock / 1000;
    expect((await deal(dealBody(), { ts: ts - 60 })).status).toBe(200);
    expect((await deal(dealBody({ seq: 2 }), { ts: ts - 61 })).status).toBe(401);
    expect((await deal(dealBody({ seq: 2 }), { ts: ts + 61 })).status).toBe(401);
  });

  it("a replayed request (same signature) is refused", async () => {
    const req1 = signedReq("/api/internal/open-house/deal", dealBody(), { nowMs: clock });
    const req2 = signedReq("/api/internal/open-house/deal", dealBody(), { nowMs: clock });
    expect(req1.headers.get("x-oh-signature")).toBe(req2.headers.get("x-oh-signature"));
    expect((await dealPOST(req1)).status).toBe(200);
    const again = await dealPOST(req2);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "replayed" });
  });

  it("user cookies alone never reach the routes", async () => {
    stubOpenHouseEnv({ STAFF_FLAG_TOKEN: "s".repeat(40) });
    const staff = signStaffCookie(clock)!.value;
    const res = await deal(dealBody(), { signature: null, timestamp: null, cookie: `${STAFF_COOKIE}=${staff}; authjs.session-token=abc; gtp_pid=x.y` });
    expect(res.status).toBe(401);
  });

  it("an oversized body is refused before the signature is checked", async () => {
    const big = { ...dealBody(), pad: "x".repeat(300 * 1024) };
    expect((await deal(big)).status).toBe(413);
  });
});

describe("deal", () => {
  it("returns the worker's DealResponse shape: listings, answers and reveal (address + exact pin) aligned", async () => {
    const res = await deal();
    expect(res.status).toBe(200);
    const d = await res.json();
    expect(d.openHouseGameId).toMatch(/^ohg_/);
    expect(d.listings).toHaveLength(5);
    expect(d.answers).toHaveLength(5);
    expect(d.reveal).toHaveLength(5);
    d.listings.forEach((l: { id: string }, i: number) => {
      const src = f.listings.get(l.id)!;
      expect(d.answers[i]).toBe(src.listPrice);
      expect(d.reveal[i]).toEqual({ streetAddress: src.streetAddress, exact: { lat: src.lat, lng: src.lng } });
      // the public listing itself carries no answer fields
      expect(Object.keys(l).sort()).toEqual(["baths", "beds", "city", "homeType", "id", "lotSqft", "map", "neighborhood", "photos", "sqft", "state", "yearBuilt", "yearSold"]);
    });
    const row = f.deals.get(d.openHouseGameId)!;
    expect(row.answers).toEqual(d.answers);
    expect(row.settings).toEqual({ ...DEFAULT_SETTINGS, env: "production" });
    expect(f.openHouses.get(CODE)!.status).toBe("playing");
  });

  it("a non-production deployment (preview / local) flags its deals env: staging", async () => {
    stubOpenHouseEnv({ VERCEL_ENV: "preview" });
    const d = await (await deal()).json();
    expect(f.deals.get(d.openHouseGameId)!.settings).toEqual({ ...DEFAULT_SETTINGS, env: "staging" });
  });

  it("claims every dealt house in the store (oh:active) for this game", async () => {
    const d = await (await deal()).json();
    for (const id of d.listings.map((l: { id: string }) => l.id)) expect(activeKeys().get(activeKey(id))).toBe(d.openHouseGameId);
    expect(activeKeys().size).toBe(5);
  });

  it("a claim lasts as long as the open house can (an untimed round can't outlive it); staging claims 2 h", async () => {
    const d = await (await deal()).json();
    const id = d.listings[0].id;
    const expiresAt = f.openHouses.get(CODE)!.expiresAt.getTime();
    clock = expiresAt - 60_000; // 23 h 59 min in: still guarded (a fixed 6 h TTL would have lapsed)
    expect((await store.activeListings([id])).has(id)).toBe(true);
    clock = expiresAt + 6 * 60_000; // past the open house's life + margin
    expect((await store.activeListings([id])).has(id)).toBe(false);

    clock = Date.now();
    stubOpenHouseEnv({ VERCEL_ENV: "preview" });
    f.seedOpenHouse("STGNG2");
    const s2 = await (await deal(dealBody({ code: "STGNG2" }))).json();
    const sid = s2.listings[0].id;
    clock += 2 * 3600_000 - 1_000;
    expect((await store.activeListings([sid])).has(sid)).toBe(true);
    clock += 2_000;
    expect((await store.activeListings([sid])).has(sid)).toBe(false);
  });

  it("at most 2 houses per state", async () => {
    // 3 states only, so the 2-per-state cap is what limits the deal to 6
    f = fakeRepo({ listings: Array.from({ length: 30 }, (_, i) => listing(i, { state: ["TX", "CA", "NY"][i % 3] })) });
    f.seedOpenHouse(CODE);
    setDeps();
    const d = await (await deal(dealBody({ rounds: 10 }))).json();
    const states = d.listings.map((l: { state: string }) => l.state);
    expect(d.listings).toHaveLength(6);
    for (const s of ["TX", "CA", "NY"]) expect(states.filter((x: string) => x === s)).toHaveLength(2);
  });

  it("excludes the dailies (yesterday/today/tomorrow ET), the worker's exclusions and this open house's past houses", async () => {
    f = fakeRepo({ daily: ["lst_000", "lst_001"] });
    f.seedOpenHouse(CODE);
    setDeps();
    const first = await (await deal(dealBody({ rounds: 5, excludeListingIds: ["lst_002"] }))).json();
    const ids1: string[] = first.listings.map((l: { id: string }) => l.id);
    for (const x of ["lst_000", "lst_001", "lst_002"]) expect(ids1).not.toContain(x);
    expect(f.calls.dailyDates[0]).toHaveLength(3);
    const second = await (await deal(dealBody({ seq: 2, rounds: 5 }))).json();
    const ids2: string[] = second.listings.map((l: { id: string }) => l.id);
    expect(ids2.some((id) => ids1.includes(id))).toBe(false);
  });

  it("two open houses never hold the same live house", async () => {
    f = fakeRepo({ listings: Array.from({ length: 8 }, (_, i) => listing(i)) });
    f.seedOpenHouse(CODE);
    f.seedOpenHouse("ABCDEF");
    setDeps();
    const a = await (await deal(dealBody({ rounds: 5 }))).json();
    const b = await (await deal(dealBody({ code: "ABCDEF", rounds: 5 }))).json();
    const ia = a.listings.map((l: { id: string }) => l.id);
    const ib = b.listings.map((l: { id: string }) => l.id);
    expect(ib).toHaveLength(3);
    expect(ib.some((id: string) => ia.includes(id))).toBe(false);
  });

  it("is idempotent on (code, seq): same game, same houses, the answer snapshot", async () => {
    const a = await (await deal()).json();
    f.listings.get(a.listings[0].id)!.listPrice = 1; // the price moves after the deal
    clock += 2_000; // a retry signs with a new timestamp
    const b = await (await deal()).json();
    expect(b).toEqual(a);
    expect(f.deals.size).toBe(1);
  });

  it("concurrent first calls for one seq: one deal row, the loser returns the winner's deal and releases its claims", async () => {
    const r1 = signedReq("/api/internal/open-house/deal", dealBody(), { nowMs: clock, ts: Math.floor(clock / 1000) });
    const r2 = signedReq("/api/internal/open-house/deal", dealBody(), { nowMs: clock, ts: Math.floor(clock / 1000) - 1 });
    const [a, b] = await Promise.all([dealPOST(r1), dealPOST(r2)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const [da, db] = [await a.json(), await b.json()];
    expect(da.openHouseGameId).toBe(db.openHouseGameId);
    expect(f.deals.size).toBe(1);
    expect([...activeKeys().values()].every((v) => v === da.openHouseGameId)).toBe(true);
    expect(activeKeys().size).toBe(5);
  });

  it("errors: bad body 400, unknown code 404, expired 410, nothing left 409, completed seq 409", async () => {
    expect((await deal({ code: CODE })).status).toBe(400);
    expect((await deal(dealBody({ rounds: 21 }))).status).toBe(400);
    expect((await deal(dealBody({ settings: { ...DEFAULT_SETTINGS, extra: 1 } }))).status).toBe(400);
    expect((await deal(dealBody({ code: "ZZZZZZ" }))).status).toBe(404);
    f.seedOpenHouse("EXPRD2", { expiresAt: new Date(clock - 1) });
    expect((await deal(dealBody({ code: "EXPRD2" }))).status).toBe(410);
    f.seedOpenHouse("EXPRD3", { status: "expired" });
    expect((await deal(dealBody({ code: "EXPRD3" }))).status).toBe(410);
    const all = [...f.listings.keys()];
    expect((await deal(dealBody({ excludeListingIds: all }))).status).toBe(409);
    expect(activeKeys().size).toBe(0);
  });
});

describe("results", () => {
  async function dealt(rounds = 3) {
    return (await deal(dealBody({ rounds }))).json() as Promise<{ openHouseGameId: string; listings: { id: string }[]; answers: number[] }>;
  }
  const players = [
    { playerId: "p1", playerKey: "u:usr_1", name: "alice", signedIn: true, left: false },
    { playerId: "p2", playerKey: "a:" + "b".repeat(32), name: "Bob", signedIn: false, left: false },
    { playerId: "p3", playerKey: "a:" + "c".repeat(32), name: "Cy", signedIn: false, left: false },
    { playerId: "p4", playerKey: "u:usr_deleted", name: "gone", signedIn: true, left: true },
  ];
  function payload(d: Awaited<ReturnType<typeof dealt>>, over: Record<string, unknown> = {}) {
    const guesses: Record<string, (number | null)[]> = {
      p1: d.answers.map((a) => a), // perfect
      p2: d.answers.map((a, i) => (i === 0 ? Math.round(a * 1.5) : null)),
      p3: d.answers.map(() => null), // never guessed: no Game row
      p4: d.answers.map((a) => Math.round(a * 0.9)),
    };
    return {
      code: CODE,
      seq: 1,
      openHouseGameId: d.openHouseGameId,
      completedAt: clock,
      settings: DEFAULT_SETTINGS,
      players: players.map((p, i) => ({ ...p, total: 0, rank: i + 1, roundScores: d.answers.map(() => 0) })),
      rounds: d.listings.map((l, i) => ({
        n: i + 1,
        listingId: l.id,
        actualPrice: d.answers[i],
        // the worker's own score numbers are ignored: we recompute from the snapshot
        results: players.map((p) => ({ playerId: p.playerId, playerKey: p.playerKey, guess: guesses[p.playerId][i], score: 77, tier: null, errorPct: null, lockMs: 1000 })),
      })),
      ...over,
    };
  }
  const post = (body: unknown) => resultsPOST(signedReq("/api/internal/open-house/results", body, { nowMs: clock++ }));

  it("writes one openhouse Game per player who guessed, with recomputed Round scores, then releases the guards", async () => {
    const d = await dealt();
    const res = await post(payload(d));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, duplicate: false, games: 3 });
    const byKey = Object.fromEntries(f.games.map((g) => [g.playerKey, g]));
    expect(Object.keys(byKey).sort()).toEqual(["a:" + "b".repeat(32), "u:usr_1", "u:usr_deleted"].sort());
    expect(byKey["u:usr_1"]).toMatchObject({ userId: "usr_1", totalScore: 300, totalRounds: 3, gameType: "openhouse" });
    expect(byKey["u:usr_deleted"].userId).toBeNull(); // unknown user: kept anonymous, no FK error
    expect(byKey["a:" + "b".repeat(32)]).toMatchObject({ userId: null, totalScore: 50 });
    const bobRounds = f.rounds.filter((r) => r.gameId === byKey["a:" + "b".repeat(32)].id).sort((a, b) => a.roundNumber - b.roundNumber);
    expect(bobRounds.map((r) => [r.roundNumber, r.guess, r.score])).toEqual([[1, Math.round(d.answers[0] * 1.5), 50], [2, null, 0], [3, null, 0]]);
    const row = f.deals.get(d.openHouseGameId)!;
    expect(row.completedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(row.standings)).not.toContain("usr_1"); // no playerKeys in standings
    expect(activeKeys().size).toBe(0);
    expect(f.openHouses.get(CODE)!.status).toBe("finished");
  });

  it("is idempotent: a retry writes nothing twice", async () => {
    const d = await dealt();
    expect((await post(payload(d))).status).toBe(200);
    const again = await post(payload(d));
    expect(await again.json()).toEqual({ ok: true, duplicate: true, games: 0 });
    expect(f.games).toHaveLength(3);
  });

  it("refuses rounds that aren't this deal's houses at their prices", async () => {
    const d = await dealt();
    const p = payload(d);
    p.rounds[1].actualPrice += 1;
    expect((await post(p)).status).toBe(422);
    const q = payload(d);
    q.rounds[0].listingId = q.rounds[1].listingId;
    expect((await post(q)).status).toBe(422);
    expect(f.games).toHaveLength(0);
  });

  it("errors: unknown game 404, code/seq mismatch 409, bad body 400", async () => {
    const d = await dealt();
    expect((await post(payload(d, { openHouseGameId: "ohg_nope" }))).status).toBe(404);
    expect((await post(payload(d, { seq: 2 }))).status).toBe(409);
    expect((await post(payload(d, { code: "ABCDEF" }))).status).toBe(409);
    expect((await post({ ...payload(d), players: "x" })).status).toBe(400);
  });

  it("staging results keep the standings only: no Game rows in the shared DB", async () => {
    const d = await dealt();
    const res = await post(payload(d, { env: "staging" }));
    expect(await res.json()).toEqual({ ok: true, duplicate: false, games: 0 });
    expect(f.games).toHaveLength(0);
    expect(f.deals.get(d.openHouseGameId)!.standings).toMatchObject({ env: "staging" });
    expect(activeKeys().size).toBe(0);
  });

  it("a deal made by a preview deployment never writes Game rows, whatever the worker says", async () => {
    stubOpenHouseEnv({ VERCEL_ENV: "preview" });
    const d = await dealt();
    expect(await (await post(payload(d))).json()).toEqual({ ok: true, duplicate: false, games: 0 });
    expect(f.games).toHaveLength(0);
  });
});

describe("status", () => {
  const post = (body: unknown) => statusPOST(signedReq("/api/internal/open-house/status", body, { nowMs: clock++ }));

  it("syncs the status; expired is terminal and releases the guards of unfinished games", async () => {
    const d = await (await deal()).json();
    expect(activeKeys().size).toBe(5);
    expect((await post({ code: CODE, status: "lobby", at: clock })).status).toBe(200);
    expect(f.openHouses.get(CODE)!.status).toBe("lobby");
    expect((await post({ code: CODE, status: "expired", at: clock })).status).toBe(200);
    expect(f.openHouses.get(CODE)!.status).toBe("expired");
    expect(activeKeys().size).toBe(0);
    const later = await post({ code: CODE, status: "playing", at: clock });
    expect(await later.json()).toEqual({ ok: true, ignored: true });
    expect(f.openHouses.get(CODE)!.status).toBe("expired");
    expect(d.openHouseGameId).toBeTruthy();
  });

  it("errors: unknown code 404, bad status 400", async () => {
    expect((await post({ code: "ZZZZZZ", status: "lobby", at: clock })).status).toBe(404);
    expect((await post({ code: CODE, status: "gone", at: clock })).status).toBe(400);
  });
});

it("INTERNAL_SECRET used by these tests is long enough to be accepted", () => {
  expect(INTERNAL_SECRET.length).toBeGreaterThanOrEqual(32);
});
