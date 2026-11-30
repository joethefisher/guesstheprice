/**
 * Hibernation, worst case (review 2, findings 1 and 2): the Durable Object is evicted from memory
 * after EVERY event. Each event (a connect, a message, a close, an alarm) runs on a fresh
 * OpenHouseShell that load()s from storage plus the sockets still open (their attachments), as
 * workerd does after an idle eviction. An alarm is cleared before its wake runs (on Cloudflare,
 * getAlarm() is null inside the handler unless it was set again). Clients heartbeat: the edge
 * answers them (ws.hb) without waking the object.
 *
 * Closing sockets: whether workerd still lists a socket in getWebSockets() during the wake its
 * close event causes is not something the shell may depend on, so drops run both ways.
 */
import { describe, expect, it } from "vitest";
import { FakeCtx, FakeWs, T0, fixtureDealer } from "../helpers";
import { OpenHouseShell, type ShellDeps } from "../../src/shell";
import { COUNTDOWN_MS, HOST_OFFLINE_MS, IDLE_EXPIRE_MS, LOBBY_OFFLINE_MS, MAX_AGE_MS, type ClientMsg, type ServerMsg } from "../../src/protocol";
import type { EngineState } from "../../src/engine";
import type { Player } from "../../src/ticket";

const DAY = 24 * 3600_000;

function hib() {
  const ctx = new FakeCtx();
  const clock = { now: T0 };
  let n = 0;
  const units: { at: number; u: number }[] = [];
  let wakes = 0;
  const deps: ShellDeps = {
    now: () => clock.now,
    id: () => `id${++n}`,
    dealer: fixtureDealer(),
    persistResults: false,
    env: "test",
    count: (u) => units.push({ at: clock.now, u }),
  };
  /** a socket that remembers when each frame reached it */
  class Ws extends FakeWs {
    times: number[] = [];
    override send(d: string): void {
      super.send(d);
      this.times.push(clock.now);
    }
    timed(): { at: number; msg: ServerMsg }[] {
      return this.msgs().map((msg, i) => ({ at: this.times[i], msg }));
    }
  }
  /** one event on a freshly woken instance: nothing from the previous one survives */
  const event = async (fn: (s: OpenHouseShell) => Promise<void>) => {
    const s = new OpenHouseShell(ctx, deps);
    wakes++;
    await s.load();
    await fn(s);
    await s.settled();
    return s;
  };
  const player = (pk: string, name: string, host: boolean): Player => ({ code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host });
  const open = () => ctx.sockets.filter((s) => !s.closedWith) as Ws[];
  return {
    ctx,
    clock,
    units,
    get wakes() {
      return wakes;
    },
    event,
    async join(pk: string, name: string, host = false): Promise<Ws> {
      const ws = new Ws();
      await event((s) => s.connect(ws, player(pk, name, host), true));
      return ws;
    },
    send: (ws: Ws, m: ClientMsg) => event((s) => s.message(ws, JSON.stringify(m))),
    /** the client goes away; workerd delivers webSocketClose (waking the object) */
    async drop(ws: Ws, listedDuringWake: boolean) {
      if (!listedDuringWake) ws.close(1006);
      await event(async (s) => {
        if (listedDuringWake) ws.close(1006);
        await s.close(ws);
      });
    },
    /** the socket is gone and no close event ever comes (lost in a restart) */
    vanish(...ws: Ws[]) {
      ctx.sockets = ctx.sockets.filter((s) => !ws.includes(s as Ws));
    },
    /** move the clock; every due alarm wakes a fresh instance. Open sockets keep heartbeating. */
    async advance(ms: number) {
      const until = clock.now + ms;
      for (let i = 0; i < 10_000; i++) {
        const at = ctx.storage.alarm;
        if (at === null || at > until) break;
        clock.now = Math.max(clock.now, at);
        for (const s of open()) s.hb = clock.now;
        ctx.storage.alarm = null; // fired: gone before the handler runs
        await event((s) => s.alarm());
      }
      clock.now = until;
      for (const s of open()) s.hb = clock.now;
    },
    stored: () => ctx.storage.map.get("state") as EngineState | undefined,
    spent: (from = -Infinity, to = Infinity) => units.filter((x) => x.at >= from && x.at < to).reduce((t, x) => t + x.u, 0),
  };
}

