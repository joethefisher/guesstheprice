/**
 * Review finding 2: one ticket-holder reconnecting at the full per-IP allowance (30 a minute)
 * used to cost ~6 units a reconnect (2 requests + a state row and an alarm row on each connect
 * and each drop) = 180 units/min, tripping staging's 5,000-unit HARD fuse for everyone in ~28 min.
 *
 * Here the whole path runs together for a full UTC day: the router (in-isolate rate limiters,
 * ticket check, fuse batch, per-IP daily share) → the Durable Object shell (fake ctx) → the fuse
 * object (FuseCounter), with the staging configuration. Expected:
 *   - a close-and-reconnect writes its drop and its reconnect, one state row each (the presence
 *     invariant, shell.ts persist(), review 3), no alarm row; ~5.2 units with its 2 requests and
 *     the fuses' own flushes (review 2's "write nothing" was ~2.5, and left stale drops behind),
 *   - the address is cut off at its daily share (20 % of the budget), at the edge, and its bucket
 *     never runs past the cap,
 *   - the fuse stays far below its soft level, and a new player still gets in at 23:59.
 */
import { describe, expect, it } from "vitest";
import { FakeCtx, FakeWs, fixtureDealer } from "../helpers";
import { FixedWindowLimiter, ipBucket, ipDailyCap, ipKey, route, type RouterEnv } from "../../src/router";
import { NEW_HOUSE_RESERVE, OpenHouseShell } from "../../src/shell";
import { FuseClient, FuseCounter, NEW_GAME_SHARE, utcDay, type FuseStubNs } from "../../src/fuse";
import { KillSwitch } from "../../src/killswitch";
import { CODE_ALPHABET } from "../../src/codes";
import { CLOSE } from "../../src/protocol";
import { signTicket } from "../../src/ticket";
import { refusalResponse } from "../../src/refusal";
import type { Player } from "../../src/ticket";

const SECRET = "churn-test-secret";
const DAY = Date.UTC(2026, 10, 29, 0, 0, 0);
const BUDGET = 5_000; // staging (wrangler.toml)
const ORIGIN = "https://pricetag-9gjyeu5sn-foralice.vercel.app";

