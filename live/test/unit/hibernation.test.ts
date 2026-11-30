/**
 * Hibernation, worst case (review 2, findings 1 and 2): the Durable Object is evicted from memory
 * after EVERY event. Each event (a connect, a message, a close, an alarm) runs on a fresh
 * OpenHouseShell that load()s from storage plus the sockets still open (their attachments), as
 * workerd does after an idle eviction. An alarm is cleared before its wake runs (on Cloudflare,
 * getAlarm() is null inside the handler unless it was set again). That is the worst case: on
 * workerd the constructor's load() still sees the pending alarm and only the handler sees null
 * (measured with `wrangler dev`, review 3); shell.alarm() sets the next alarm once either way.
 * Clients heartbeat: the edge answers them (ws.hb) without waking the object.
 *
 * Closing sockets: whether workerd still lists a socket in getWebSockets() during the wake its
 * close event causes is not something the shell may depend on, so drops run both ways.
 *
 * Review 3 (the presence invariant, shell.ts persist()): every drop and every reconnect that
 * clears one is written, so a wake or a restart never acts on a stale `offlineSince` /
 * `emptySince`. Its three repros are in "review 3" below.
 */
import { describe, expect, it } from "vitest";
import { FakeCtx, FakeWs, T0, connectWs, fixtureDealer } from "../helpers";
import { OpenHouseShell, type ShellDeps } from "../../src/shell";
import { COUNTDOWN_MS, DEAL_DEADLINE_MS, HOST_OFFLINE_MS, IDLE_EXPIRE_MS, LOBBY_OFFLINE_MS, MAX_AGE_MS, type ClientMsg, type ServerMsg } from "../../src/protocol";
import type { EngineState } from "../../src/engine";
import type { Dealer } from "../../src/dealer";
import type { Player } from "../../src/ticket";

const DAY = 24 * 3600_000;

