/**
 * The Durable Object body (shell.ts) against a fake ctx: storage, the single alarm, hibernation
 * (a new shell over the same sockets + storage), a real restart (sockets gone), the dealer
 * calls, strikes and the per-connection rate limit.
 */
import { describe, expect, it } from "vitest";
import { FakeCtx, FakeWs, T0, fixtureDealer } from "../helpers";
import { OpenHouseShell, type ShellDeps } from "../../src/shell";
import { CLOSE, COUNTDOWN_MS, IDLE_EXPIRE_MS, type ClientMsg } from "../../src/protocol";
import type { Player } from "../../src/ticket";
import type { Dealer } from "../../src/dealer";

function rig(opts: { dealer?: Dealer; persistResults?: boolean; hardTripped?: () => Promise<boolean> } = {}) {
  const ctx = new FakeCtx();
  const clock = { now: T0 };
  let n = 0;
  const units: number[] = [];
  const dealer = opts.dealer ?? fixtureDealer();
  const deps: ShellDeps = {
    now: () => clock.now,
    id: () => `id${++n}`,
    dealer,
    persistResults: opts.persistResults ?? false,
    env: "test",
    count: (u) => units.push(u),
    hardTripped: opts.hardTripped,
  };
  let shell = new OpenHouseShell(ctx, deps);
  const player = (pk: string, name: string, host = false): Player => ({ code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host });
  const join = async (pk: string, name: string, host = false, acceptNew = true) => {
    const ws = new FakeWs();
    await shell.connect(ws, player(pk, name, host), acceptNew);
    return ws;
  };
  const send = (ws: FakeWs, m: ClientMsg | string) => shell.message(ws, typeof m === "string" ? m : JSON.stringify(m));
  /** move the clock and run the alarm if due, like workerd */
  const tick = async (ms: number) => {
    const until = clock.now + ms;
    for (let i = 0; i < 100; i++) {
      const at = ctx.storage.alarm;
      if (at === null || at > until) break;
      clock.now = Math.max(clock.now, at);
      await shell.alarm();
      await shell.settled();
    }
    clock.now = until;
  };
  return {
    ctx,
    clock,
    units,
    dealer,
    get shell() {
      return shell;
    },
    rehydrate: async () => {
      shell = new OpenHouseShell(ctx, deps);
      await shell.load();
      return shell;
    },
    join,
    send,
    tick,
  };
}

