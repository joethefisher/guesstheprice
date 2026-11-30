/**
 * POST /api/daily/attempt + POST /api/daily/guess, end to end against the
 * in-memory Prisma fake (test/daily-fake-db.ts). Spec daily-7 §3, §4.4, §6, §7.6.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { createFakeDb, seedListings, type FakeDb } from "../../../../../test/daily-fake-db";
import {
  DAY, DATE_ET, SECRETS, T, pidCookie, req, setCookie, setNow, staffCookie, stubSevenEnv,
} from "../../../../../test/daily-harness";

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

import { POST as attemptPOST } from "../attempt/route";
import { POST as guessPOST } from "../guess/route";
import { GET as dailyGET } from "../route";
import { PID_COOKIE, verifyPidCookie } from "@/lib/identity";
import { __resetGuardCacheForTests } from "@/lib/daily/guard";

let db: FakeDb;
const A = pidCookie("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const B = pidCookie("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");

beforeEach(() => {
  db = createFakeDb({ listings: seedListings() });
  h.db = db;
  h.session = null;
  stubSevenEnv();
  setNow(T.NOON);
  __resetGuardCacheForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const games = () => [...db.state.games.values()];
const rounds = () => [...db.state.rounds.values()];
const answersOf = (n = DAY) => db.state.dailySets.get(n)!.answers as number[];

async function attempt(cookies: Record<string, string> = A, body: unknown = {}, headers: Record<string, string> = {}) {
  const res = await attemptPOST(req("/api/daily/attempt", body, { cookies, headers }));
  return { res, status: res.status, json: await res.json() };
}
async function guess(round: number, value: number, cookies: Record<string, string> = A, extra: Record<string, unknown> = {}) {
  const res = await guessPOST(req("/api/daily/guess", { round, guess: value, ...extra }, { cookies }));
  return { res, status: res.status, json: await res.json() };
}
/** Plays rounds from..to with exact guesses unless `values` given. */
async function play(from: number, to: number, cookies = A, extra: Record<string, unknown> = {}, n = DAY) {
  const out = [];
  for (let k = from; k <= to; k++) out.push(await guess(k, answersOf(n)[k - 1], cookies, extra));
  return out;
}

