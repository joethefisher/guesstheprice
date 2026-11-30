/**
 * Review 4, finding 1: a socket the shell closed stays live until its peer answers the Close frame.
 * workerd keeps it in getWebSockets() (Cloudflare docs: "getWebSockets may still return WebSockets
 * even after ws.close has been called ... The client might send more messages") and delivers what
 * it sends; FakeCtx does the same (a server-closed FakeWs is listed until drop()).
 *
 * The clients here ignore Close frames (zombies). The object is evicted after EVERY event (each runs
 * on a fresh shell that load()s, the worst case for re-attaching), alarms fire on fresh instances.
 * Expected (shell.ts header, "Closing sockets"):
 *   - nothing a closed socket sends is applied, on this instance or after any wake;
 *   - a closed socket's player is detached when it is closed, and no wake re-attaches it, so the
 *     stored drop stands and its deadlines run from it (prune at 60 s, host handed over at 15 s);
 *   - one that keeps sending is cut by ctx.abort() after LATE_MAX frames, so the spend stops
 *     (10,000 frames after a close cost ~1 unit, not 500), and it is barred here for BAR_MS.
 * Finding 3 is at the end: a connect landing on a due timer gets its `welcome` first.
 */
import { describe, expect, it } from "vitest";
import { AbortedError, FakeCtx, FakeWs, T0, connectWs, fixtureDealer } from "../helpers";
import { BAR_MS, LATE_MAX, OpenHouseShell, type ShellDeps } from "../../src/shell";
import { CLOSE, COUNTDOWN_MS, HOST_OFFLINE_MS, LOBBY_OFFLINE_MS, STALE_MS, type ClientMsg, type ServerMsg } from "../../src/protocol";
import type { EngineState } from "../../src/engine";
import type { Player } from "../../src/ticket";

const DAY = 24 * 3600_000;
const IPB = { host: "0aaaa", zed: "0bbbb", guest: "0cccc" } as const;

function house(opts: { evict?: boolean } = {}) {
  const evict = opts.evict ?? true;
  const ctx = new FakeCtx();
  const clock = { now: T0 };
  let n = 0;
  const units: { at: number; u: number; ipb?: string }[] = [];
  const flags = { ipOver: new Set<string>(), hard: false };
  const deps: ShellDeps = {
    now: () => clock.now,
    id: () => `id${++n}`,
    dealer: fixtureDealer(),
    persistResults: false,
    env: "test",
    count: (u, ipb) => units.push({ at: clock.now, u, ipb }),
    ipOver: (ipb) => flags.ipOver.has(ipb),
    hardTripped: async () => flags.hard,
  };
  let shell: OpenHouseShell | null = null;
  let wakes = 0;
  /** one event as workerd runs it: on a fresh instance (evict) or the live one; an abort resets the object */
  const event = async (fn: (s: OpenHouseShell) => Promise<void>): Promise<"ok" | "aborted"> => {
    if (!shell || evict) {
      shell = new OpenHouseShell(ctx, deps);
      wakes++;
      await shell.load();
      await shell.settled();
    }
    try {
      await fn(shell);
      await shell.settled();
      return "ok";
    } catch (e) {
      if (!(e instanceof AbortedError)) throw e;
      shell = null; // workerd drops the instance: the next event constructs a new one
      return "aborted";
    }
  };
  const player = (pk: string, name: string, host = false): Player => ({ code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host });
  /** sockets whose clients heartbeat (the edge answers without waking the object) */
  const beating = new Set<FakeWs>();
  return {
    ctx,
    clock,
    units,
    flags,
    get wakes() {
      return wakes;
    },
    event,
    async join(pk: string, name: string, opts: { host?: boolean; ipb?: string; beat?: boolean } = {}): Promise<FakeWs> {
      const ws = new FakeWs();
      await event(async (s) => void (await connectWs(s, ws, player(pk, name, opts.host), true, opts.ipb)));
      if (opts.beat ?? true) beating.add(ws);
      return ws;
    },
    /** a frame from the client: delivered only while workerd still has the socket */
    async send(ws: FakeWs, m: ClientMsg | string): Promise<"ok" | "aborted" | "not delivered"> {
      if (ws.gone) return "not delivered";
      return event((s) => s.message(ws, typeof m === "string" ? m : JSON.stringify(m)));
    },
    silence(ws: FakeWs) {
      beating.delete(ws);
    },
    async advance(ms: number) {
      const until = clock.now + ms;
      for (let i = 0; i < 10_000; i++) {
        const at = ctx.storage.alarm;
        if (at === null || at > until) break;
        clock.now = Math.max(clock.now, at);
        for (const s of beating) if (!s.closedWith) s.hb = clock.now;
        ctx.storage.alarm = null; // fired: gone before the handler runs
        await event((s) => s.alarm());
      }
      clock.now = until;
      for (const s of beating) if (!s.closedWith) s.hb = clock.now;
    },
    stored: () => ctx.storage.map.get("state") as EngineState | undefined,
    spent: (from = -Infinity) => units.filter((x) => x.at >= from).reduce((t, x) => t + x.u, 0),
  };
}