describe("shell: storage, alarm, dealer", () => {
  it("first connect creates the open house, persists it and arms the alarm", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    expect(a.last("welcome")!.snapshot.phase).toBe("lobby");
    const stored = r.ctx.storage.map.get("state") as { code: string; players: unknown[] };
    expect(stored.code).toBe("K7Q4XM");
    expect(stored.players).toHaveLength(1);
    expect(r.ctx.storage.alarm).toBe(T0 + 24 * 3600_000);
    expect(a.tags).toHaveLength(1);
  });

  it("plays a timed round: background deal, countdown alarm, then the roundEnd alarm reveals", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.send(a, { type: "set_settings", settings: { rounds: 2, timerSec: 10 } });
    await r.send(a, { type: "start" });
    await r.shell.settled();
    expect(b.last("countdown")!.startsAt).toBe(T0 + COUNTDOWN_MS);
    expect(r.ctx.storage.alarm).toBe(T0 + COUNTDOWN_MS);
    await r.tick(COUNTDOWN_MS);
    const rs = b.last("round_start")!;
    expect(rs.n).toBe(1);
    expect(r.ctx.storage.alarm).toBe(rs.endsAt! + 501);
    await r.send(a, { type: "guess", n: 1, value: 400_000 });
    expect(b.last("locked")).toMatchObject({ n: 1 });
    expect(b.last("reveal")).toBeUndefined();
    await r.tick(10_501);
    const rev = b.last("reveal")!;
    expect(rev.n).toBe(1);
    expect(rev.results.map((x) => x.guess)).toEqual([400_000, null]);
    // persisted after every transition: storage is in the reveal phase
    expect((r.ctx.storage.map.get("state") as { phase: string }).phase).toBe("reveal");
  });

  it("survives hibernation: a new shell over the same sockets + storage keeps every identity", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.send(a, { type: "start" });
    await r.shell.settled();
    await r.tick(COUNTDOWN_MS);
    const bId = b.last("welcome")!.you;
    await r.send(b, { type: "guess", n: 1, value: 333_333 });
    // evicted from memory; the hibernated sockets stay connected
    await r.rehydrate();
    expect(r.shell.state!.players.every((p) => p.conn !== null)).toBe(true);
    await r.send(a, { type: "guess", n: 1, value: 444_444 });
    const rev = a.last("reveal")!;
    expect(rev.results.find((x) => x.playerId === bId)!.guess).toBe(333_333);
  });

  it("after a real restart (sockets gone) players are offline, and a reconnect gets the snapshot with myGuess", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.join("a:c", "Casey");
    await r.send(a, { type: "start" });
    await r.shell.settled();
    await r.tick(COUNTDOWN_MS);
    await r.send(b, { type: "guess", n: 1, value: 515_151 });
    r.ctx.restart();
    await r.rehydrate();
    expect(r.shell.state!.players.every((p) => p.conn === null)).toBe(true);
    expect(r.shell.state!.phase).toBe("round"); // nobody connected: the round waits for its timer
    const b2 = await r.join("a:b", "Blake");
    const w = b2.last("welcome")!;
    expect(w.snapshot.round).toMatchObject({ n: 1, myGuess: 515_151 });
    expect(w.snapshot.round!.lockedIds).toEqual([w.you]);
  });

  it("socket churn (presence invariant): a close-and-reconnect writes its drop and its reconnect, one row each; a new tab replacing an open socket writes nothing; the alarm moves at most once per window", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    let b = await r.join("a:b", "Blake");
    const bId = b.last("welcome")!.you;
    // the first drop: its state row, and the alarm moves earlier (lobby prune in 60 s)
    let rows = r.ctx.storage.rowsWritten;
    await r.shell.close(b);
    b.close(1006);
    expect(r.ctx.storage.rowsWritten - rows).toBe(2);
    expect(r.ctx.storage.alarm).toBe(r.clock.now + 60_000);
    const stored = () => (r.ctx.storage.map.get("state") as { players: { id: string; offlineSince: number | null }[] }).players.find((p) => p.id === bId)!;
    // 25 close-and-reconnect cycles, 2 s apart (30 a minute, the per-IP allowance): every drop and
    // every reconnect that clears it is written (2 rows a cycle), and no alarm row (the pending
    // alarm is earlier than each new prune deadline)
    rows = r.ctx.storage.rowsWritten;
    const sets = r.ctx.storage.alarmSets;
    for (let i = 0; i < 25; i++) {
      r.clock.now += 1_000;
      a.hb = r.clock.now;
      b = await r.join("a:b", "Blake");
      expect(b.last("welcome")!.you).toBe(bId);
      expect(stored().offlineSince).toBeNull();
      r.clock.now += 1_000;
      await r.shell.close(b);
      b.close(1006);
      expect(stored().offlineSince).toBe(r.clock.now);
    }
    expect(r.ctx.storage.rowsWritten - rows).toBe(50);
    expect(r.ctx.storage.alarmSets).toBe(sets);
    // a new tab replacing a socket that is still open changes nothing stored: no row, nor its close
    b = await r.join("a:b", "Blake");
    rows = r.ctx.storage.rowsWritten;
    for (let i = 0; i < 10; i++) {
      r.clock.now += 100;
      const old = b;
      b = await r.join("a:b", "Blake");
      expect(old.closedWith?.code).toBe(CLOSE.replaced);
      await r.shell.close(old);
    }
    expect(r.ctx.storage.rowsWritten).toBe(rows);
    expect(b.last("welcome")!.you).toBe(bId);
    await r.shell.close(b);
    b.close(1006);
    const lastDrop = r.clock.now;
    // the early alarm finds nothing due (Blake dropped just now) and is set again: one alarm row
    rows = r.ctx.storage.rowsWritten;
    a.hb = r.clock.now + 10_000;
    await r.tick(10_000);
    expect(r.ctx.storage.rowsWritten - rows).toBe(1);
    expect(r.shell.state!.players.map((p) => p.id)).toContain(bId);
    // and the lobby prune happens 60 s after the LAST drop
    a.hb = lastDrop + 60_000;
    await r.tick(lastDrop + 60_000 - 1 - r.clock.now);
    expect(r.shell.state!.players.map((p) => p.id)).toContain(bId);
    await r.tick(1);
    expect(r.shell.state!.players.map((p) => p.id)).not.toContain(bId);
  });

  it("an alarm handled with a clock a few ms before its scheduled time is set again, once (never lost)", async () => {
    const r = rig();
    await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    const bId = b.last("welcome")!.you;
    await r.shell.close(b);
    b.close(1006);
    const at = r.ctx.storage.alarm!;
    const sets = r.ctx.storage.alarmSets;
    r.clock.now = at - 5; // the isolate's clock vs the alarm scheduler's
    r.ctx.storage.alarm = null; // consumed by its handler
    await r.shell.alarm();
    expect(r.shell.state!.players.map((p) => p.id)).toContain(bId); // nothing due yet
    expect(r.ctx.storage.alarm).toBe(at);
    expect(r.ctx.storage.alarmSets - sets).toBe(1);
    r.clock.now = at;
    r.ctx.storage.alarm = null;
    await r.shell.alarm();
    expect(r.shell.state!.players.map((p) => p.id)).not.toContain(bId);
  });

  it("hibernation after a replacement socket (a new tab, unwritten): the socket's attachment restores the connection", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.shell.close(b);
    b.close(1006);
    r.clock.now += 2_000;
    let writes = r.ctx.storage.rowsWritten;
    const b2 = await r.join("a:b", "Blake");
    expect(r.ctx.storage.rowsWritten - writes).toBe(1); // the reconnect clears a stored drop: written
    const storedBlake = () => (r.ctx.storage.map.get("state") as { players: { offlineSince: number | null }[] }).players[1];
    expect(storedBlake().offlineSince).toBeNull();
    writes = r.ctx.storage.rowsWritten;
    r.clock.now += 500;
    const b3 = await r.join("a:b", "Blake"); // a second tab: b2 is replaced (4009)
    expect(b2.closedWith?.code).toBe(CLOSE.replaced);
    await r.shell.close(b2);
    expect(r.ctx.storage.rowsWritten).toBe(writes); // nothing stored changed
    const before = a.sent.length;
    await r.rehydrate();
    expect(a.sent.length).toBe(before); // a plain wake re-broadcasts nothing ...
    expect(r.ctx.storage.rowsWritten).toBe(writes); // ... and writes nothing
    const blake = r.shell.state!.players.find((p) => p.key === "a:b")!;
    expect(blake.conn).toBe(b3.tags[0]);
    expect(blake.offlineSince).toBeNull();
    // the new socket still acts as Blake (not an orphan)
    r.clock.now += 1_000;
    await r.send(b3, { type: "rename", name: "Blake Two" });
    expect(r.shell.state!.players.find((p) => p.key === "a:b")!.name).toBe("Blake Two");
    expect(a.msgs().slice(before).map((m) => m.type)).toEqual(["players"]);
    // a real restart: everyone offline, dated at the wake, and written at once
    r.ctx.restart();
    r.clock.now += 1_000;
    await r.rehydrate();
    expect(r.shell.state!.players.every((p) => p.conn === null && p.offlineSince === r.clock.now)).toBe(true);
    expect(storedBlake().offlineSince).toBe(r.clock.now);
  });

  it("units are charged to the socket's IP bucket; an address over its daily share is closed with 4029", async () => {
    const charged = new Map<string, number>();
    let over = false;
    const ctx = new FakeCtx();
    const shell = new OpenHouseShell(ctx, {
      now: () => T0,
      id: (() => {
        let n = 0;
        return () => `id${++n}`;
      })(),
      dealer: fixtureDealer(),
      persistResults: false,
      env: "test",
      count: (u, ipb) => void (ipb && charged.set(ipb, (charged.get(ipb) ?? 0) + u)),
      ipOver: (ipb) => over && ipb === "abcde",
    });
    const a = new FakeWs();
    await shell.connect(a, { code: "K7Q4XM", pk: "u:host", name: "Avery", si: true, host: true }, true, "abcde");
    const b = new FakeWs();
    await shell.connect(b, { code: "K7Q4XM", pk: "a:b", name: "Blake", si: false, host: false }, true, "12345");
    await shell.message(a, JSON.stringify({ type: "rename", name: "Avery B" }));
    expect(charged.get("abcde")).toBeGreaterThan(2); // its connect's rows + its rename's row + 1/20
    expect(charged.get("12345")).toBeGreaterThan(0.99);
    over = true;
    await shell.message(b, JSON.stringify({ type: "ping", t: 1 }));
    expect(b.closedWith).toBeNull();
    await shell.message(a, JSON.stringify({ type: "ping", t: 1 }));
    expect(a.closedWith).toMatchObject({ code: CLOSE.rateLimited, reason: "daily limit" });
  });

  it("the kill switch / soft fuse refuses NEW open houses only", async () => {
    const r = rig();
    const ws = await r.join("u:host", "Avery", true, false);
    expect(ws.closedWith?.code).toBe(CLOSE.break);
    expect(ws.last("error")).toMatchObject({ code: "break" });
    expect(r.shell.state).toBeNull();
    expect(r.ctx.storage.map.size).toBe(0);
    // an existing one keeps taking players
    const r2 = rig();
    await r2.join("u:host", "Avery", true, true);
    const g = await r2.join("a:g", "Guest", false, false);
    expect(g.closedWith).toBeNull();
    expect(g.last("welcome")).toBeDefined();
  });

  it("13th socket: close 4003", async () => {
    const r = rig();
    for (let i = 0; i < 12; i++) await r.join(`a:p${i}`, `Player ${i}`);
    const extra = await r.join("a:p13", "Thirteen");
    expect(extra.closedWith?.code).toBe(CLOSE.full);
    expect(extra.last("error")).toMatchObject({ code: "full" });
  });

  it("a failed deal goes back to the lobby", async () => {
    const r = rig({ dealer: fixtureDealer({ failDeals: 1 }) });
    const a = await r.join("u:host", "Avery", true);
    await r.join("a:b", "Blake");
    await r.send(a, { type: "start" });
    await r.shell.settled();
    expect(r.shell.state!.phase).toBe("lobby");
    expect(a.msgs().some((m) => m.type === "error" && m.code === "deal_failed")).toBe(true);
  });

  it("results: skipped when PERSIST_RESULTS=0; posted (with env) and retried by alarm when on", async () => {
    const play = async (r: ReturnType<typeof rig>) => {
      const a = await r.join("u:host", "Avery", true);
      const b = await r.join("a:b", "Blake");
      await r.send(a, { type: "set_settings", settings: { rounds: 1 } });
      await r.send(a, { type: "start" });
      await r.shell.settled();
      await r.tick(COUNTDOWN_MS);
      await r.send(a, { type: "guess", n: 1, value: 1000 });
      await r.send(b, { type: "guess", n: 1, value: 2000 });
      await r.send(a, { type: "next" });
      await r.shell.settled();
      return a;
    };
    const off = rig();
    const a = await play(off);
    expect(a.last("final")).toBeDefined();
    expect((off.dealer as ReturnType<typeof fixtureDealer>).results).toHaveLength(0);
    expect(off.shell.state!.results).toBeNull();

    const on = rig({ persistResults: true, dealer: fixtureDealer({ failResults: 2 }) });
    await play(on);
    expect(on.shell.state!.results?.attempt).toBe(1);
    expect(on.ctx.storage.alarm).toBe(on.clock.now + 5_000);
    await on.tick(5_000);
    await on.tick(10_000);
    const posted = (on.dealer as ReturnType<typeof fixtureDealer>).results;
    expect(posted).toHaveLength(1);
    expect(posted[0].env).toBe("test");
    expect(posted[0].players.map((p) => p.playerKey).sort()).toEqual(["a:b", "u:host"]);
    expect(on.shell.state!.results).toBeNull();
  });

  it("restart mid-results: the stored watchdog retries after 30 s", async () => {
    let calls = 0;
    const flaky: Dealer = { ...fixtureDealer(), deal: (req) => fixtureDealer().deal(req), postResults: () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve()), postStatus: async () => {} };
    const r = rig({ dealer: flaky, persistResults: true });
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.send(a, { type: "set_settings", settings: { rounds: 1 } });
    await r.send(a, { type: "start" });
    await new Promise((res) => setTimeout(res, 0));
    await r.tick(COUNTDOWN_MS);
    await r.send(a, { type: "guess", n: 1, value: 1000 });
    await r.send(b, { type: "guess", n: 1, value: 2000 });
    await r.send(a, { type: "next" });
    expect(r.shell.state!.phase).toBe("final");
    expect(calls).toBe(1);
    await r.rehydrate();
    r.clock.now += 29_000;
    await r.send(a, { type: "ping", t: 1 }); // keep the sockets fresh for the sweep
    await r.send(b, { type: "ping", t: 1 });
    await r.tick(1_000);
    expect(calls).toBe(2);
    expect(r.shell.state!.results).toBeNull();
  });

  it("expiry wipes storage down to a tombstone and refuses later tickets with 4004", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    await r.shell.close(a);
    await r.tick(IDLE_EXPIRE_MS);
    const stored = r.ctx.storage.map.get("state") as { expired: boolean; players: unknown[] };
    expect([...r.ctx.storage.map.keys()]).toEqual(["state"]);
    expect(stored).toMatchObject({ expired: true, players: [] });
    expect(r.ctx.storage.alarm).toBeNull();
    const late = await r.join("a:late", "Late");
    expect(late.closedWith?.code).toBe(CLOSE.gone);
  });
});