describe("POST /api/daily/attempt", () => {
  it("mints a signed gtp_pid on first use and creates exactly one attempt", async () => {
    const { res, status, json } = await attempt({});
    expect(status).toBe(200);
    const cookie = setCookie(res, PID_COOKIE);
    expect(cookie).not.toBeNull();
    const pid = verifyPidCookie(cookie, SECRETS.AUTH_SECRET);
    expect(pid).toMatch(/^[0-9a-f]{32}$/);
    expect(json).toMatchObject({ dailyNumber: DAY, dateET: DATE_ET, preview: false, roundsDone: 0, completed: false, totalScore: null, revealed: [] });
    expect(games()).toHaveLength(1);
    expect(games()[0]).toMatchObject({ gameType: "daily", dailyNumber: DAY, playerKey: `a:${pid}`, userId: null, counted: true, totalRounds: 7 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is idempotent: the same cookie resumes the same attempt and no cookie is re-set", async () => {
    const first = await attempt(A);
    const second = await attempt(A);
    expect(second.json.attemptId).toBe(first.json.attemptId);
    expect(setCookie(second.res, PID_COOKIE)).toBeNull();
    expect(games()).toHaveLength(1);
  });

  it("concurrent starts by one player create one attempt (unique (dailyNumber, playerKey))", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => attempt(A)));
    expect(new Set(results.map((r) => r.json.attemptId)).size).toBe(1);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(games()).toHaveLength(1);
  });

  it("rejects a forged or unsigned pid and re-issues a fresh one", async () => {
    for (const forged of ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.forged", "not-a-pid"]) {
      const { res } = await attempt({ [PID_COOKIE]: forged });
      const issued = setCookie(res, PID_COOKIE);
      const pid = verifyPidCookie(issued, SECRETS.AUTH_SECRET);
      expect(pid, forged).not.toBeNull();
      expect(pid, forged).not.toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    }
    expect(games().some((g) => g.playerKey === "a:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(false);
  });

  it("keys signed-in players by session user; identity in the body is ignored", async () => {
    h.session = { user: { id: "u1" } };
    const { res, status } = await attempt({}, { playerKey: "u:someone-else", userId: "someone-else", pid: "x" });
    expect(status).toBe(200);
    expect(setCookie(res, PID_COOKIE)).toBeNull();
    expect(games()[0]).toMatchObject({ playerKey: "u:u1", userId: "u1" });
  });

  it("404 not_available before DAILY7_START_NUMBER: no cookie, no writes", async () => {
    vi.stubEnv("DAILY7_START_NUMBER", "300");
    const { res, status, json } = await attempt({});
    expect(status).toBe(404);
    expect(json).toEqual({ error: "not_available" });
    expect(setCookie(res, PID_COOKIE)).toBeNull();
    expect(db.touched).toEqual([]);
  });

  it("503 without DAILY_SEED_SECRET: never falls back to a public hash", async () => {
    vi.stubEnv("DAILY_SEED_SECRET", undefined as unknown as string);
    const { status, json } = await attempt({});
    expect(status).toBe(503);
    expect(json).toEqual({ error: "daily unavailable" });
    expect(db.state.dailySets.size).toBe(0);
    expect(games()).toHaveLength(0);
  });

  it("fails closed without AUTH_SECRET: 500 and no attempt for a cookie the browser never gets", async () => {
    vi.stubEnv("AUTH_SECRET", undefined as unknown as string);
    const { status } = await attempt({});
    expect(status).toBe(500);
    expect(games()).toHaveLength(0);
  });

  it("400 for malformed JSON or a bad dailyNumber", async () => {
    const bad = await attemptPOST(req("/api/daily/attempt", "{nope", { cookies: A }));
    expect(bad.status).toBe(400);
    expect((await attempt(A, { dailyNumber: -1 })).status).toBe(400);
    expect((await attempt(A, { dailyNumber: "212" })).status).toBe(400);
  });

  it("410 day_over for an earlier day; 404 for a future one", async () => {
    expect((await attempt(A, { dailyNumber: DAY - 2 })).json).toEqual({ error: "day_over" });
    expect((await attempt(A, { dailyNumber: DAY + 1 })).status).toBe(404);
  });

  it("stores ipHash = sha256(ip|dailyNumber|IP_HASH_SALT) only when the salt is set", async () => {
    await attempt(A, {}, { "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
    const expected = createHash("sha256").update(`203.0.113.9|${DAY}|${SECRETS.IP_HASH_SALT}`).digest("hex");
    expect(games()[0].ipHash).toBe(expected);

    vi.stubEnv("IP_HASH_SALT", undefined as unknown as string);
    await attempt(B, {}, { "x-forwarded-for": "203.0.113.9" });
    expect(games()[1].ipHash).toBeNull();

    vi.stubEnv("IP_HASH_SALT", SECRETS.IP_HASH_SALT);
    await attempt(pidCookie("cccccccccccccccccccccccccccccccc"), {}); // no forwarded IP: unknown
    expect(games()[2].ipHash).toBeNull();
  });

  it("counted=false for staff, the e2e header, and the preview set", async () => {
    await attempt({ ...A, ...staffCookie() });
    await attempt(B, {}, { "x-gtp-test": SECRETS.E2E_SECRET });
    await attempt(pidCookie("cccccccccccccccccccccccccccccccc"), {}, { "x-gtp-test": "wrong" });
    expect(games().map((g) => [g.counted, g.excludeReason])).toEqual([
      [false, "staff"],
      [false, "test"],
      [true, null],
    ]);
  });

  it("signing in adopts this browser's anonymous attempt, progress intact", async () => {
    const anon = await attempt(A);
    await play(1, 2);
    h.session = { user: { id: "u1" } };
    const signedIn = await attempt(A);
    expect(signedIn.json.attemptId).toBe(anon.json.attemptId);
    expect(signedIn.json.roundsDone).toBe(2);
    expect(signedIn.json.revealed.map((r: { round: number }) => r.round)).toEqual([1, 2]);
    expect(games()).toHaveLength(1);
    expect(games()[0]).toMatchObject({ playerKey: "u:u1", userId: "u1" });
    // and the user can keep playing it
    expect((await guess(3, answersOf()[2], {})).status).toBe(200);
  });

  it("if the user already has an attempt, the browser's anonymous one becomes dup_after_claim", async () => {
    h.session = { user: { id: "u1" } };
    await attempt({});
    h.session = null;
    await attempt(A); // signed out, same browser: a separate anonymous attempt
    expect(games().find((g) => g.playerKey?.toString().startsWith("a:"))).toMatchObject({ counted: true });
    h.session = { user: { id: "u1" } };
    await attempt(A);
    const anonGame = games().find((g) => String(g.playerKey).startsWith("a:"))!;
    expect(anonGame).toMatchObject({ counted: false, excludeReason: "dup_after_claim" });
    expect(games().find((g) => g.playerKey === "u:u1")).toMatchObject({ counted: true });
  });

  it("adopting an already completed anonymous attempt credits the user's streak", async () => {
    db.state.udp.set("u1", {
      userId: "u1", lastPlayedDateET: "2026-12-06", lastResult: null, currentStreak: 4, bestStreak: 4,
      played: 10, history: [], distribution: {},
    });
    await attempt(A);
    await play(1, 7);
    h.session = { user: { id: "u1" } };
    await attempt(A);
    expect(db.state.udp.get("u1")).toMatchObject({ lastPlayedDateET: DATE_ET, currentStreak: 5, played: 11 });
  });

  it("yesterday inside the grace is resume-only; after the grace it's over", async () => {
    await attempt(A);
    setNow(T.GRACE);
    const resumed = await attempt(A, { dailyNumber: DAY });
    expect(resumed.status).toBe(200);
    expect(resumed.json.dailyNumber).toBe(DAY);
    expect((await attempt(B, { dailyNumber: DAY })).json).toEqual({ error: "day_over" });
    setNow(T.AFTER_GRACE);
    expect((await attempt(A, { dailyNumber: DAY })).json).toEqual({ error: "day_over" });
  });
});

describe("POST /api/daily/guess", () => {
  beforeEach(async () => {
    await attempt(A);
  });

  it("scores against the frozen snapshot, not the live listPrice", async () => {
    const id = db.state.dailySets.get(DAY)!.listingIds as string[];
    const snap = answersOf()[0];
    db.state.listings.get(id[0])!.listPrice = snap * 3; // mid-day backfill
    const { status, json } = await guess(1, snap);
    expect(status).toBe(200);
    expect(json).toMatchObject({ round: 1, listingId: id[0], guess: snap, actualPrice: snap, score: 100, tier: "expert", errorPct: 0 });
    expect(json.streetAddress).toBe(db.state.listings.get(id[0])!.streetAddress);
    expect(json.exact).toEqual({ lat: expect.any(Number), lng: expect.any(Number) });
  });

  it("409 out_of_order with the expected round; nothing written", async () => {
    const { status, json } = await guess(3, 500_000);
    expect(status).toBe(409);
    expect(json).toEqual({ error: "out_of_order", expectedRound: 1 });
    expect(rounds()).toHaveLength(0);
  });

  it("409 already_guessed on a second guess for a round; the first guess stands", async () => {
    await guess(1, 600_000);
    const again = await guess(1, answersOf()[0]);
    expect(again.status).toBe(409);
    expect(again.json).toEqual({ error: "already_guessed" });
    expect(rounds()).toHaveLength(1);
    expect(rounds()[0].guess).toBe(600_000);
  });

  it("a concurrent double submit of one round: exactly one wins", async () => {
    const both = await Promise.all([guess(1, 600_000), guess(1, 700_000)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rounds()).toHaveLength(1);
  });

  it("404 no_attempt without an attempt or without any identity", async () => {
    expect((await guess(1, 500_000, B)).json).toEqual({ error: "no_attempt" });
    expect((await guess(1, 500_000, {})).json).toEqual({ error: "no_attempt" });
  });

  it("ignores identity in the body: another player can't guess on A's attempt", async () => {
    const r = await guess(1, 500_000, B, { playerKey: "a:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pid: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    expect(r.status).toBe(404);
    expect(rounds()).toHaveLength(0);
  });

  it("400 on invalid round or guess", async () => {
    for (const body of [{ round: 0, guess: 1 }, { round: 8, guess: 1 }, { round: 1, guess: 0 }, { round: 1, guess: 1.5 }, { round: 1, guess: 2_000_000_000 }, { round: "1", guess: 1 }]) {
      const res = await guessPOST(req("/api/daily/guess", body, { cookies: A }));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(rounds()).toHaveLength(0);
  });

  it("round 7 completes: total = sum of raw round scores (no combo), avg accuracy, counted", async () => {
    const a = answersOf();
    // Rounds 1-3 exact (combo would multiply), 4-7 at +20% (score 80 each).
    const guesses = a.map((x, i) => (i < 3 ? x : Math.round(x * 1.2)));
    let last;
    for (let k = 1; k <= 7; k++) last = await guess(k, guesses[k - 1]);
    expect(last!.status).toBe(200);
    expect(last!.json).toMatchObject({
      round: 7, completed: true, totalScore: 3 * 100 + 4 * 80, avgAccuracy: Math.round(620 / 7),
      percentileAtFinish: null, progress: null,
    });
    const g = games()[0];
    expect(g).toMatchObject({ totalScore: 620, counted: true, excludeReason: null, bestRoundScore: 100, worstRoundScore: 80 });
    expect(g.completedAt).toBeInstanceOf(Date);
    expect((await guess(7, 1)).json).toEqual({ error: "already_guessed" });
    const resumed = await attempt(A);
    expect(resumed.json).toMatchObject({ completed: true, roundsDone: 7, totalScore: 620 });
  });

  it("410 day_over after midnight ET + 15 min; inside the grace the guess still lands", async () => {
    await play(1, 6);
    setNow(T.AFTER_GRACE);
    expect((await guess(7, answersOf()[6], A, { dailyNumber: DAY })).json).toEqual({ error: "day_over" });
    setNow(T.GRACE);
    const ok = await guess(7, answersOf()[6], A, { dailyNumber: DAY });
    expect(ok.status).toBe(200);
    expect(ok.json.completed).toBe(true);
  });
});

describe("completion: server-side streak (signed in)", () => {
  const udp = (over: Record<string, unknown> = {}) => ({
    userId: "u1", lastPlayedDateET: null, lastResult: null, currentStreak: 0, bestStreak: 0,
    played: 0, history: [], distribution: {}, ...over,
  });
  beforeEach(async () => {
    h.session = { user: { id: "u1" } };
    await attempt({});
  });

  it("continues from yesterday (legacy v1 lastResult carries straight across the cutover)", async () => {
    db.state.udp.set("u1", udp({
      lastPlayedDateET: "2026-12-06", currentStreak: 6, bestStreak: 9, played: 41,
      lastResult: { listingId: "x", guess: 1, actual: 1, accuracy: 88, dailyNumber: 211 },
      distribution: { "90+": 12, "80": 10 },
    }));
    const done = (await play(1, 7, {})).at(-1)!;
    expect(done.json.progress).toEqual({ outcome: "continued", currentStreak: 7, bestStreak: 9, played: 42, lastPlayedDateET: DATE_ET });
    const row = db.state.udp.get("u1")!;
    expect(row).toMatchObject({ currentStreak: 7, played: 42, lastPlayedDateET: DATE_ET });
    expect(row.lastResult).toMatchObject({ v: 2, dailyNumber: DAY, dateET: DATE_ET, totalScore: 700, avgAccuracy: 100, streakBefore: { lastPlayedDateET: "2026-12-06", currentStreak: 6 } });
    expect((row.lastResult as { rounds: unknown[] }).rounds).toHaveLength(7);
    expect((row.history as unknown[]).length).toBe(35);
    expect((row.history as unknown[]).at(-1)).toBe(100);
    expect(row.distribution).toMatchObject({ "90+": 13, "80": 10 });
  });

  it("first play → streak 1", async () => {
    expect((await play(1, 7, {})).at(-1)!.json.progress).toMatchObject({ outcome: "first_play", currentStreak: 1, played: 1 });
  });

  it("a gap resets the streak to 1 and keeps the best", async () => {
    db.state.udp.set("u1", udp({ lastPlayedDateET: "2026-12-01", currentStreak: 5, bestStreak: 5, played: 5 }));
    expect((await play(1, 7, {})).at(-1)!.json.progress).toMatchObject({ outcome: "gap_reset", currentStreak: 1, bestStreak: 5, played: 6 });
  });

  it("a day already recorded (e.g. imported) is not counted twice", async () => {
    db.state.udp.set("u1", udp({ lastPlayedDateET: DATE_ET, currentStreak: 3, bestStreak: 3, played: 9 }));
    expect((await play(1, 7, {})).at(-1)!.json.progress).toMatchObject({ outcome: "already_played", currentStreak: 3, played: 9 });
  });

  it("a finish inside the grace is credited to the set's day", async () => {
    db.state.udp.set("u1", udp({ lastPlayedDateET: "2026-12-06", currentStreak: 2, bestStreak: 2, played: 2 }));
    await play(1, 6, {});
    setNow(T.GRACE);
    const done = await guess(7, answersOf()[6], {}, { dailyNumber: DAY });
    expect(done.json.progress).toMatchObject({ outcome: "continued", currentStreak: 3, lastPlayedDateET: DATE_ET });
  });

  it("out of order (D+1 finished first, then D in the grace): no rewind, streak rebuilt in calendar order", async () => {
    db.state.udp.set("u1", udp({ lastPlayedDateET: "2026-12-06", currentStreak: 3, bestStreak: 3, played: 3 }));
    await play(1, 6, {}); // day D = 2026-12-07, one round left
    setNow(T.GRACE); // 00:10 ET on D+1
    expect((await attempt({})).json.dailyNumber).toBe(DAY + 1);
    const next = (await play(1, 7, {}, {}, DAY + 1)).at(-1)!;
    // Credited first: D+1 looks like a gap after D-1.
    expect(next.json.progress).toMatchObject({ outcome: "gap_reset", currentStreak: 1, lastPlayedDateET: "2026-12-08" });
    const late = await guess(7, answersOf()[6], {}, { dailyNumber: DAY });
    expect(late.json.progress).toEqual({ outcome: "late_credit", currentStreak: 5, bestStreak: 5, played: 5, lastPlayedDateET: "2026-12-08" });
    const row = db.state.udp.get("u1")!;
    expect(row.lastPlayedDateET).toBe("2026-12-08"); // never rewound to D
    expect((row.lastResult as { dailyNumber: number }).dailyNumber).toBe(DAY + 1);
  });

  it("the staff preview set is never counted and never touches the streak", async () => {
    db.state.udp.set("u1", udp({ lastPlayedDateET: "2026-12-06", currentStreak: 2, bestStreak: 2, played: 2 }));
    const cookies = staffCookie();
    const daily = await dailyGET(req("/api/daily?preview=1", undefined, { cookies }));
    const set = await daily.json();
    expect(set).toMatchObject({ dailyNumber: 1_000_000 + DAY, preview: true, mode: "seven" });
    const started = await attempt(cookies, { preview: true });
    expect(started.json).toMatchObject({ dailyNumber: 1_000_000 + DAY, preview: true });
    const done = (await play(1, 7, cookies, { preview: true }, 1_000_000 + DAY)).at(-1)!;
    expect(done.json).toMatchObject({ completed: true, totalScore: 700, progress: null });
    const g = games().find((x) => x.dailyNumber === 1_000_000 + DAY)!;
    expect(g).toMatchObject({ counted: false, excludeReason: "staff" });
    expect(db.state.udp.get("u1")).toMatchObject({ currentStreak: 2, played: 2 });
  });
});

describe("staff preview access", () => {
  it("403 staff_only without the staff cookie; 409 set_not_ready before /api/daily?preview=1", async () => {
    expect((await attempt(A, { preview: true })).json).toEqual({ error: "staff_only" });
    expect((await attempt(A, { dailyNumber: 1_000_000 + DAY })).json).toEqual({ error: "staff_only" });
    expect((await guess(1, 1, A, { preview: true })).json).toEqual({ error: "staff_only" });
    expect((await attempt({ ...A, ...staffCookie() }, { preview: true })).json).toEqual({ error: "set_not_ready" });
  });

  it("the preview works with DAILY7_START_NUMBER unset (staff only), live days stay dark", async () => {
    vi.stubEnv("DAILY7_START_NUMBER", undefined as unknown as string);
    const cookies = { ...A, ...staffCookie() };
    expect((await attempt(cookies)).json).toEqual({ error: "not_available" });
    await dailyGET(req("/api/daily?preview=1", undefined, { cookies }));
    expect((await attempt(cookies, { preview: true })).status).toBe(200);
  });
});

describe("anti-abuse: one counted score per player per day", () => {
  const ip = { "x-forwarded-for": "198.51.100.7" };
  async function completeAnon(pidHex: string) {
    const cookies = pidCookie(pidHex.repeat(32).slice(0, 32));
    await attempt(cookies, {}, ip);
    await play(1, 7, cookies);
  }

  it("the 4th anonymous completion from one ipHash is counted=false ip_cap; signed-in is exempt", async () => {
    for (const p of ["1", "2", "3", "4"]) await completeAnon(p);
    h.session = { user: { id: "u9" } };
    await attempt({}, {}, ip);
    await play(1, 7, {});
    const byKey: Record<string, [unknown, unknown]> = Object.fromEntries(
      games().map((g) => [String(g.playerKey), [g.counted, g.excludeReason] as [unknown, unknown]]),
    );
    expect(Object.values(byKey).filter(([c]) => c === true)).toHaveLength(4); // 3 anon + the user
    expect(byKey[`a:${"4".repeat(32)}`]).toEqual([false, "ip_cap"]);
    expect(byKey["u:u9"]).toEqual([true, null]);
  });

  it("the cap is off without IP_HASH_SALT (no ipHash stored)", async () => {
    vi.stubEnv("IP_HASH_SALT", undefined as unknown as string);
    for (const p of ["1", "2", "3", "4", "5"]) await completeAnon(p);
    expect(games().every((g) => g.counted === true && g.ipHash === null)).toBe(true);
  });

  it("the completion response never says whether the attempt was counted", async () => {
    for (const p of ["1", "2", "3"]) await completeAnon(p);
    const cookies = pidCookie("4".repeat(32));
    await attempt(cookies, {}, ip);
    const done = (await play(1, 7, cookies)).at(-1)!;
    expect(Object.keys(done.json)).not.toContain("counted");
    expect(Object.keys(done.json)).not.toContain("excludeReason");
  });
});
