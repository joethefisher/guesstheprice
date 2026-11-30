/**
 * Review finding 2: one ticket-holder reconnecting at the full per-IP allowance (30 a minute)
 * used to cost ~6 units a reconnect (2 requests + a state row and an alarm row on each connect
 * and each drop) = 180 units/min, tripping staging's 5,000-unit HARD fuse for everyone in ~28 min.
 *
 * Here the whole path runs together for a full UTC day: the router (in-isolate rate limiters,
 * ticket check, fuse batch, per-IP daily share) → the Durable Object shell (fake ctx) → the fuse
 * object (FuseCounter), with the staging configuration. Expected now:
 *   - a reconnect writes no row (it costs its 2 requests + the fuse's batching overhead),
 *   - the address is cut off at its daily share (20 % of the budget), at the edge,
 *   - the fuse never reaches even its soft level, and a new player still gets in at 23:59.
 */
import { describe, expect, it } from "vitest";
import { FakeCtx, FakeWs, fixtureDealer } from "../helpers";
import { FixedWindowLimiter, ipDailyCap, route, type RouterEnv } from "../../src/router";
import { OpenHouseShell } from "../../src/shell";
import { FuseClient, FuseCounter, NEW_GAME_SHARE, type FuseStubNs } from "../../src/fuse";
import { KillSwitch } from "../../src/killswitch";
import { CLOSE } from "../../src/protocol";
import { signTicket } from "../../src/ticket";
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
    hardTripped: () => doFuse.tripped(ns, BUDGET, clock.now, 1, cap),
    ipOver: (ipb) => doFuse.ipOver(ipb, cap, clock.now),
  });
  const sockets: FakeWs[] = [];
  async function doFetch(req: Request): Promise<Response> {
    const ws = new FakeWs();
    await shell.connect(ws, JSON.parse(req.headers.get("x-oh-player")!) as Player, req.headers.get("x-oh-accept-new") === "1", req.headers.get("x-oh-ipb") ?? undefined);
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
  return { clock, ctx, shell, cap, open, tick, ticket, fuseTotal, flushes };
}

describe("one address churning sockets all day can't trip the fuse (review finding 2)", () => {
  it("30 reconnects/min for 24 h: writes nothing per reconnect, cut off at its daily share, fuse never trips", async () => {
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
    let rowsAtMinute5 = 0;
    let rowsAtMinute15 = 0;
    let admittedAtMinute5 = 0;
    let admittedAtMinute15 = 0;
    let fuseAtMinute5 = 0;
    let fuseAtMinute15 = 0;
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
        r.ws.close(1006);
        await w.tick(1_000, alive);
      } else {
        refused++;
        reasons.add(`${r.close} ${r.reason}`);
        cutAt ??= w.clock.now;
        await w.tick(2_000, alive);
      }
      const minute = (w.clock.now - DAY) / 60_000;
      if (minute === 5) [rowsAtMinute5, admittedAtMinute5, fuseAtMinute5] = [w.ctx.storage.rowsWritten, admitted, await w.fuseTotal()];
      if (minute === 15) [rowsAtMinute15, admittedAtMinute15, fuseAtMinute15] = [w.ctx.storage.rowsWritten, admitted, await w.fuseTotal()];
    }
    const total = await w.fuseTotal();
    const perReconnect = (fuseAtMinute15 - fuseAtMinute5) / (admittedAtMinute15 - admittedAtMinute5);
    const rowsPerMin = (rowsAtMinute15 - rowsAtMinute5) / 10;
    console.log(
      JSON.stringify({ admitted, refused, cutAtMin: cutAt && (cutAt - DAY) / 60_000, reasons: [...reasons], fuseTotal: total, budget: BUDGET, unitsPerReconnect: +perReconnect.toFixed(2), doRowsPerMinWhileChurning: rowsPerMin }),
    );

    // a reconnect costs its two requests plus the fuse's own batching (a flush is a DO request +
    // a row): ~2.5 units, down from ~6. The Durable Object writes no row per reconnect, only <= 3
    // per 60 s lobby-prune window (the alarm firing early and being set again), whatever the rate.
    expect(admittedAtMinute15 - admittedAtMinute5).toBe(300);
    expect(perReconnect).toBeLessThan(2.6);
    expect(rowsPerMin).toBeLessThanOrEqual(3);
    // cut off at its daily share, at the edge, with a readable close code
    expect(admitted).toBeGreaterThan(450);
    expect(admitted).toBeLessThan(520);
    expect([...reasons]).toEqual([`${CLOSE.rateLimited} daily limit`]);
    expect(cutAt! - DAY).toBeLessThan(20 * 60_000);
    // the fuse: nowhere near its soft level (80 %), let alone the hard one
    expect(total).toBeLessThan(BUDGET * 0.25);
    expect(total).toBeLessThan(BUDGET * NEW_GAME_SHARE);
    // and at 23:59 someone else still gets in, to the same open house
    const late = await w.open(await w.ticket("a:late", "Drew"), "203.0.113.50");
    expect(late.ws?.last("welcome")).toBeDefined();
    expect(late.ws?.closedWith).toBeNull();
  }, 120_000);
});