const ids = (s: EngineState | undefined) => (s?.players ?? []).map((p) => p.id);
const rosterOf = (m: { players: { name: string; isHost: boolean; connected: boolean }[] }) => m.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`);

describe.each([
  ["closing socket still listed during its wake", true],
  ["closing socket already gone during its wake", false],
])("hibernation (%s)", (_label, listed) => {
  it("finding 1: the host refreshes, 70 s of quiet; set_settings still answers and a joining guest sees the right roster", async () => {
    const h = hib();
    const a = await h.join("u:host", "Avery", true);
    const hostId = a.last("welcome")!.you;
    h.clock.now += 5_000;
    await h.drop(a, listed); // the refresh: the drop is written with the lobby-prune alarm ...
    h.clock.now += 1_000;
    const a2 = await h.join("u:host", "Avery", true); // ... the reconnect is not
    expect(a2.last("welcome")!.you).toBe(hostId);
    expect(h.stored()!.players[0].offlineSince).not.toBeNull(); // storage still says offline
    await h.advance(70_000); // the stored prune deadline fires on a fresh instance
    expect(ids(h.stored())).toEqual([hostId]);
    const before = a2.sent.length;
    await h.send(a2, { type: "set_settings", settings: { rounds: 3 } });
    expect(a2.msgs().slice(before)).toEqual([{ type: "settings", settings: expect.objectContaining({ rounds: 3 }) }]);
    const b = await h.join("a:b", "Blake");
    const snap = b.last("welcome")!.snapshot;
    expect(snap.hostId).toBe(hostId);
    expect(rosterOf(snap)).toEqual(["Avery*", "Blake"]);
    expect(rosterOf(a2.last("players")!)).toEqual(["Avery*", "Blake"]);
  });

  it("finding 1, mid-game: the host refreshes during a round; the stored host check doesn't move host and the round timer still reveals to everyone", async () => {
    const h = hib();
    const a = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    const hostId = a.last("welcome")!.you;
    await h.send(a, { type: "set_settings", settings: { rounds: 2, timerSec: 30 } });
    await h.send(a, { type: "start" });
    await h.advance(COUNTDOWN_MS);
    expect(b.last("round_start")!.n).toBe(1);
    h.clock.now += 2_000;
    await h.drop(a, listed); // host check stored for +15 s
    h.clock.now += 1_000;
    const a2 = await h.join("u:host", "Avery", true);
    await h.advance(40_000); // the host check, then roundEnd, each on a fresh instance
    expect(h.stored()!.hostId).toBe(hostId);
    expect(a2.last("reveal")!.n).toBe(1);
    expect(b.last("reveal")!.n).toBe(1);
    expect(b.msgs().filter((m) => m.type === "host")).toEqual([]);
  });
});

describe.each([
  ["closing socket still listed during its wake", true],
  ["closing socket already gone during its wake", false],
])("finding 2 (%s)", (_label, listed) => {
  it.each([
    ["nothing else pending", false],
    ["the host refreshed at 10 s, so the guest's drop doesn't move the alarm", true],
  ])("a guest gone at 22 s is pruned at 82 s (%s), once, with one offline frame", async (_l, hostRefresh) => {
    const h = hib();
    const t0 = h.clock.now;
    let a = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    const bId = b.last("welcome")!.you;
    if (hostRefresh) {
      h.clock.now = t0 + 10_000;
      await h.drop(a, listed);
      a = await h.join("u:host", "Avery", true);
    }
    h.clock.now = t0 + 22_000;
    await h.drop(b, listed);
    await h.advance(t0 + 82_000 - 1 - h.clock.now);
    expect(ids(h.stored())).toContain(bId);
    await h.advance(1);
    expect(ids(h.stored())).not.toContain(bId);
    // until just before max age: still exactly the two frames about Blake (none per wake)
    await h.advance(MAX_AGE_MS - 120_000);
    const about = a.timed().filter((f) => f.at >= t0 + 22_000 && f.msg.type === "players");
    expect(about.map((f) => [f.at - t0, rosterOf(f.msg as Extract<ServerMsg, { type: "players" }>)])).toEqual([
      [22_000, ["Avery*", "Blake(off)"]],
      [82_000, ["Avery*"]],
    ]);
    expect(h.stored()!.hostId).toBe(a.last("welcome")!.you);
  });
});

describe("finding 2: a drop storage never heard of", () => {
  it("a guest vanishes at 22 s without a close event: dated at the wake that finds it, written once, pruned 60 s after that", async () => {
    const h = hib();
    const t0 = h.clock.now;
    const a0 = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    const bId = b.last("welcome")!.you;
    h.clock.now = t0 + 10_000;
    await h.drop(a0, true);
    const a = await h.join("u:host", "Avery", true); // refresh: the host check (+15 s) is the next wake
    const found = t0 + 10_000 + HOST_OFFLINE_MS;
    h.clock.now = t0 + 22_000;
    h.vanish(b);
    await h.advance(found - h.clock.now);
    // found at that wake: written with its time, and no later wake re-dates it
    expect(h.stored()!.players.find((p) => p.id === bId)!.offlineSince).toBe(found);
    await h.advance(LOBBY_OFFLINE_MS - 1);
    expect(ids(h.stored())).toContain(bId);
    await h.advance(1);
    expect(ids(h.stored())).not.toContain(bId);
    await h.advance(MAX_AGE_MS - 200_000);
    const frames = a.timed().filter((f) => f.msg.type === "players").map((f) => [f.at - t0, rosterOf(f.msg as Extract<ServerMsg, { type: "players" }>)]);
    expect(frames).toEqual([
      [found - t0, ["Avery*", "Blake(off)"]],
      [found - t0 + LOBBY_OFFLINE_MS, ["Avery*"]],
    ]);
    expect(h.stored()!.hostId).toBe(a.last("welcome")!.you);
    // the review's scratch case: re-dated and unwritten on every wake, an alarm a minute cost
    // 3 units each = 4,320 units a day (4,317 here with this fix reverted). Now: two wakes.
    const day = h.spent(t0 + 22_000, t0 + 22_000 + DAY);
    console.log(`[hib] vanished guest, host still here: ${day} units over the next 24 h`);
    expect(day).toBeLessThanOrEqual(10);
  });

  it("an abandoned lobby (everyone closes) expires at its idle deadline: the last drop + 2 h", async () => {
    const h = hib();
    const t0 = h.clock.now;
    const a = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    h.clock.now = t0 + 22_000;
    await h.drop(a, false);
    h.clock.now = t0 + 23_000; // this drop doesn't move the alarm (Avery's prune is earlier)
    await h.drop(b, true);
    expect(h.stored()!.emptySince).toBe(t0 + 23_000);
    await h.advance(23_000 + IDLE_EXPIRE_MS - 1 - (h.clock.now - t0));
    expect(h.stored()!.expired).toBe(false);
    expect(h.stored()!.players).toEqual([]); // both pruned at their own deadline
    await h.advance(1);
    expect(h.stored()).toMatchObject({ expired: true, players: [] });
    expect(h.ctx.storage.alarm).toBeNull();
  });

  it("an abandoned lobby whose sockets vanished (a restart) expires 2 h after the wake that found it empty; a day of it costs a bounded handful of units", async () => {
    const h = hib();
    const t0 = h.clock.now;
    const a0 = await h.join("u:host", "Avery", true);
    await h.join("a:b", "Blake");
    h.clock.now = t0 + 10_000;
    await h.drop(a0, true);
    await h.join("u:host", "Avery", true); // refresh: the host check (+15 s) is the next wake
    const found = t0 + 10_000 + HOST_OFFLINE_MS;
    h.clock.now = t0 + 22_000;
    const abandonedAt = h.clock.now;
    h.ctx.restart(); // every socket gone, no close events
    await h.advance(DAY);
    // found empty at that wake, both pruned 60 s later, expired 2 h after it was found
    const s = h.stored()!;
    expect(s).toMatchObject({ expired: true, players: [] });
    expect(h.ctx.storage.alarm).toBeNull();
    const expiredAt = h.units.filter((x) => x.u === 2).map((x) => x.at); // the wipe
    expect(expiredAt).toEqual([found + IDLE_EXPIRE_MS]);
    // before the fix: an alarm a minute, each re-dating the drop unwritten = 4,320 units a day.
    // Now 4 wakes (found, Avery pruned, Blake pruned, expired) of 4 units each, then nothing.
    const day = h.spent(abandonedAt, abandonedAt + DAY);
    expect(day).toBeLessThanOrEqual(16);
    console.log(`[hib] abandoned lobby: ${day} units in the 24 h after abandonment, ${h.wakes} wakes in total`);
  });

  it("the oldest abandoned lobby (all sockets vanish, no alarm before max age) still ends at max age", async () => {
    const h = hib();
    await h.join("u:host", "Avery", true);
    await h.join("a:b", "Blake");
    h.ctx.restart();
    await h.advance(MAX_AGE_MS);
    expect(h.stored()).toMatchObject({ expired: true });
    expect(h.spent()).toBeLessThanOrEqual(12);
  });
});