function hib(opts: { dealer?: Dealer } = {}) {
  const ctx = new FakeCtx();
  const clock = { now: T0 };
  let n = 0;
  const units: { at: number; u: number }[] = [];
  let wakes = 0;
  const deps: ShellDeps = {
    now: () => clock.now,
    id: () => `id${++n}`,
    dealer: opts.dealer ?? fixtureDealer(),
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
  /**
   * one event on a freshly woken instance: nothing from the previous one survives. `settle: false`
   * = the instance is evicted with its dealer call still in flight (the call is lost).
   */
  const event = async (fn: (s: OpenHouseShell) => Promise<void>, settle = true) => {
    const s = new OpenHouseShell(ctx, deps);
    wakes++;
    await s.load();
    await fn(s);
    if (settle) await s.settled();
    return s;
  };
  const player = (pk: string, name: string, host: boolean): Player => ({ code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host });
  const open = () => ctx.sockets.filter((s) => !s.closedWith && !s.gone) as Ws[];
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
      await event(async (s) => void (await connectWs(s, ws, player(pk, name, host), true)));
      return ws;
    },
    send: (ws: Ws, m: ClientMsg, settle = true) => event((s) => s.message(ws, JSON.stringify(m)), settle),
    /** the client goes away; workerd delivers webSocketClose (waking the object) */
    async drop(ws: Ws, listedDuringWake: boolean) {
      if (!listedDuringWake) ws.drop();
      await event(async (s) => {
        if (listedDuringWake) ws.drop();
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
    const a2 = await h.join("u:host", "Avery", true); // ... and so is the reconnect that clears it
    expect(a2.last("welcome")!.you).toBe(hostId);
    expect(h.stored()!.players[0].offlineSince).toBeNull();
    expect(h.stored()!.timers.lobbyPrune).toBeUndefined();
    await h.advance(70_000); // the prune alarm the drop set fires early on a fresh instance: nothing due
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

  // Bites the engine's resume-before-timers order (engine.ts reduce): with it reverted (timers
  // fired first, then onResume), the deal-deadline wake below sends nobody the lobby snapshot,
  // because storage holds no socket ids and nobody is on a socket until resume runs.
  it("finding 1, mid-game: the host refreshes in the countdown and the deal never lands; the deadline wake puts every live socket (the host's new one too) back in the lobby; then a refresh mid-round doesn't move host and the round still reveals to everyone", async () => {
    let deals = 0;
    const fixture: Dealer = fixtureDealer();
    // the first deal hangs: its instance is evicted with the call in flight (the call is lost)
    const dealer: Dealer = {
      deal: (req, sig) => (++deals === 1 ? new Promise(() => {}) : fixture.deal(req, sig)),
      postResults: (p, sig) => fixture.postResults(p, sig),
      postStatus: (p, sig) => fixture.postStatus(p, sig),
    };
    const h = hib({ dealer });
    const a = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    const hostId = a.last("welcome")!.you;
    await h.send(a, { type: "set_settings", settings: { rounds: 2, timerSec: 30 } });
    await h.send(a, { type: "start" }, false);
    expect(h.stored()!.phase).toBe("countdown");
    h.clock.now += 1_000;
    await h.drop(a, listed); // the refresh, in the countdown
    h.clock.now += 1_000;
    let a2 = await h.join("u:host", "Avery", true);
    const tRefresh = h.clock.now;
    await h.advance(DEAL_DEADLINE_MS); // countdownEnd (not dealt: nothing), then the deal deadline
    expect(h.stored()!.phase).toBe("lobby");
    for (const w of [a2, b]) {
      const since = w.timed().filter((f) => f.at > tRefresh).map((f) => (f.msg.type === "error" ? `error:${f.msg.code}` : f.msg.type === "snapshot" ? `snapshot:${f.msg.phase}` : f.msg.type));
      expect(since).toEqual(["error:deal_failed", "snapshot:lobby"]);
    }
    expect(h.stored()!.hostId).toBe(hostId);
    // a second start deals; a refresh mid-round: the host check doesn't move host
    await h.send(a2, { type: "start" });
    await h.advance(COUNTDOWN_MS);
    expect(b.last("round_start")!.n).toBe(1);
    h.clock.now += 2_000;
    await h.drop(a2, listed); // host check for +15 s
    h.clock.now += 1_000;
    a2 = await h.join("u:host", "Avery", true);
    await h.advance(40_000); // the early host-check alarm, then roundEnd, each on a fresh instance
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

/**
 * Review 3, finding 1: skipping the write of a reconnect left a stale drop in storage, and the
 * next wake or restart acted on it. The presence invariant (shell.ts persist()) writes every
 * presence change, so each of these reads the presence storage really had.
 */
describe("review 3: presence facts are written whenever they change", () => {
  for (const first of ["guest", "host"] as const) {
    it(`(a) the host refreshes, 70 s later the worker restarts, the ${first} reconnects first: the host keeps the seat and the host role`, async () => {
      const h = hib();
      const t0 = h.clock.now;
      const a = await h.join("u:host", "Avery", true);
      const b = await h.join("a:b", "Blake");
      const hostId = a.last("welcome")!.you;
      const guestId = b.last("welcome")!.you;
      h.clock.now = t0 + 5_000;
      await h.drop(a, true); // the refresh ...
      h.clock.now = t0 + 6_000;
      await h.join("u:host", "Avery", true); // ... and its reconnect, written
      expect(h.stored()!.players.find((p) => p.id === hostId)!.offlineSince).toBeNull();
      await h.advance(70_000);
      h.ctx.restart(); // a deploy: every socket gone, no close events
      h.clock.now += 1_000;
      const order = first === "guest" ? (["a:b", "u:host"] as const) : (["u:host", "a:b"] as const);
      const back: Record<string, Awaited<ReturnType<typeof h.join>>> = {};
      for (const pk of order) {
        back[pk] = await h.join(pk, pk === "u:host" ? "Avery" : "Blake", pk === "u:host");
        h.clock.now += 1_000;
      }
      expect(back["u:host"].last("welcome")!.you).toBe(hostId);
      expect(back["a:b"].last("welcome")!.you).toBe(guestId);
      expect(back["u:host"].last("welcome")!.snapshot.hostId).toBe(hostId);
      expect(h.stored()!.hostId).toBe(hostId);
      expect(back["a:b"].msgs().filter((m) => m.type === "host")).toEqual([]);
      // and nobody is pruned or replaced later on
      await h.advance(LOBBY_OFFLINE_MS + HOST_OFFLINE_MS);
      expect(ids(h.stored())).toEqual([hostId, guestId]);
      expect(h.stored()!.hostId).toBe(hostId);
    });
  }

  it("(b) a solo host refreshes once, sits connected 3 h, then the worker restarts: not expired, same seat", async () => {
    const h = hib();
    const t0 = h.clock.now;
    const a = await h.join("u:host", "Avery", true);
    const hostId = a.last("welcome")!.you;
    h.clock.now = t0 + 5_000;
    await h.drop(a, true); // empty: emptySince written ...
    expect(h.stored()!.emptySince).toBe(t0 + 5_000);
    h.clock.now = t0 + 6_000;
    await h.join("u:host", "Avery", true); // ... and cleared by the reconnect, written
    expect(h.stored()!.emptySince).toBeNull();
    await h.advance(3 * 3600_000);
    expect(h.stored()!.expired).toBe(false);
    h.ctx.restart();
    h.clock.now += 1_000;
    const a3 = await h.join("u:host", "Avery", true);
    expect(a3.closedWith).toBeNull();
    expect(a3.last("welcome")!.you).toBe(hostId);
    expect(h.stored()).toMatchObject({ expired: false, emptySince: null });
    // the restart's wake dated the drop at the wake: the idle clock runs from there, not from t0+5 s
    a3.drop();
    await h.event((s) => s.close(a3));
    await h.advance(IDLE_EXPIRE_MS - 1);
    expect(h.stored()!.expired).toBe(false);
    await h.advance(1);
    expect(h.stored()!.expired).toBe(true);
  });

  it("(b') the same solo host, 3 h later the socket blips (no restart): not expired, same seat", async () => {
    for (const listed of [true, false]) {
      const h = hib();
      const t0 = h.clock.now;
      const a = await h.join("u:host", "Avery", true);
      const hostId = a.last("welcome")!.you;
      h.clock.now = t0 + 5_000;
      await h.drop(a, true);
      h.clock.now = t0 + 6_000;
      const a2 = await h.join("u:host", "Avery", true);
      await h.advance(3 * 3600_000);
      await h.drop(a2, listed);
      expect(h.stored()!.expired).toBe(false);
      h.clock.now += 2_000;
      const a3 = await h.join("u:host", "Avery", true);
      expect(a3.closedWith).toBeNull();
      expect(a3.last("welcome")!.you).toBe(hostId);
    }
  });

  for (const listed of [true, false]) {
    it(`(c) a guest drops, reconnects, drops again 22 s after the first drop: pruned 60 s after the SECOND drop (closing socket ${listed ? "listed" : "gone"} during its wake)`, async () => {
      const h = hib();
      const t0 = h.clock.now;
      const a = await h.join("u:host", "Avery", true);
      let b = await h.join("a:b", "Blake");
      const bId = b.last("welcome")!.you;
      h.clock.now = t0 + 1_000;
      await h.drop(b, listed); // drop 1: prune alarm at t0 + 61 s
      h.clock.now = t0 + 5_000;
      b = await h.join("a:b", "Blake");
      expect(b.last("welcome")!.you).toBe(bId);
      h.clock.now = t0 + 23_000;
      await h.drop(b, listed); // drop 2, inside drop 1's window
      expect(h.stored()!.players.find((p) => p.id === bId)!.offlineSince).toBe(t0 + 23_000);
      await h.advance(t0 + 83_000 - 1 - h.clock.now); // drop 1's deadline (t0 + 61 s) passes on a wake
      expect(ids(h.stored())).toContain(bId);
      await h.advance(1);
      expect(ids(h.stored())).not.toContain(bId);
      const frames = a.timed().filter((f) => f.msg.type === "players").map((f) => [f.at - t0, rosterOf(f.msg as Extract<ServerMsg, { type: "players" }>)]);
      expect(frames).toEqual([
        [0, ["Avery*", "Blake"]],
        [1_000, ["Avery*", "Blake(off)"]],
        [5_000, ["Avery*", "Blake"]],
        [23_000, ["Avery*", "Blake(off)"]],
        [83_000, ["Avery*"]],
      ]);
    });
  }
});

describe("review 3, finding 2: an alarm wake sets the alarm once", () => {
  it("the host-check wake (the host moves, the lobby prune stays pending): 1 state row + 1 setAlarm", async () => {
    const h = hib();
    const t0 = h.clock.now;
    const a = await h.join("u:host", "Avery", true);
    const b = await h.join("a:b", "Blake");
    h.clock.now = t0 + 5_000;
    await h.drop(a, true); // host check at +15 s, lobby prune at +60 s
    const rows = h.ctx.storage.rowsWritten;
    const sets = h.ctx.storage.alarmSets;
    await h.advance(HOST_OFFLINE_MS); // getAlarm() is null in the handler: load() re-arms, alarm() must not again
    expect(h.stored()!.hostId).toBe(b.last("welcome")!.you);
    expect(h.ctx.storage.alarmSets - sets).toBe(1);
    expect(h.ctx.storage.rowsWritten - rows).toBe(2);
    expect(h.ctx.storage.alarm).toBe(t0 + 5_000 + LOBBY_OFFLINE_MS);
    // the prune wake still comes, on time
    await h.advance(LOBBY_OFFLINE_MS - HOST_OFFLINE_MS);
    expect(ids(h.stored())).toEqual([b.last("welcome")!.you]);
  });

  it("an early wake with nothing due writes no state and sets the alarm once", async () => {
    const h = hib();
    const t0 = h.clock.now;
    await h.join("u:host", "Avery", true);
    let b = await h.join("a:b", "Blake");
    h.clock.now = t0 + 1_000;
    await h.drop(b, true); // prune alarm at +61 s
    h.clock.now = t0 + 2_000;
    b = await h.join("a:b", "Blake");
    const rows = h.ctx.storage.rowsWritten;
    const sets = h.ctx.storage.alarmSets;
    await h.advance(60_000); // the alarm fires early: nothing due, re-armed for the max age
    expect(h.ctx.storage.alarmSets - sets).toBe(1);
    expect(h.ctx.storage.rowsWritten - rows).toBe(1);
    expect(h.ctx.storage.alarm).toBe(t0 + MAX_AGE_MS);
  });
});