describe("shell: hostile clients", () => {
  it("unknown message types are ignored; 3 invalid ones close with 4000", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    await r.send(a, JSON.stringify({ type: "future_feature", x: 1 }));
    expect(a.closedWith).toBeNull();
    expect(a.msgs().filter((m) => m.type === "error")).toHaveLength(0);
    await r.send(a, "not json");
    await r.send(a, JSON.stringify({ type: "guess", n: 1, value: -5 }));
    expect(a.closedWith).toBeNull();
    expect(a.msgs().filter((m) => m.type === "error" && m.code === "bad_message")).toHaveLength(2);
    await r.send(a, JSON.stringify({ type: "set_settings", settings: { rounds: 50 } }));
    expect(a.closedWith?.code).toBe(CLOSE.bad);
  });

  it("over 3 msgs/s (burst 10) closes with 4029", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    for (let i = 0; i < 10; i++) await r.send(a, { type: "ping", t: i });
    expect(a.closedWith).toBeNull();
    expect(a.msgs().filter((m) => m.type === "pong")).toHaveLength(10);
    await r.send(a, { type: "ping", t: 99 });
    expect(a.closedWith?.code).toBe(CLOSE.rateLimited);
  });

  it("a steady 3 msgs/s is fine all day (no close)", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    for (let i = 0; i < 300; i++) {
      r.clock.now += 334;
      await r.send(a, { type: "ping", t: i });
    }
    expect(a.closedWith).toBeNull();
  });

  it("state-changing messages: 1/s burst 5, the rest dropped with slow_down and no storage write", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const writes = r.ctx.storage.rowsWritten;
    for (let i = 0; i < 9; i++) await r.send(a, { type: "rename", name: i % 2 ? "Avery" : "Avery B" });
    expect(a.msgs().filter((m) => m.type === "error" && m.code === "slow_down")).toHaveLength(4);
    expect(r.ctx.storage.rowsWritten - writes).toBe(5);
    expect(a.closedWith).toBeNull();
    r.clock.now += 1_000;
    await r.send(a, { type: "rename", name: "Avery C" });
    expect(r.shell.state!.players[0].name).toBe("Avery C");
  });

  it("the hard fuse closes live sockets too (4503)", async () => {
    let tripped = false;
    const r = rig({ hardTripped: async () => tripped });
    const a = await r.join("u:host", "Avery", true);
    await r.send(a, { type: "ping", t: 1 });
    expect(a.closedWith).toBeNull();
    tripped = true;
    await r.send(a, { type: "ping", t: 2 });
    expect(a.closedWith?.code).toBe(CLOSE.break);
    expect(a.last("error")).toMatchObject({ code: "break" });
  });

  it("half-open sockets: silent > 60 s (no frame, no heartbeat) → close 4010, offline, host migrates", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    const c = await r.join("a:c", "Casey");
    const bId = b.last("welcome")!.you;
    r.clock.now += 61_000;
    c.hb = r.clock.now - 5_000; // c's client heartbeats: alive
    await r.send(b, { type: "ping", t: 1 }); // b is active; a went silent (half-open)
    expect(a.closedWith?.code).toBe(CLOSE.stale);
    expect(c.closedWith).toBeNull();
    expect(r.shell.state!.players.find((p) => p.key === "u:host")!.conn).toBeNull();
    await r.tick(15_000);
    expect(r.shell.state!.hostId).toBe(bId);
  });

  it("restart mid-deal: the deal deadline returns everyone to the lobby", async () => {
    const hang: Dealer = { deal: () => new Promise(() => {}), postResults: async () => {}, postStatus: async () => {} };
    const r = rig({ dealer: hang });
    const a = await r.join("u:host", "Avery", true);
    const b = await r.join("a:b", "Blake");
    await r.send(a, { type: "start" });
    expect(r.shell.state!.phase).toBe("countdown");
    await r.rehydrate(); // hibernation/eviction: the in-flight call is gone
    await r.tick(20_000);
    expect(r.shell.state!.phase).toBe("lobby");
    expect(b.msgs().some((m) => m.type === "error" && m.code === "deal_failed")).toBe(true);
  });

  it("ping is answered without touching storage; fuse units are counted", async () => {
    const r = rig();
    const a = await r.join("u:host", "Avery", true);
    const writes = r.ctx.storage.rowsWritten;
    for (let i = 0; i < 20; i++) {
      r.clock.now += 200;
      await r.send(a, { type: "ping", t: i });
    }
    expect(r.ctx.storage.rowsWritten).toBe(writes);
    expect(a.last("pong")).toMatchObject({ t: 19, serverNow: r.clock.now });
    // 20 incoming messages = 1 billed DO request; plus the rows written by the connect
    expect(r.units.reduce((x, y) => x + y, 0)).toBeGreaterThan(2.99);
  });
});