const rosterOf = (m: { players: { name: string; isHost: boolean; connected: boolean }[] }) => m.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`).join(",");
const playersFrames = (ws: FakeWs, from = 0) => ws.msgs().slice(from).filter((m): m is Extract<ServerMsg, { type: "players" }> => m.type === "players");

/** host + Zed (the zombie-to-be), both in the lobby */
async function lobby(h: ReturnType<typeof house>) {
  const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
  const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
  return { a, z, zid: z.last("welcome")!.you, aid: a.last("welcome")!.you };
}

/** flood until the shell closes Zed 4029 (burst 10); returns the frames sent */
async function floodToClose(h: ReturnType<typeof house>, z: FakeWs) {
  let i = 0;
  while (!z.closedWith && i < 50) await h.send(z, { type: "ping", t: i++ });
  return i;
}

describe("review 4: a client that ignores Close frames", () => {
  it("after its 4029 close nothing it sends is applied (15 renames over 5 min, a wake before each), and it is cut at LATE_MAX", async () => {
    const h = house();
    const { a, z, zid } = await lobby(h);
    // a housemate on Zed's network (same address)
    const c = await h.join("a:casey", "Casey", { ipb: IPB.zed });
    await floodToClose(h, z);
    expect(z.closedWith).toMatchObject({ code: CLOSE.rateLimited, reason: "rate limited" });
    expect(c.closedWith).toBeNull();
    // detached when closed: the host sees Zed offline at once, and the drop is stored
    expect(rosterOf(a.last("players")!)).toBe("Avery*,Zed(off),Casey");
    const closedAt = h.clock.now;
    expect(h.stored()!.players.find((p) => p.id === zid)!.offlineSince).toBe(closedAt);
    expect(h.ctx.getWebSockets()).toContain(z); // CLOSING: still listed, as on workerd

    const before = a.sent.length;
    const outcomes: string[] = [];
    for (let i = 1; i <= 15; i++) {
      await h.advance(20_000);
      outcomes.push(await h.send(z, { type: "rename", name: `Ghost${i}` }));
    }
    expect(outcomes.every((o) => o === "ok")).toBe(true); // delivered by workerd (still listed) ...
    const after = a.msgs().slice(before);
    expect(after.some((m) => m.type === "players" && m.players.some((p) => p.name.startsWith("Ghost")))).toBe(false); // ... applied: never
    // the stored drop stood through 15 wakes: Zed was pruned 60 s after the close, not re-dated
    expect(h.stored()!.players.map((p) => p.name)).toEqual(["Avery", "Casey"]);
    expect(playersFrames(a, before).map(rosterOf)).toEqual(["Avery*,Casey"]);
    expect(h.ctx.aborts).toEqual([]);

    // it keeps talking: the LATE_MAX-th frame after its close resets the object, which cuts it
    let late = 1 + 15; // the flood's closing frame does not count; one ping after it did not happen
    let res: string = "ok";
    while (res === "ok") {
      res = await h.send(z, { type: "ping", t: late });
      late++;
    }
    expect(res).toBe("aborted");
    expect(h.ctx.aborts).toEqual(["a closed socket kept sending"]);
    expect(z.gone).toBe(true);
    expect(await h.send(z, { type: "rename", name: "StillHere" })).toBe("not delivered");
    expect(c.gone).toBe(true); // the reset cut every socket
    // barred here for BAR_MS: Zed's key from anywhere, and NEW keys from Zed's address
    const z2 = await h.join("a:zed", "Zed", { ipb: IPB.guest });
    expect(z2.closedWith).toMatchObject({ code: CLOSE.rateLimited });
    const z3 = await h.join("a:zed-new-key", "Zed2", { ipb: IPB.zed });
    expect(z3.closedWith).toMatchObject({ code: CLOSE.rateLimited });
    // the players already here get straight back in: the host to the same seat, and the housemate
    // behind Zed's address too
    const a2 = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    expect(a2.closedWith).toBeNull();
    expect(a2.last("welcome")!.snapshot.hostId).toBe(a2.last("welcome")!.you);
    const c2 = await h.join("a:casey", "Casey", { ipb: IPB.zed });
    expect(c2.closedWith).toBeNull();
    expect(c2.last("welcome")!.you).toBe(c.last("welcome")!.you);
    h.clock.now += BAR_MS + 1;
    const z4 = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    expect(z4.closedWith).toBeNull();
    expect(z4.last("welcome")).toBeDefined();
  });

  for (const kind of ["rate limit (4029)", "IP share (4029 daily limit)", "hard fuse (4503)"] as const) {
    it(`${kind}: 10,000 frames after the close cost ~1 unit (were 500), not one applied`, async () => {
      const h = house();
      const { a, z } = await lobby(h);
      if (kind.startsWith("rate")) await floodToClose(h, z);
      else {
        if (kind.startsWith("IP")) h.flags.ipOver.add(IPB.zed);
        else h.flags.hard = true;
        await h.send(z, { type: "ping", t: 0 });
      }
      const code = kind.startsWith("hard") ? CLOSE.break : CLOSE.rateLimited;
      expect(z.closedWith).toMatchObject({ code });
      const i0 = h.units.length;
      const u0 = h.spent();
      const before = a.sent.length;
      const outcomes = new Map<string, number>();
      for (let i = 0; i < 10_000; i++) {
        if (i % 100 === 0) h.clock.now += 1_000; // ~100 frames a second
        const o = await h.send(z, i % 2 ? { type: "rename", name: `Ghost${i}` } : { type: "ping", t: i });
        outcomes.set(o, (outcomes.get(o) ?? 0) + 1);
      }
      const spent = h.spent() - u0;
      console.log(`[closing] ${kind}: 10,000 frames after the close → ${JSON.stringify(Object.fromEntries(outcomes))}, ${spent.toFixed(2)} units`);
      expect(outcomes.get("ok")).toBe(LATE_MAX - 1);
      expect(outcomes.get("aborted")).toBe(1);
      expect(outcomes.get("not delivered")).toBe(10_000 - LATE_MAX);
      // LATE_MAX frames (1/20 unit each) and the bar's one row
      expect(spent).toBeLessThanOrEqual(LATE_MAX / 20 + 1);
      expect(a.msgs().slice(before).some((m) => m.type === "players" && m.players.some((p) => p.name.startsWith("Ghost")))).toBe(false);
      expect(h.units.slice(i0).filter((x) => x.ipb === IPB.zed).reduce((t, x) => t + x.u, 0)).toBeCloseTo(spent, 5); // all on Zed's bucket
    });
  }

  it("a 4010-swept host that never answers is replaced on schedule (host at +15 s, pruned at +60 s, not 180 s), and a day after costs a handful of units", async () => {
    const h = house();
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const b = await h.join("a:guest", "Blake", { ipb: IPB.guest });
    const aid = a.last("welcome")!.you;
    const bid = b.last("welcome")!.you;
    h.silence(a); // the host's connection goes half-open: no frames, no heartbeats, and it never answers a close
    await h.advance(STALE_MS + 1_000);
    const t0 = h.clock.now;
    await h.send(b, { type: "ping", t: 1 }); // the object runs: sweep closes the silent socket
    expect(a.closedWith).toMatchObject({ code: CLOSE.stale });
    expect(a.gone).toBe(false); // a zombie: listed for ever
    const sweptAt = h.clock.now;
    expect(h.stored()!.players.find((p) => p.id === aid)!.offlineSince).toBe(sweptAt);
    const from = b.sent.length;
    const u0 = h.spent();
    await h.advance(HOST_OFFLINE_MS + 1_000);
    expect(h.stored()!.hostId).toBe(bid); // handed over 15 s after the sweep
    await h.advance(LOBBY_OFFLINE_MS - HOST_OFFLINE_MS);
    expect(h.stored()!.players.map((p) => p.id)).toEqual([bid]); // pruned 60 s after the sweep
    const frames = playersFrames(b, from).map((m) => rosterOf(m));
    expect(frames).toEqual(["Avery(off),Blake*", "Blake*"]);
    await h.advance(DAY - (h.clock.now - T0) - 60_000);
    expect(playersFrames(b, from)).toHaveLength(2); // nothing re-dated, no frame per wake
    const day = h.spent() - u0;
    console.log(`[closing] swept zombie host: hostId→guest at +${HOST_OFFLINE_MS / 1000} s, pruned at +60 s; ${day.toFixed(1)} units in the next ${((h.clock.now - t0) / 3600_000).toFixed(1)} h, ${h.wakes} wakes`);
    expect(day).toBeLessThan(10);
    expect(h.ctx.getWebSockets()).toContain(a); // never sent anything: listed, harmless, never cut
  });

  it("a 4010-swept guest that never answers: pruned at +60 s and never re-attached over a day of wakes", async () => {
    const h = house();
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    h.silence(z);
    await h.advance(STALE_MS + 1_000);
    await h.send(a, { type: "ping", t: 1 });
    expect(z.closedWith).toMatchObject({ code: CLOSE.stale });
    const from = a.sent.length;
    const sweptAt = h.clock.now;
    await h.advance(LOBBY_OFFLINE_MS - 1_000);
    expect(h.stored()!.players.map((p) => p.name)).toEqual(["Avery", "Zed"]);
    await h.advance(2_000);
    expect(h.stored()!.players.map((p) => p.name)).toEqual(["Avery"]);
    expect(h.clock.now - sweptAt).toBeLessThanOrEqual(LOBBY_OFFLINE_MS + 1_000);
    await h.advance(DAY / 2);
    expect(playersFrames(a, from).map(rosterOf)).toEqual(["Avery*"]);
  });

  it("an engine close (a kicked guest who ignores it) is marked too: no wake brings it back, nothing it sends lands", async () => {
    const h = house();
    const { a, z, zid } = await lobby(h);
    h.clock.now += 1_000;
    await h.send(a, { type: "kick", playerId: zid });
    expect(z.closedWith).toMatchObject({ code: CLOSE.kicked });
    const before = a.sent.length;
    for (let i = 0; i < 5; i++) {
      h.clock.now += 2_000;
      await h.send(z, { type: "rename", name: `Ghost${i}` });
    }
    expect(a.msgs().slice(before).some((m) => m.type === "players")).toBe(false);
    expect(h.stored()!.players.map((p) => p.name)).toEqual(["Avery"]);
  });

  it("the replaced tab (4009) that ignores its close: the new tab keeps the seat through wakes; the old one's frames are dropped", async () => {
    const h = house();
    const { a, z, zid } = await lobby(h);
    const z2 = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    expect(z.closedWith).toMatchObject({ code: CLOSE.replaced });
    expect(z2.last("welcome")!.you).toBe(zid);
    h.clock.now += 5_000;
    await h.send(z, { type: "rename", name: "OldTab" });
    h.clock.now += 5_000;
    await h.send(z2, { type: "rename", name: "NewTab" });
    expect(rosterOf(a.last("players")!)).toBe("Avery*,NewTab");
    expect(a.msgs().some((m) => m.type === "players" && m.players.some((p) => p.name === "OldTab"))).toBe(false);
  });

  it("FakeCtx lists closing sockets as workerd does, until the peer answers", async () => {
    const h = house({ evict: false });
    const { z } = await lobby(h);
    await floodToClose(h, z);
    expect(h.ctx.getWebSockets()).toContain(z);
    z.drop(1000); // the peer answers
    expect(h.ctx.getWebSockets()).not.toContain(z);
    expect(await h.send(z, { type: "ping", t: 1 })).toBe("not delivered");
  });
});

describe("review 4, finding 3: a connect landing on a due timer", () => {
  it("gets its welcome first, with the timer's outcome in the snapshot (no frame before it)", async () => {
    const h = house({ evict: false });
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    await h.join("a:guest", "Blake", { ipb: IPB.guest });
    h.clock.now += 1_000;
    await h.send(a, { type: "start" });
    // the deal lands (fixture dealer) during the countdown; the countdown ends while the alarm
    // has not fired yet, and a third player connects at that moment
    expect(h.stored()!.timers.countdownEnd).toBeDefined();
    h.clock.now = h.stored()!.timers.countdownEnd! + 5;
    const c = await h.join("a:late", "Casey", { ipb: IPB.zed });
    const first = c.msgs()[0];
    expect(first.type).toBe("welcome");
    if (first.type !== "welcome") return;
    expect(first.snapshot.phase).toBe("round");
    expect(c.msgs().filter((m) => m.type === "round_start")).toHaveLength(0); // already in the snapshot
    // the players who were there got the round start
    expect(a.msgs().some((m) => m.type === "round_start")).toBe(true);
    void COUNTDOWN_MS;
  });
});