function world() {
  const clock = { now: DAY };
  const store = new Map<string, unknown>();
  const counter = new FuseCounter({ get: async <T,>(k: string) => store.get(k) as T | undefined, put: async (k, v) => void store.set(k, v) });
  const ns: FuseStubNs = { idFromName: () => "global", get: () => ({ fetch: (r) => counter.fetch(r, clock.now) }) };
  const env: RouterEnv = {
    OPEN_HOUSE: { idFromName: (n) => n, get: () => ({ fetch: (req) => doFetch(req) }) },
    FUSE: ns,
    BUILD: "staging",
    ALLOWED_ORIGINS: "https://pricetag-*-foralice.vercel.app",
    OPEN_HOUSE_TOKEN_SECRET: SECRET,
    ACCEPT_NEW_GAMES: "1",
    FUSE_DAILY_BUDGET: String(BUDGET),
    RL_REQ_PER_MIN: "60",
    RL_JOIN_PER_MIN: "30",
    RL_SOCKET_GLOBAL_PER_MIN: "600",
  };
  const cap = ipDailyCap(env);
  // the Durable Object side, with its own fuse batch (index.ts doFuse: 10 units / 5 s)
  const ctx = new FakeCtx();
  const doFuse = new FuseClient(10, 5_000);
  const flushes: Promise<unknown>[] = [];
  let ids = 0;
  const shell = new OpenHouseShell(ctx, {
    now: () => clock.now,
    id: () => `id${++ids}`,
    dealer: fixtureDealer(),
    persistResults: false,
    env: "staging",
    count: (n, ipb) => {
      doFuse.count(n, ipb);
      flushes.push(doFuse.tripped(ns, BUDGET, clock.now, 1, cap));
    },
    reserve: (n, ipb) => doFuse.reserve(n, ipb),
    hardTripped: () => doFuse.tripped(ns, BUDGET, clock.now, 1, cap),
    ipOver: (ipb) => doFuse.ipOver(ipb, cap, clock.now),
  });
  const sockets: FakeWs[] = [];
  async function doFetch(req: Request): Promise<Response> {
    const ws = new FakeWs();
    // as index.ts: a refusal is a plain answer (the router closes the client's socket itself)
    const refused = await shell.connect(ws, JSON.parse(req.headers.get("x-oh-player")!) as Player, req.headers.get("x-oh-accept-new") === "1", req.headers.get("x-oh-ipb") ?? undefined);
    if (refused) return refusalResponse(refused);
    sockets.push(ws);
    return new Response(null, { status: 200, headers: { "x-ws": String(sockets.length - 1) } });
  }
  const deps = {
    now: () => clock.now,
    refuseWs: (code: number, reason: string) => new Response(null, { status: 299, headers: { "x-close": String(code), "x-reason": reason } }),
    fuse: new FuseClient(),
    kill: new KillSwitch(),
    limiter: new FixedWindowLimiter(),
  };
  const ticket = (pk: string, name: string, host = false) => {
    const now = Math.floor(clock.now / 1000);
    return signTicket({ v: 1, code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host: host || undefined, iat: now, exp: now + 600 }, SECRET);
  };
  /** one socket open through the router; the socket when admitted */
  const open = async (token: string, ip: string): Promise<{ ws: FakeWs | null; close: string | null; reason: string | null }> => {
    const r = await route(new Request(`https://gtp-live-staging.kai-lab.workers.dev/parties/open-house/K7Q4XM?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket", origin: ORIGIN, "cf-connecting-ip": ip } }), env, deps);
    await Promise.all(flushes.splice(0));
    const i = r.headers.get("x-ws");
    return { ws: i === null ? null : sockets[Number(i)], close: r.headers.get("x-close"), reason: r.headers.get("x-reason") };
  };
  /** move the clock; fire the alarm when due; the edge answers the idle players' heartbeats */
  const tick = async (ms: number, alive: FakeWs[]) => {
    const until = clock.now + ms;
    for (let i = 0; i < 20; i++) {
      const at = ctx.storage.alarm;
      if (at === null || at > until) break;
      clock.now = Math.max(clock.now, at);
      for (const w of alive) w.hb = clock.now;
      await shell.alarm();
      await Promise.all(flushes.splice(0));
    }
    clock.now = until;
    for (const w of alive) w.hb = clock.now;
  };
  const fuseTotal = async () => counter.add(0, clock.now);
  /** the units the fuse row holds for this address's bucket (flushed so far) */
  const ipUnits = async (ip: string) => {
    await counter.add(0, clock.now);
    const row = store.get("count") as { ip?: Record<string, number> } | undefined;
    return row?.ip?.[await ipBucket(SECRET, utcDay(clock.now), ipKey(ip))] ?? 0;
  };
  return { clock, ctx, shell, cap, open, tick, ticket, fuseTotal, ipUnits, flushes };
}

describe("one address churning sockets all day can't trip the fuse (review finding 2)", () => {
  it("30 reconnects/min for 24 h: one row per drop and per reconnect, cut off at its daily share, fuse never trips", async () => {
    const w = world();
    expect(w.cap).toBe(1_000); // 20 % of 5,000
    const host = (await w.open(await w.ticket("u:host", "Avery", true), "203.0.113.1")).ws!;
    const guest = (await w.open(await w.ticket("a:guest", "Blake"), "203.0.113.2")).ws!;
    expect(host.last("welcome")).toBeDefined();
    expect(guest.last("welcome")).toBeDefined();
    const alive = [host, guest];

    const CHURNER = "198.51.100.66";
    let token = await w.ticket("a:churn", "Casey");
    let tokenAt = w.clock.now;
    let admitted = 0;
    let refused = 0;
    let cutAt: number | null = null;
    const reasons = new Set<string>();
    // measured over minutes 1-6, before the address reaches its share (~8 min in)
    let rowsAtMinute1 = 0;
    let rowsAtMinute6 = 0;
    let admittedAtMinute1 = 0;
    let admittedAtMinute6 = 0;
    let fuseAtMinute1 = 0;
    let fuseAtMinute6 = 0;
    const end = DAY + 24 * 3600_000 - 60_000;
    for (let step = 0; w.clock.now < end; step++) {
      if (w.clock.now - tokenAt >= 5 * 60_000) {
        token = await w.ticket("a:churn", "Casey"); // a fresh ticket every 5 min (P1's ticket route)
        tokenAt = w.clock.now;
      }
      const r = await w.open(token, CHURNER);
      if (r.ws) {
        admitted++;
        expect(r.ws.last("welcome")).toBeDefined();
        await w.tick(1_000, alive);
        await w.shell.close(r.ws); // the client drops it again
        r.ws.drop();
        await w.tick(1_000, alive);
      } else {
        refused++;
        reasons.add(`${r.close} ${r.reason}`);
        cutAt ??= w.clock.now;
        await w.tick(2_000, alive);
      }
      const minute = (w.clock.now - DAY) / 60_000;
      if (minute === 1) [rowsAtMinute1, admittedAtMinute1, fuseAtMinute1] = [w.ctx.storage.rowsWritten, admitted, await w.fuseTotal()];
      if (minute === 6) [rowsAtMinute6, admittedAtMinute6, fuseAtMinute6] = [w.ctx.storage.rowsWritten, admitted, await w.fuseTotal()];
    }
    const total = await w.fuseTotal();
    const churnerUnits = await w.ipUnits(CHURNER);
    const perReconnect = (fuseAtMinute6 - fuseAtMinute1) / (admittedAtMinute6 - admittedAtMinute1);
    const rowsPerMin = (rowsAtMinute6 - rowsAtMinute1) / 5;
    console.log(
      JSON.stringify({ admitted, refused, cutAtMin: cutAt && (cutAt - DAY) / 60_000, reasons: [...reasons], churnerUnits, ipCap: w.cap, fuseTotal: total, budget: BUDGET, unitsPerReconnect: +perReconnect.toFixed(2), doRowsPerMinWhileChurning: rowsPerMin }),
    );

    // a reconnect costs its two requests, its drop row and its reconnect row (4), plus the fuses'
    // own flushes (each a DO request + a row; the DO side flushes every 10 units / 5 s): ~5.2. The
    // alarm moves at most a few times per 60 s lobby-prune window (fires early, set again).
    expect(admittedAtMinute6 - admittedAtMinute1).toBe(150);
    expect(perReconnect).toBeLessThan(5.5);
    expect(rowsPerMin).toBeGreaterThanOrEqual(60); // 30 drops + 30 reconnects a minute
    expect(rowsPerMin).toBeLessThanOrEqual(63);
    // cut off at its daily share, at the edge, with a readable close code; its bucket stops at the cap
    expect(admitted).toBeGreaterThan(200);
    expect(admitted).toBeLessThan(260);
    expect([...reasons]).toEqual([`${CLOSE.rateLimited} daily limit`]);
    expect(cutAt! - DAY).toBeLessThan(10 * 60_000);
    expect(churnerUnits).toBeGreaterThanOrEqual(w.cap * 0.95);
    expect(churnerUnits).toBeLessThanOrEqual(w.cap + 15); // + at most one unflushed batch
    // the fuse: the address's share plus the fuses' own flush overhead, far below the soft level
    expect(total).toBeLessThan(BUDGET * 0.3);
    expect(total).toBeLessThan(BUDGET * NEW_GAME_SHARE);
    // and at 23:59 someone else still gets in, to the same open house
    const late = await w.open(await w.ticket("a:late", "Drew"), "203.0.113.50");
    expect(late.ws?.last("welcome")).toBeDefined();
    expect(late.ws?.closedWith).toBeNull();
  }, 120_000);
});

/**
 * Review 4, finding 2: one address opening a NEW open house on every connect. Each house's alarms
 * (its lobby-prune wake 60 s after the drop, its idle-expiry wake 2 h later) are billed after the
 * address has already been cut off, and used to be charged to no address: one address cost the
 * day 2,608 units for a bucket of 1,008, and two addresses tripped the HARD fuse at 2 h 06.
 * Now a house's alarm-path units are charged to its creator's bucket, and NEW_HOUSE_RESERVE of
 * them is reserved on that bucket the moment the house is created (shell.ts).
 */
const codeOf = (i: number) => {
  let s = "";
  for (let k = 0; k < 6; k++) {
    s = CODE_ALPHABET[i % 31] + s;
    i = Math.floor(i / 31);
  }
  return s;
};

function manyHouses() {
  const clock = { now: DAY };
  const store = new Map<string, unknown>();
  const counter = new FuseCounter({ get: async <T,>(k: string) => store.get(k) as T | undefined, put: async (k, v) => void store.set(k, v) });
  const ns: FuseStubNs = { idFromName: () => "global", get: () => ({ fetch: (r) => counter.fetch(r, clock.now) }) };
  const houses = new Map<string, { ctx: FakeCtx; shell: OpenHouseShell }>();
  const doFuse = new FuseClient(10, 5_000);
  const flushes: Promise<unknown>[] = [];
  let ids = 0;
  const tally = { unattributed: 0, alarmPath: 0 };
  let inAlarm = false;
  const env: RouterEnv = {
    OPEN_HOUSE: { idFromName: (n) => n, get: (id) => ({ fetch: (req) => doFetch(id as string, req) }) },
    FUSE: ns,
    BUILD: "staging",
    ALLOWED_ORIGINS: "https://pricetag-*-foralice.vercel.app",
    OPEN_HOUSE_TOKEN_SECRET: SECRET,
    ACCEPT_NEW_GAMES: "1",
    FUSE_DAILY_BUDGET: String(BUDGET),
    RL_REQ_PER_MIN: "60",
    RL_JOIN_PER_MIN: "30",
    RL_SOCKET_GLOBAL_PER_MIN: "600",
  };
  const cap = ipDailyCap(env);
  const house = (code: string) => {
    let l = houses.get(code);
    if (!l) {
      const ctx = new FakeCtx();
      const shell = new OpenHouseShell(ctx, {
        now: () => clock.now,
        id: () => `id${++ids}`,
        dealer: fixtureDealer(),
        persistResults: false,
        env: "staging",
        count: (n, ipb) => {
          if (!ipb) tally.unattributed += n;
          if (inAlarm) tally.alarmPath += n;
          doFuse.count(n, ipb);
          flushes.push(doFuse.tripped(ns, BUDGET, clock.now, 1, cap));
        },
        reserve: (n, ipb) => doFuse.reserve(n, ipb),
        hardTripped: () => doFuse.tripped(ns, BUDGET, clock.now, 1, cap),
        ipOver: (ipb) => doFuse.ipOver(ipb, cap, clock.now),
      });
      l = { ctx, shell };
      houses.set(code, l);
    }
    return l;
  };
  const sockets: FakeWs[] = [];
  async function doFetch(code: string, req: Request): Promise<Response> {
    const ws = new FakeWs();
    const refused = await house(code).shell.connect(ws, JSON.parse(req.headers.get("x-oh-player")!) as Player, req.headers.get("x-oh-accept-new") === "1", req.headers.get("x-oh-ipb") ?? undefined);
    if (refused) return refusalResponse(refused);
    sockets.push(ws);
    return new Response(null, { status: 200, headers: { "x-ws": String(sockets.length - 1) } });
  }
  const deps = {
    now: () => clock.now,
    refuseWs: (code: number, reason: string) => new Response(null, { status: 299, headers: { "x-close": String(code), "x-reason": reason } }),
    fuse: new FuseClient(),
    kill: new KillSwitch(),
    limiter: new FixedWindowLimiter(),
  };
  const ticket = (code: string, pk: string, name: string, host = false) => {
    const now = Math.floor(clock.now / 1000);
    return signTicket({ v: 1, code, pk, name, si: pk.startsWith("u:"), host: host || undefined, iat: now, exp: now + 600 }, SECRET);
  };
  const open = async (code: string, pk: string, name: string, ip: string, host = false) => {
    const r = await route(new Request(`https://gtp-live-staging.kai-lab.workers.dev/parties/open-house/${code}?token=${encodeURIComponent(await ticket(code, pk, name, host))}`, { headers: { upgrade: "websocket", origin: ORIGIN, "cf-connecting-ip": ip } }), env, deps);
    await Promise.all(flushes.splice(0));
    const i = r.headers.get("x-ws");
    const ws = i === null ? null : sockets[Number(i)];
    return { ws: ws && !ws.closedWith ? ws : null, close: r.headers.get("x-close") ?? (ws?.closedWith ? String(ws.closedWith.code) : null), reason: r.headers.get("x-reason") ?? ws?.closedWith?.reason ?? null };
  };
  const drop = async (code: string, ws: FakeWs) => {
    ws.drop();
    await house(code).shell.close(ws);
    await Promise.all(flushes.splice(0));
  };
  let alarms = 0;
  const tick = async (ms: number, alive: FakeWs[]) => {
    const until = clock.now + ms;
    for (let i = 0; i < 100_000; i++) {
      let next: { at: number; l: { ctx: FakeCtx; shell: OpenHouseShell } } | null = null;
      for (const l of houses.values()) {
        const at = l.ctx.storage.alarm;
        if (at !== null && at <= until && (!next || at < next.at)) next = { at, l };
      }
      if (!next) break;
      clock.now = Math.max(clock.now, next.at);
      for (const w of alive) w.hb = clock.now;
      next.l.ctx.storage.alarm = null;
      alarms++;
      inAlarm = true;
      await next.l.shell.alarm();
      await next.l.shell.settled();
      inAlarm = false;
      await Promise.all(flushes.splice(0));
    }
    clock.now = until;
    for (const w of alive) w.hb = clock.now;
  };
  const fuseTotal = async () => counter.add(0, clock.now);
  const ipUnits = async (ip: string) => {
    await counter.add(0, clock.now);
    const row = store.get("count") as { ip?: Record<string, number> } | undefined;
    return row?.ip?.[await ipBucket(SECRET, utcDay(clock.now), ipKey(ip))] ?? 0;
  };
  return { clock, houses, cap, tally, open, drop, tick, fuseTotal, ipUnits, get alarms() {
    return alarms;
  } };
}

/** K addresses, each opening a new open house (and dropping it) at 30 connects a minute, all day */
async function manyHousesDay(K: number) {
  const w = manyHouses();
  const MAIN = "K7Q4XM";
  const host = (await w.open(MAIN, "u:host", "Avery", "203.0.113.1", true)).ws!;
  const guest = (await w.open(MAIN, "a:guest", "Blake", "203.0.113.2")).ws!;
  const alive = [host, guest];
  const ips = Array.from({ length: K }, (_, i) => `198.51.100.${10 + i}`);
  let admitted = 0;
  let nCode = 1000;
  let softAt: number | null = null;
  let hardAt: number | null = null;
  let lastAdmit = DAY;
  const reasons = new Map<string, number>();
  const end = DAY + 24 * 3600_000 - 60_000;
  let quietSince: number | null = null;
  while (w.clock.now < end) {
    const opened: [string, FakeWs][] = [];
    for (let i = 0; i < K; i++) {
      const code = codeOf(nCode++);
      const r = await w.open(code, `a:churn${i}`, `Churn${i}`, ips[i]);
      if (r.ws) {
        admitted++;
        lastAdmit = w.clock.now;
        opened.push([code, r.ws]);
      } else reasons.set(`${r.close} ${r.reason}`, (reasons.get(`${r.close} ${r.reason}`) ?? 0) + 1);
    }
    await w.tick(1_000, alive);
    for (const [code, ws] of opened) await w.drop(code, ws);
    if (!opened.length) quietSince ??= w.clock.now;
    else quietSince = null;
    // once every address is cut off the rest of the day is refusals and alarms: a minute a step
    await w.tick(quietSince !== null && w.clock.now - quietSince > 180_000 ? 59_000 : 1_000, alive);
    const t = await w.fuseTotal();
    if (softAt === null && t >= BUDGET * NEW_GAME_SHARE) softAt = w.clock.now;
    if (hardAt === null && t >= BUDGET) hardAt = w.clock.now;
  }
  const total = await w.fuseTotal();
  const buckets: number[] = [];
  for (const ip of ips) buckets.push(Math.round(await w.ipUnits(ip)));
  const lateNew = await w.open(codeOf(999), "u:late-host", "Eve", "203.0.113.51", true);
  const min = (t: number | null) => (t === null ? null : +((t - DAY) / 60_000).toFixed(1));
  const houses = w.houses.size - 2; // without MAIN and the late house
  return {
    K,
    admitted,
    lastAdmitMin: min(lastAdmit),
    fuseTotal: total,
    buckets,
    shellUnitsOnNoBucket: +w.tally.unattributed.toFixed(2),
    alarmPathPerHouse: +(w.tally.alarmPath / houses).toFixed(2),
    softAtMin: min(softAt),
    hardAtMin: min(hardAt),
    alarms: w.alarms,
    houses,
    lateNewHouse: lateNew.ws ? "ok" : `${lateNew.close} ${lateNew.reason}`,
    refusals: Object.fromEntries(reasons),
  };
}

describe("review 4, finding 2: addresses opening a new open house per connect", () => {
  it("one address: every unit its houses cost is on its bucket (alarms included), the reserve cuts it off sooner", async () => {
    const r = await manyHousesDay(1);
    console.log(`[churn many-houses] ${JSON.stringify(r)}`);
    expect(r.shellUnitsOnNoBucket).toBe(0); // was 1,600 units (every alarm wake of 168 houses)
    // what a house left at once costs in alarm wakes, reserved up front
    expect(r.alarmPathPerHouse).toBeLessThanOrEqual(NEW_HOUSE_RESERVE);
    expect(r.admitted).toBeLessThan(168); // was 168 houses before the address was cut off
    expect(r.hardAtMin).toBeNull();
    expect(r.softAtMin).toBeNull();
    expect(r.lateNewHouse).toBe("ok");
  }, 300_000);

  it("two addresses can't trip the hard fuse (they did at 2 h 06), nor the soft one", async () => {
    const r = await manyHousesDay(2);
    console.log(`[churn many-houses] ${JSON.stringify(r)}`);
    expect(r.shellUnitsOnNoBucket).toBe(0);
    expect(r.hardAtMin).toBeNull();
    expect(r.softAtMin).toBeNull();
    expect(r.fuseTotal).toBeLessThan(BUDGET * NEW_GAME_SHARE);
    expect(r.lateNewHouse).toBe("ok");
  }, 300_000);

  it("three addresses: no hard trip either (5 maxed-out addresses = the budget, fuse.ts IP_DAILY_SHARE)", async () => {
    const r = await manyHousesDay(3);
    console.log(`[churn many-houses] ${JSON.stringify(r)}`);
    expect(r.hardAtMin).toBeNull();
  }, 300_000);
});
