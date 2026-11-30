/**
 * Review 5 (issue #19, the two MAJORs), on the shell with a fake ctx. The object is evicted after
 * EVERY event (each runs on a fresh shell that load()s), and ctx.abort() resets it as workerd does
 * (every socket cut, memory dropped, storage kept). Ported from the reviewer's probes.
 *
 *  1. The reset loop. A barred client used to be ACCEPTED, then closed 4029: its 20 late frames
 *     reset the object again and renewed the bar (6/6 on workerd, a kicked guest 5/5). Now every
 *     connect-time refusal is decided before ctx.acceptWebSocket, so a refused client never has a
 *     socket in the object (connectWs: the Worker answers it on its own socket, FakeWs.refuse).
 *  2. A reset mid-round forfeited the round: the first player back, if locked, was "every connected
 *     player" and revealed it; everyone else scored 0 (one address with spare identities took all
 *     5 rounds). Now a wake that finds stored-online players without a socket holds the early
 *     reveal RESUME_GRACE_MS for them; the round timer still ends the round on time.
 */
import { describe, expect, it } from "vitest";
import { AbortedError, FakeCtx, FakeWs, T0, connectWs, fixtureDealer } from "../helpers";
import { BAR_MS, LATE_MAX, NEW_HOUSE_RESERVE, OpenHouseShell, RESET_RESERVE_PER_SOCKET, type ShellDeps } from "../../src/shell";
import { FixedWindowLimiter, ipBucket, ipDailyCap, ipKey, route, type RouterEnv } from "../../src/router";
import { BILLED_MSGS_PER_REQUEST, FuseClient, FuseCounter, NEW_GAME_SHARE, utcDay, type FuseStubNs } from "../../src/fuse";
import { KillSwitch } from "../../src/killswitch";
import { refusalResponse, type Refusal } from "../../src/refusal";
import { signTicket } from "../../src/ticket";
import { CLOSE, GUESS_GRACE_MS, IDLE_EXPIRE_MS, MAX_PLAYERS, RECONNECT_HANDSHAKE_MS, RECONNECT_MAX_DELAY_MS, RESUME_GRACE_MS, REVEAL_MS, type ClientMsg } from "../../src/protocol";
import type { EngineState } from "../../src/engine";
import type { Player } from "../../src/ticket";

const IPB = { host: "0aaaa", zed: "0bbbb", g1: "0cccc", g2: "0dddd", g3: "0eeee", evil: "0ffff" } as const;

function house(opts: { evict?: boolean } = {}) {
  const evict = opts.evict ?? true;
  const ctx = new FakeCtx();
  const clock = { now: T0 };
  let n = 0;
  const units: { at: number; u: number; ipb?: string; reserved?: boolean }[] = [];
  const deps: ShellDeps = {
    now: () => clock.now,
    id: () => `id${++n}`,
    dealer: fixtureDealer(),
    persistResults: false,
    env: "test",
    count: (u, ipb) => units.push({ at: clock.now, u, ipb }),
    reserve: (u, ipb) => units.push({ at: clock.now, u, ipb, reserved: true }),
    ipOver: () => false,
    hardTripped: async () => false,
  };
  let shell: OpenHouseShell | null = null;
  /** one event as workerd runs it; a reset drops the instance */
  const event = async (fn: (s: OpenHouseShell) => Promise<void>): Promise<"ok" | "aborted"> => {
    if (!shell || evict) {
      shell = new OpenHouseShell(ctx, deps);
      await shell.load();
      await shell.settled();
    }
    try {
      await fn(shell);
      await shell.settled();
      return "ok";
    } catch (e) {
      if (!(e instanceof AbortedError)) throw e;
      shell = null;
      return "aborted";
    }
  };
  const player = (pk: string, name: string, host = false): Player => ({ code: "K7Q4XM", pk, name, si: pk.startsWith("u:"), host });
  /** the edge answers every live socket's heartbeat */
  const beat = () => {
    for (const s of ctx.sockets) if (!s.closedWith) s.hb = clock.now;
  };
  const h = {
    ctx,
    clock,
    units,
    event,
    async join(pk: string, name: string, o: { host?: boolean; ipb?: string; acceptNew?: boolean } = {}): Promise<FakeWs> {
      const ws = new FakeWs();
      await event(async (s) => void (await connectWs(s, ws, player(pk, name, o.host), o.acceptNew ?? true, o.ipb)));
      return ws;
    },
    /** a frame from the client: delivered only while workerd has a socket for it */
    async send(ws: FakeWs, m: ClientMsg | string): Promise<"ok" | "aborted" | "not delivered"> {
      if (ws.gone) return "not delivered";
      return event((s) => s.message(ws, typeof m === "string" ? m : JSON.stringify(m)));
    },
    async advance(ms: number) {
      const until = clock.now + ms;
      for (let i = 0; i < 1000; i++) {
        const at = ctx.storage.alarm;
        if (at === null || at > until) break;
        clock.now = Math.max(clock.now, at);
        beat();
        ctx.storage.alarm = null;
        await event((s) => s.alarm());
      }
      clock.now = until;
      beat();
    },
    stored: () => ctx.storage.map.get("state") as EngineState | undefined,
    reservedOn: (ipb: string, from = 0) => units.slice(from).filter((x) => x.reserved && x.ipb === ipb).reduce((t, x) => t + x.u, 0),
  };
  return h;
}
type H = ReturnType<typeof house>;

/** flood until the shell closes it 4029 (burst 10) */
async function flood(h: H, z: FakeWs) {
  let i = 0;
  while (!z.closedWith && i < 50) await h.send(z, { type: "ping", t: i++ });
}
/** frames after a close, until the socket is cut or `max` sent */
async function late(h: H, z: FakeWs, max = LATE_MAX + 5) {
  let res = "ok";
  let sent = 0;
  while (res === "ok" && sent < max) res = await h.send(z, { type: "ping", t: sent++ });
  return { res, sent };
}
/** the first reset: a real player floods to its 4029, then keeps sending */
async function reset(h: H, z: FakeWs) {
  await flood(h, z);
  expect(z.closedWith).toMatchObject({ code: CLOSE.rateLimited });
  const r = await late(h, z);
  expect(r.res).toBe("aborted");
}

describe("review 5, MAJOR 1: every connect-time refusal is decided before the socket is accepted", () => {
  /** one refusal: returned, never accepted (not listed, can't send), nothing written, nobody told */
  async function expectRefusedBeforeAccept(h: H, join: () => Promise<FakeWs>, code: number, frames: string[]) {
    const listed = h.ctx.sockets.length;
    const rows = h.ctx.storage.rowsWritten;
    const others = h.ctx.sockets.map((s) => s.sent.length);
    const ws = await join();
    expect(ws.refused, "refused").toMatchObject({ code });
    expect(ws.msgs().map((m) => (m.type === "error" ? `error ${m.code}` : m.type))).toEqual(frames);
    expect(h.ctx.sockets).toHaveLength(listed); // never accepted
    expect(h.ctx.sockets).not.toContain(ws);
    expect(h.ctx.storage.rowsWritten).toBe(rows); // nothing written
    expect(h.ctx.sockets.map((s) => s.sent.length)).toEqual(others); // nobody else heard of it
    for (let i = 0; i < LATE_MAX + 5; i++) expect(await h.send(ws, { type: "ping", t: i })).toBe("not delivered");
    expect(h.ctx.aborts).toHaveLength(0);
    return ws;
  }

  it("taking a break: storage this build can't read, or an unknown code while new open houses are off", async () => {
    const h = house();
    h.ctx.storage.map.set("state", { v: 999, code: "K7Q4XM" });
    await expectRefusedBeforeAccept(h, () => h.join("u:host", "Avery", { host: true }), CLOSE.break, ["error break"]);
    const h2 = house();
    await expectRefusedBeforeAccept(h2, () => h2.join("u:host", "Avery", { host: true, acceptNew: false }), CLOSE.break, ["error break"]);
    expect(h2.stored()).toBeUndefined();
  });

  it("kicked (banned for the open house's life), full (the 13th), ended (tombstone), and ended by a due expiry the alarm hasn't run yet", async () => {
    const h = house();
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const g = await h.join("a:guest", "Blake", { ipb: IPB.g1 });
    await h.send(a, { type: "kick", playerId: g.last("welcome")!.you });
    g.drop(1000);
    await expectRefusedBeforeAccept(h, () => h.join("a:guest", "Blake", { ipb: IPB.g1 }), CLOSE.kicked, ["kicked"]);
    for (let i = 1; i < MAX_PLAYERS; i++) await h.join(`a:p${i}`, `P${i}`, { ipb: IPB.g2 });
    expect(h.stored()!.players).toHaveLength(MAX_PLAYERS);
    await expectRefusedBeforeAccept(h, () => h.join("a:thirteen", "Thirteen", { ipb: IPB.g3 }), CLOSE.full, ["error full"]);

    // everyone leaves; 2 h later the idle expiry is due but its alarm hasn't run when a connect
    // lands on the LIVE instance (a fresh one fires due timers in load()): the connect's step ends
    // the open house; refused, and that step is not applied (nothing written: the alarm does it)
    const e = house({ evict: false });
    const solo = await e.join("u:host", "Avery", { host: true, ipb: IPB.host });
    solo.drop(1000);
    await e.event((s) => s.close(solo));
    e.clock.now += IDLE_EXPIRE_MS + 1_000;
    expect(e.ctx.storage.alarm).toBeLessThanOrEqual(e.clock.now);
    await expectRefusedBeforeAccept(e, () => e.join("a:late", "Late", { ipb: IPB.g1 }), CLOSE.gone, ["error expired"]);
    expect(e.stored()!.expired).toBe(false);
    // the alarm (still set) ends it; the tombstone refuses the same way
    await e.advance(0);
    expect(e.stored()!.expired).toBe(true);
    await expectRefusedBeforeAccept(e, () => e.join("u:host", "Avery", { host: true, ipb: IPB.host }), CLOSE.gone, ["error expired"]);
  });

  it("review 5 loop (probe A1): the barred key back 12 times from the same address, LATE_MAX+5 frames each: no reset after the first, nobody cut, the bar not renewed", async () => {
    const h = house();
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const b = await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    await reset(h, z);
    expect(h.ctx.aborts).toHaveLength(1);
    expect([a.gone, b.gone]).toEqual([true, true]); // the first reset cut them
    const barUntil = h.stored()!.shell!.bar!["k:a:zed"];
    expect(barUntil).toBe(h.clock.now + BAR_MS);
    // the honest players come back (partysocket), 2 s after the cut
    h.clock.now += 2_000;
    const a2 = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const b2 = await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    expect([a2.refused, b2.refused]).toEqual([null, null]);
    const heard = [a2.sent.length, b2.sent.length];
    const rows: string[] = [];
    for (let i = 0; i < 12; i++) {
      h.clock.now += 2_000;
      // the same key from the same address, then a fresh key from it: both refused before accept
      for (const [pk, name] of [["a:zed", "Zed"], [`a:zed-new-${i}`, `Zed${i}`]] as const) {
        const zb = await h.join(pk, name, { ipb: IPB.zed });
        expect(zb.refused).toMatchObject({ code: CLOSE.rateLimited, reason: "rate limited" });
        const r = await late(h, zb);
        expect(r).toEqual({ res: "not delivered", sent: 1 });
        rows.push(`${pk}: ${zb.refused!.code} ${r.res}`);
      }
    }
    console.log(`[reset] probe A1, 12 cycles × (same key, new key): aborts=${h.ctx.aborts.length}; host cut=${a2.gone}, guest cut=${b2.gone}; ${[...new Set(rows.map((r) => r.split(": ")[1]))]}`);
    expect(h.ctx.aborts).toHaveLength(1);
    expect([a2.gone, b2.gone, a2.closedWith, b2.closedWith]).toEqual([false, false, null, null]);
    expect([a2.sent.length, b2.sent.length]).toEqual(heard); // not even a players frame
    expect(h.stored()!.shell!.bar!["k:a:zed"]).toBe(barUntil); // never renewed
    // the household behind Zed's address still gets back in; Zed itself after BAR_MS
    h.clock.now = barUntil + 1;
    const z2 = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    expect(z2.refused).toBeNull();
    expect(z2.last("welcome")).toBeDefined();
  });

  it("probe A3: a kicked guest that ignores its close resets the house once; every return is refused before accept (barred, then kicked)", async () => {
    const h = house();
    const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    h.clock.now += 1_000;
    await h.send(a, { type: "kick", playerId: z.last("welcome")!.you });
    expect(z.closedWith).toMatchObject({ code: CLOSE.kicked });
    expect((await late(h, z)).res).toBe("aborted");
    const codes: number[] = [];
    let host = a;
    for (let i = 0; i < 5; i++) {
      h.clock.now += i === 3 ? BAR_MS : 2_000; // the 4th try is after the bar
      if (host.gone) host = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
      const zb = await h.join("a:zed", "Zed", { ipb: IPB.zed });
      codes.push(zb.refused!.code);
      expect((await late(h, zb)).res).toBe("not delivered");
      expect(host.gone).toBe(false);
    }
    console.log(`[reset] probe A3: kicked zombie: aborts=${h.ctx.aborts.length}; its returns: ${codes.join(",")}`);
    expect(h.ctx.aborts).toHaveLength(1);
    expect(codes).toEqual([CLOSE.rateLimited, CLOSE.rateLimited, CLOSE.rateLimited, CLOSE.kicked, CLOSE.kicked]);
  });

  it("a reset reserves the other players' reconnects on the offender's bucket (RESET_RESERVE_PER_SOCKET each), on nobody else's", async () => {
    const h = house();
    const honest = [await h.join("u:host", "Avery", { host: true, ipb: IPB.host })];
    for (let i = 1; i < 8; i++) honest.push(await h.join(`a:g${i}`, `G${i}`, { ipb: IPB.g1 }));
    const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
    const from = h.units.length;
    await reset(h, z);
    expect(honest.every((w) => w.gone)).toBe(true);
    expect(h.reservedOn(IPB.zed, from)).toBe(RESET_RESERVE_PER_SOCKET * 8);
    expect(h.reservedOn(IPB.host, from) + h.reservedOn(IPB.g1, from)).toBe(0);
  });
});

/** host + Blake + Casey + Zed; a 45 s round 1 is open; Blake locks 3 s in */
async function midRound(h: H, settings: Record<string, unknown> = {}) {
  const a = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
  const b = await h.join("a:blake", "Blake", { ipb: IPB.g1 });
  const c = await h.join("a:casey", "Casey", { ipb: IPB.g2 });
  const z = await h.join("a:zed", "Zed", { ipb: IPB.zed });
  h.clock.now += 1_000;
  if (Object.keys(settings).length) await h.send(a, { type: "set_settings", settings } as ClientMsg);
  await h.send(a, { type: "start" });
  await h.advance(4_000);
  expect(h.stored()!.phase).toBe("round");
  h.clock.now += 3_000;
  await h.send(b, { type: "guess", n: 1, value: 400_000 });
  expect(h.stored()!.phase).toBe("round");
  return { a, b, c, z, ids: { a: a.last("welcome")!.you, b: b.last("welcome")!.you, c: c.last("welcome")!.you, z: z.last("welcome")!.you } };
}
const results = (h: H) => Object.fromEntries((h.stored()!.game!.rounds[0].results ?? []).map((r) => [r.playerId, r.guess]));

describe("review 5, MAJOR 2: a reset mid-round no longer forfeits it", () => {
  it("probe A4: reset with ~38 s left; the locked player back first doesn't reveal; the others are back 1 s later and their guesses count", async () => {
    const h = house();
    const { z, ids } = await midRound(h);
    await reset(h, z);
    const endsAt = h.stored()!.game!.rounds[0].endsAt!;
    h.clock.now += 1_000;
    const wake = h.clock.now;
    const b2 = await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    const left = (endsAt - h.clock.now) / 1000;
    expect(h.stored()!.phase).toBe("round"); // was: reveal, everyone else 0
    expect(b2.last("welcome")!.snapshot.round!.myGuess).toBe(400_000);
    expect(h.stored()!.timers.resumeGrace).toBe(wake + RESUME_GRACE_MS);
    // waited for: the two the reset cut who hadn't locked (Zed's own drop was stored at its 4029)
    expect(h.stored()!.game!.rounds[0].waitFor).toEqual([ids.a, ids.c]);
    h.clock.now += 1_000;
    const a2 = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    const c2 = await h.join("a:casey", "Casey", { ipb: IPB.g2 });
    expect([a2.last("welcome")!.snapshot.phase, c2.last("welcome")!.snapshot.phase]).toEqual(["round", "round"]);
    h.clock.now += 1_000;
    await h.send(a2, { type: "guess", n: 1, value: 500_000 });
    expect(h.stored()!.phase).toBe("round");
    await h.send(c2, { type: "guess", n: 1, value: 600_000 });
    // every connected player has locked and nobody waited for is still away: revealed at once
    expect(h.stored()!.phase).toBe("reveal");
    expect(h.stored()!.game!.rounds[0].revealedAt).toBe(h.clock.now);
    console.log(`[reset] probe A4: reset with ${left.toFixed(0)} s left; the locked player back alone: round held; revealed when the others locked; guesses ${JSON.stringify(Object.values(results(h)))}`);
    expect(results(h)).toEqual({ [ids.a]: 500_000, [ids.b]: 400_000, [ids.c]: 600_000, [ids.z]: null });
  });

  it("PR #20 review MINOR 2, the client contract: a player whose second retry lands (2 x RECONNECT_MAX_DELAY_MS + RECONNECT_HANDSHAKE_MS after the cut) still guesses; one at partysocket's default 10 s cap doesn't", async () => {
    const worst = 2 * RECONNECT_MAX_DELAY_MS + RECONNECT_HANDSHAKE_MS;
    expect(worst).toBeLessThan(RESUME_GRACE_MS);
    for (const back of [worst, 10_300]) {
      const h = house();
      const { z, ids } = await midRound(h);
      await reset(h, z);
      // the first player back wakes the house and the grace runs from there: at the earliest, the
      // cut itself (a client retrying at once), the worst case for everyone else
      const cut = h.clock.now;
      await h.join("a:blake", "Blake", { ipb: IPB.g1 });
      await h.advance(cut + back - h.clock.now);
      const c2 = await h.join("a:casey", "Casey", { ipb: IPB.g2 });
      if (c2.last("welcome")!.snapshot.phase === "round") await h.send(c2, { type: "guess", n: 1, value: 600_000 });
      await h.advance(RESUME_GRACE_MS);
      console.log(`[reset] MINOR 2: Casey back ${back} ms after the cut: guess ${results(h)[ids.c]}`);
      expect(results(h)[ids.c]).toBe(back === worst ? 600_000 : null);
    }
  });

  it("nobody else comes back: the round reveals at the grace's end (one alarm), not at endsAt", async () => {
    const h = house();
    const { z, ids } = await midRound(h);
    await reset(h, z);
    h.clock.now += 1_000;
    const wake = h.clock.now;
    await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    expect(h.ctx.storage.alarm).toBe(wake + RESUME_GRACE_MS);
    await h.advance(RESUME_GRACE_MS - 1);
    expect(h.stored()!.phase).toBe("round");
    await h.advance(1);
    expect(h.stored()!.phase).toBe("reveal");
    expect(h.stored()!.timers.resumeGrace).toBeUndefined();
    expect(h.stored()!.game!.rounds[0].waitFor).toBeUndefined();
    expect(results(h)[ids.b]).toBe(400_000);
  });

  it("everyone waited for is back and locked: the reveal is at once, not at the grace's end", async () => {
    const h = house();
    const { ids } = await midRound(h);
    // here the one who resets is a fifth player (joined mid-round: plays from round 2)
    const y = await h.join("a:yan", "Yan", { ipb: IPB.g3 });
    await reset(h, y);
    h.clock.now += 1_000;
    await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    expect(h.stored()!.game!.rounds[0].waitFor).toEqual([ids.a, ids.c, ids.z]);
    const others = [await h.join("u:host", "Avery", { host: true, ipb: IPB.host }), await h.join("a:casey", "Casey", { ipb: IPB.g2 }), await h.join("a:zed", "Zed", { ipb: IPB.zed })];
    h.clock.now += 500;
    for (const [i, w] of others.entries()) await h.send(w, { type: "guess", n: 1, value: 300_000 + i });
    expect(h.stored()!.phase).toBe("reveal");
    expect(h.stored()!.game!.rounds[0].revealedAt).toBe(h.clock.now);
    expect(h.stored()!.timers.resumeGrace).toBeUndefined();
  });

  it("the round timer still bounds it: a reset with 4 s left reveals at endsAt + grace, inside the resume grace", async () => {
    const h = house();
    const { z } = await midRound(h);
    const endsAt = h.stored()!.game!.rounds[0].endsAt!;
    h.clock.now = endsAt - 5_000;
    await reset(h, z);
    h.clock.now += 1_000;
    await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    expect(h.stored()!.timers.resumeGrace).toBeGreaterThan(endsAt + GUESS_GRACE_MS);
    await h.advance(endsAt + GUESS_GRACE_MS + 1 - h.clock.now);
    expect(h.stored()!.phase).toBe("reveal");
    expect(h.stored()!.game!.rounds[0].revealedAt).toBe(endsAt + GUESS_GRACE_MS + 1);
    expect(h.stored()!.timers.resumeGrace).toBeUndefined();
  });

  it("an untimed round: held for the grace, then revealed early; the host's reveal_now still works inside it", async () => {
    for (const hostReveals of [false, true]) {
      const h = house();
      const { z } = await midRound(h, { timerSec: null });
      expect(h.stored()!.game!.rounds[0].endsAt).toBeNull();
      await reset(h, z);
      h.clock.now += 1_000;
      const wake = h.clock.now;
      await h.join("a:blake", "Blake", { ipb: IPB.g1 });
      expect(h.stored()!.phase).toBe("round");
      if (hostReveals) {
        h.clock.now += 2_000;
        const a2 = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
        await h.send(a2, { type: "reveal_now" });
        expect(h.stored()!.phase).toBe("reveal");
        expect(h.stored()!.game!.rounds[0].revealedAt).toBe(wake + 2_000);
      } else {
        await h.advance(RESUME_GRACE_MS);
        expect(h.stored()!.phase).toBe("reveal");
        expect(h.stored()!.game!.rounds[0].revealedAt).toBe(wake + RESUME_GRACE_MS);
      }
    }
  });

  it("a deploy mid-round (every socket gone, no close events) gets the same grace", async () => {
    const h = house();
    const { ids } = await midRound(h);
    h.ctx.restart();
    h.clock.now += 1_500;
    await h.join("a:blake", "Blake", { ipb: IPB.g1 });
    expect(h.stored()!.phase).toBe("round");
    const a2 = await h.join("u:host", "Avery", { host: true, ipb: IPB.host });
    await h.send(a2, { type: "guess", n: 1, value: 450_000 });
    expect(results(h)).toEqual({});
    await h.advance(RESUME_GRACE_MS);
    expect(results(h)).toEqual({ [ids.a]: 450_000, [ids.b]: 400_000, [ids.c]: null, [ids.z]: null });
  });

  it("probe A6: a cheater with 5 spare identities on one address resets every round; the honest players' guesses count in all 5", async () => {
    const h = house();
    const honest = [["u:host", "Host", IPB.host], ["a:b", "Blake", IPB.g1], ["a:c", "Casey", IPB.g2]] as const;
    let hs: FakeWs[] = [];
    for (const [pk, name, ipb] of honest) hs.push(await h.join(pk, name, { host: pk === "u:host", ipb }));
    let cheat = await h.join("a:cheat", "Cheater", { ipb: IPB.evil });
    const zs: FakeWs[] = [];
    for (let i = 0; i < 5; i++) zs.push(await h.join(`a:z${i}`, `Z${i}`, { ipb: IPB.evil }));
    const ids = { cheat: cheat.last("welcome")!.you, honest: hs.map((w) => w.last("welcome")!.you) };
    h.clock.now += 1_000;
    await h.send(hs[0], { type: "start" });
    await h.advance(4_000);
    const log: string[] = [];
    const from = h.units.length;
    for (let round = 1; round <= 5; round++) {
      expect(h.stored()!.game!.n).toBe(round);
      const endsAt = h.stored()!.game!.rounds[round - 1].endsAt!;
      h.clock.now += 2_000;
      await h.send(cheat, { type: "guess", n: round, value: 500_000 });
      // the sacrificial identity: flood → 4029, LATE_MAX frames → reset
      await reset(h, zs[round - 1]);
      // the cheater's script is back at once; the honest players 2 s later, and they guess
      h.clock.now += 200;
      cheat = await h.join("a:cheat", "Cheater", { ipb: IPB.evil });
      const phase = h.stored()!.phase;
      const left = ((endsAt - h.clock.now) / 1000).toFixed(0);
      h.clock.now += 2_000;
      hs = [];
      for (const [pk, name, ipb] of honest) hs.push(await h.join(pk, name, { host: pk === "u:host", ipb }));
      // the remaining sacrificial identities were cut too: already players, they get back in
      for (let i = round; i < 5; i++) zs[i] = await h.join(`a:z${i}`, `Z${i}`, { ipb: IPB.evil });
      h.clock.now += 1_000;
      for (const [i, w] of hs.entries()) expect(await h.send(w, { type: "guess", n: round, value: 350_000 + 50_000 * i })).toBe("ok");
      log.push(`r${round}: phase ${phase} with ${left} s left when the cheater was back alone`);
      expect(phase).toBe("round");
      // rounds 1-4 run to the timer (the spare identities back in don't guess); in round 5 nobody
      // is left unlocked, so it reveals as soon as the honest players lock
      if (h.stored()!.phase === "round") await h.advance(endsAt + GUESS_GRACE_MS + 1 - h.clock.now);
      const res = h.stored()!.game!.rounds[round - 1].results!;
      expect(ids.honest.map((id) => res.find((x) => x.playerId === id)?.guess)).toEqual([350_000, 400_000, 450_000]);
      await h.advance(REVEAL_MS + 1_000);
    }
    const st = h.stored()!;
    const total = (id: string) => st.game!.rounds.reduce((t, r) => t + (r.results?.find((x) => x.playerId === id)?.score ?? 0), 0);
    for (const l of log) console.log(`[reset] probe A6 ${l}`);
    console.log(`[reset] probe A6: ${st.phase}; aborts=${h.ctx.aborts.length}; totals cheater ${total(ids.cheat)}, honest ${ids.honest.map(total).join("/")}; reserved on the address ${h.reservedOn(IPB.evil, from)} units`);
    expect(h.ctx.aborts).toHaveLength(5);
    expect(st.phase).toBe("final");
    // every round counted every honest guess: nothing was forfeited
    for (const r of st.game!.rounds) expect(r.results!.filter((x) => ids.honest.includes(x.playerId) && x.guess !== null)).toHaveLength(3);
  });
});

// ---------------------------------------------------------------- the whole path: router → DO → fuse

const SECRET = "reset-test-secret";
const DAY = Date.UTC(2026, 10, 29, 0, 0, 0);
const BUDGET = 5_000; // staging (wrangler.toml)
const ORIGIN = "https://pricetag-9gjyeu5sn-foralice.vercel.app";
/** a timer that never fires in a test (setTimeout's maximum) */
const NEVER_MS = 2 ** 31 - 1;
/** a promise that never settles: what a reset instance's I/O becomes on workerd */
const never = <T,>(): Promise<T> => new Promise<T>(() => {});
/** the fuse flushes a FuseClient has in flight */
const inflightOf = (f: FuseClient) => (f as unknown as { inflight: Map<unknown, unknown> }).inflight.size;

/**
 * Review 5 probe B's world, staging config: the router (rate limiters, ticket, fuse batch, per-IP
 * share) → OpenHouseServer as index.ts runs it (a refusal = refusalResponse, the router closes the
 * client's socket itself) on a FakeCtx that ctx.abort() resets → the fuse object (FuseCounter).
 *
 * ctx.abort() as workerd runs it (PR #20 reviews 1 and 2): nothing the aborted instance does
 * afterwards happens (its count/reserve/log calls are dropped), and every fuse fetch it started
 * that is still in flight is cut: it never settles, and its units never arrive. The isolate and
 * its fuse batch (index.ts doFuse) outlive the instance: the next instance, of this house or any
 * other, shares them. `fuseMs` = how far the fuse object is from the Durable Object.
 */
function world(o: { fuseMs?: () => number; fuseDown?: () => boolean } = {}) {
  const clock = { now: DAY };
  const store = new Map<string, unknown>();
  const counter = new FuseCounter({ get: async <T,>(k: string) => store.get(k) as T | undefined, put: async (k, v) => void store.set(k, v) });
  const ns: FuseStubNs = { idFromName: () => "global", get: () => ({ fetch: (r) => counter.fetch(r, clock.now) }) };
  const houses = new Map<string, { ctx: FakeCtx; shell: OpenHouseShell | null }>();
  /** fetches a reset cut in flight (before or after they reached the fuse object) */
  let cutFlushes = 0;
  /** flushes still in flight when their instance reset (abandoned right before its ctx.abort()) */
  let abandoned = 0;
  /**
   * The Durable Object side's fuse stub as ONE instance sees it: `fuseMs` away, and a fetch its
   * ctx.abort() catches in flight never settles, whether it had reached the fuse object or not.
   * That is workerd: a reset instance's I/O is dropped with every continuation it scheduled (and
   * every timer: see doFuse), and awaiting it from another instance can never succeed.
   */
  const nsFor = (live: () => boolean): FuseStubNs => ({
    idFromName: () => "global",
    get: () => ({
      fetch: async (r) => {
        const ms = o.fuseMs?.() ?? 0;
        if (ms > 0) await new Promise((res) => setTimeout(res, ms));
        if (!live()) return (cutFlushes++, never<Response>());
        if (o.fuseDown?.()) throw new Error("fuse unreachable");
        const res = await counter.fetch(r, clock.now);
        return live() ? res : (cutFlushes++, never<Response>());
      },
    }),
  });
  /** reserve() and count() calls that ran (an aborted instance's don't), and the fuse row when each abort ran */
  const reserves: { n: number; ipb: string }[] = [];
  const counted: { n: number; ipb?: string }[] = [];
  const atAbort: { ip: Record<string, number> }[] = [];
  const logs: { event: string; data?: Record<string, unknown> }[] = [];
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
  /**
   * index.ts doFuse: ONE per isolate, shared by every instance and outliving every reset, as on
   * workerd (this fake used to swap it at each abort, which hid PR #20 review 2's MAJOR). Its
   * flush timeout never fires here: workerd cancels a reset instance's timers with it, so a cut
   * flush never times out and frees itself either (a live one here always answers, or throws).
   */
  const doFuse = new FuseClient(10, 5_000, NEVER_MS);
  const flushes: Promise<unknown>[] = [];
  /** per house: wakes whoever waits on the current instance's flushes when it is reset */
  const onAbort = new Map<FakeCtx, (() => void)[]>();
  let ids = 0;
  let aborts = 0;
  const mk = (ctx: FakeCtx) => {
    // after its abort an instance does nothing more (workerd): its deps stop touching the isolate
    const epoch = ctx.aborts.length;
    const live = () => ctx.aborts.length === epoch;
    const ns = nsFor(live);
    const owner = {}; // index.ts fuseOwner
    const dead = new Promise<void>((r) => onAbort.get(ctx)!.push(r));
    return new OpenHouseShell(ctx, {
      now: () => clock.now,
      id: () => `id${++ids}`,
      dealer: fixtureDealer(),
      persistResults: false,
      env: "staging",
      count: (n, ipb) => {
        if (!live()) return;
        counted.push({ n, ipb });
        doFuse.count(n, ipb);
        // ctx.waitUntil: nobody waits on it once the instance is reset (it never settles)
        flushes.push(Promise.race([doFuse.tripped(ns, BUDGET, clock.now, 1, cap, false, owner), dead]));
      },
      reserve: (n, ipb) => {
        if (!live()) return;
        reserves.push({ n, ipb });
        doFuse.reserve(n, ipb);
      },
      hardTripped: async () => live() && doFuse.tripped(ns, BUDGET, clock.now, 1, cap, false, owner),
      ipOver: (ipb) => doFuse.ipOver(ipb, cap, clock.now),
      flushFuse: async () => live() && doFuse.drain(ns, clock.now, cap, 2, owner).catch(() => false),
      abandonFuse: () => {
        if (!live()) return;
        const n = inflightOf(doFuse);
        doFuse.abandon(owner);
        abandoned += n - inflightOf(doFuse);
      },
      log: (event, data) => void (live() && logs.push({ event, data })),
    });
  };
  const newCtx = () => {
    const ctx = new FakeCtx();
    onAbort.set(ctx, []);
    const abort = ctx.abort.bind(ctx);
    ctx.abort = (reason?: string) => {
      // what the fuse object holds at the moment of the abort (anything still in flight is cut)
      atAbort.push({ ip: { ...((store.get("count") as { ip?: Record<string, number> } | undefined)?.ip ?? {}) } });
      for (const wake of onAbort.get(ctx)!.splice(0)) wake();
      abort(reason);
    };
    return ctx;
  };
  /** one event as workerd runs it; a reset drops the instance (and the isolate's fuse batch) */
  const ev = async (code: string, fn: (s: OpenHouseShell) => Promise<void>): Promise<"ok" | "aborted"> => {
    let l = houses.get(code);
    if (!l) houses.set(code, (l = { ctx: newCtx(), shell: null }));
    if (!l.shell) {
      l.shell = mk(l.ctx);
      await l.shell.load();
      await l.shell.settled();
    }
    const s = l.shell;
    try {
      await fn(s);
      await s.settled();
      return "ok";
    } catch (e) {
      if (!(e instanceof AbortedError)) throw e;
      // the instance is gone; the isolate (and its fuse batch, doFuse) stays
      if (l.shell === s) l.shell = null;
      aborts++;
      return "aborted";
    } finally {
      await Promise.all(flushes.splice(0));
    }
  };
  /**
   * `n` frames from `ws` back to back, as a script writes them into its TCP socket: each is
   * delivered while the earlier ones are still awaiting (storage, the fuse), until the socket is cut.
   */
  const burst = async (code: string, ws: FakeWs, n: number): Promise<{ res: "ok" | "aborted"; delivered: number }> => {
    const ps: Promise<"ok" | "aborted">[] = [];
    for (let i = 0; i < n && !ws.gone; i++) {
      ps.push(ev(code, (s) => s.message(ws, JSON.stringify({ type: "ping", t: i }))));
      await new Promise((r) => setImmediate(r));
    }
    const rs = await Promise.all(ps);
    return { res: rs.includes("aborted") ? "aborted" : "ok", delivered: ps.length };
  };
  const sockets: FakeWs[] = [];
  /** OpenHouseServer.fetch (index.ts) */
  async function doFetch(code: string, req: Request): Promise<Response> {
    const ws = new FakeWs();
    let refused: Refusal | null = null;
    await ev(code, async (s) => {
      refused = await s.connect(ws, JSON.parse(req.headers.get("x-oh-player")!) as Player, req.headers.get("x-oh-accept-new") === "1", req.headers.get("x-oh-ipb") ?? undefined);
    });
    if (refused) return refusalResponse(refused);
    sockets.push(ws);
    return new Response(null, { status: 200, headers: { "x-ws": String(sockets.length - 1) } });
  }
  const routerFuse = new FuseClient();
  const deps = {
    now: () => clock.now,
    refuseWs: (code: number, reason: string) => new Response(null, { status: 299, headers: { "x-close": String(code), "x-reason": reason } }),
    fuse: routerFuse,
    kill: new KillSwitch(),
    limiter: new FixedWindowLimiter(),
  };
  /** one upgrade through the router: the socket if the object accepted it, else who refused it */
  const open = async (code: string, pk: string, name: string, ip: string, host = false) => {
    const now = Math.floor(clock.now / 1000);
    const token = await signTicket({ v: 1, code, pk, name, si: pk.startsWith("u:"), host: host || undefined, iat: now, exp: now + 600 }, SECRET);
    const r = await route(new Request(`https://gtp-live-staging.kai-lab.workers.dev/parties/open-house/${code}?token=${encodeURIComponent(token)}`, { headers: { upgrade: "websocket", origin: ORIGIN, "cf-connecting-ip": ip } }), env, deps);
    await Promise.all(flushes.splice(0));
    const i = r.headers.get("x-ws");
    return { ws: i === null ? null : sockets[Number(i)], refused: r.headers.get("x-close") ? `${r.headers.get("x-close")} ${r.headers.get("x-reason")}` : null };
  };
  const send = async (code: string, ws: FakeWs, m: unknown) => (ws.gone ? "not delivered" : ev(code, (s) => s.message(ws, JSON.stringify(m))));
  /** move the clock; fire alarms when due; the edge answers live sockets' heartbeats */
  const tick = async (ms: number, alive: () => FakeWs[]) => {
    const until = clock.now + ms;
    for (let i = 0; i < 1000; i++) {
      let next: { at: number; code: string; ctx: FakeCtx } | null = null;
      for (const [code, l] of houses) {
        const at = l.ctx.storage.alarm;
        if (at !== null && at <= until && (!next || at < next.at)) next = { at, code, ctx: l.ctx };
      }
      if (!next) break;
      clock.now = Math.max(clock.now, next.at);
      for (const w of alive()) w.hb = clock.now;
      next.ctx.storage.alarm = null;
      await ev(next.code, (s) => s.alarm());
    }
    clock.now = until;
    for (const w of alive()) w.hb = clock.now;
  };
  /** every batch flushed, then the fuse row: the day's total and one address's bucket */
  const flushAll = async () => {
    await doFuse.tripped(ns, BUDGET, clock.now, 1, cap, true);
    await routerFuse.tripped(ns, BUDGET, clock.now, 1, cap, true);
  };
  const fuseTotal = async () => (await flushAll(), counter.add(0, clock.now));
  const ipUnits = async (ip: string) => {
    await flushAll();
    const row = store.get("count") as { ip?: Record<string, number> } | undefined;
    return row?.ip?.[await ipBucket(SECRET, utcDay(clock.now), ipKey(ip))] ?? 0;
  };
  const bucketOf = (ip: string) => ipBucket(SECRET, utcDay(clock.now), ipKey(ip));
  return { clock, open, send, burst, tick, fuseTotal, ipUnits, bucketOf, reserves, counted, atAbort, logs, store, doFuse, get aborts() {
    return aborts;
  }, get cutFlushes() {
    return cutFlushes;
  }, get abandoned() {
    return abandoned;
  } };
}

/**
 * One attacker address with one ticket key in an 8-player lobby (each honest player on its own
 * address, back `delay` ms after its socket is cut, as partysocket). The attacker resets the house
 * once (flood → 4029, LATE_MAX frames), then tries again every `every` ms: when the object
 * accepts it (its bar over), it resets again.
 */
async function attack(o: { minutes: number; every: number; delay?: number; N?: number; burst?: number }) {
  const N = o.N ?? 8;
  const delay = o.delay ?? 3_000;
  // a burst zombie (PR #20 review): its late frames back to back, the fuse 5-50 ms away meanwhile
  let inBurst = false;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const w = world({ fuseMs: () => (inBurst ? 5 + Math.floor(rand() * 46) : 0) });
  const burstDiffs: number[] = [];
  const CODE = "K7Q4XM";
  const t0 = w.clock.now;
  const honest = Array.from({ length: N }, (_, i) => ({ pk: i === 0 ? "u:host" : `a:guest${i}`, name: `P${i}`, ip: `203.0.113.${i + 1}`, ws: null as FakeWs | null, joins: 0, refused: [] as string[] }));
  const alive = () => honest.map((h) => h.ws).filter((x): x is FakeWs => !!x && !x.gone && !x.closedWith);
  const bring = async () => {
    for (const h of honest) {
      if (h.ws && !h.ws.gone && !h.ws.closedWith) continue;
      const r = await w.open(CODE, h.pk, h.name, h.ip, h.pk === "u:host");
      if (r.ws && !r.ws.closedWith) {
        h.ws = r.ws;
        h.joins++;
      } else {
        h.ws = null;
        h.refused.push(r.refused ?? `${r.ws?.closedWith?.code}`);
      }
    }
  };
  await bring();
  const Z = { pk: "a:zed", ip: "198.51.100.7" };
  const refusals = new Map<string, number>();
  let resets = 0;
  let accepted = 0;
  let firstEdge: number | null = null;
  const end = t0 + o.minutes * 60_000;
  while (w.clock.now < end) {
    const r = await w.open(CODE, Z.pk, "Zed", Z.ip);
    if (r.ws) {
      accepted++;
      for (let i = 0; i < 12 && !r.ws.closedWith; i++) await w.send(CODE, r.ws, { type: "ping", t: i });
      let res: string = "ok";
      if (o.burst) {
        const zb = await w.bucketOf(Z.ip);
        const before = w.atAbort.length;
        const held = ((w.store.get("count") as { ip?: Record<string, number> } | undefined)?.ip ?? {})[zb] ?? 0;
        inBurst = true;
        res = (await w.burst(CODE, r.ws, o.burst)).res;
        inBurst = false;
        // what this reset's first abort found in the fuse for the attacker, over what it held before
        if (w.atAbort.length > before) burstDiffs.push(+((w.atAbort[before].ip[zb] ?? 0) - held).toFixed(2));
      } else for (let i = 0; i < LATE_MAX && res === "ok"; i++) res = await w.send(CODE, r.ws, { type: "ping", t: i });
      if (res === "aborted") resets++;
      await w.tick(delay, alive);
      await bring();
    } else {
      refusals.set(r.refused!, (refusals.get(r.refused!) ?? 0) + 1);
      if (firstEdge === null && r.refused === "4029 daily limit") firstEdge = w.clock.now;
    }
    await w.tick(Math.max(0, Math.min(o.every, end - w.clock.now)), alive);
    await bring();
  }
  const honestUnits = await Promise.all(honest.map((h) => w.ipUnits(h.ip)));
  return {
    minutes: o.minutes,
    N,
    resets: w.aborts,
    attackerAccepted: accepted,
    attackerRefused: Object.fromEntries(refusals),
    attackerCutOffAtMin: firstEdge === null ? null : +((firstEdge - t0) / 60_000).toFixed(1),
    attackerUnits: Math.round(await w.ipUnits(Z.ip)),
    honestUnits: honestUnits.map((u) => Math.round(u)),
    honestCuts: honest.map((h) => h.joins - 1),
    honestRefused: [...new Set(honest.flatMap((h) => h.refused))].slice(0, 5),
    fuseTotal: await w.fuseTotal(),
    resetsRecorded: resets,
    reserves: w.reserves.filter((x) => x.n !== NEW_HOUSE_RESERVE).map((x) => x.n),
    burstDiffs,
    /** fuse flushes in flight when a reset aborted: cut, they never settle (abandoned first) */
    abandoned: w.abandoned,
    /** flushes still in flight once it's all over: none (a cut one would stay forever) */
    inflight: inflightOf(w.doFuse),
  };
}

describe("review 5, MAJOR 1 through router + DO + fuse (staging limits): what one address costs everyone", () => {
  it("10 min, an 8-player house, the barred attacker back every 3 s: 1 reset (was 154 resets, hard fuse at 7.7 min)", async () => {
    const r = await attack({ minutes: 10, every: 3_000 });
    console.log(`[reset] router+fuse 10 min: ${JSON.stringify(r)}`);
    expect(r.resets).toBe(1);
    expect(r.honestCuts).toEqual(Array(8).fill(1)); // the first reset only
    expect(r.honestRefused).toEqual([]);
    // every try while barred was refused by the object before it accepted anything
    expect(Object.keys(r.attackerRefused).every((k) => k.startsWith("4029"))).toBe(true);
    expect(r.fuseTotal).toBeLessThan(BUDGET * 0.2);
    // a guest's join and each reconnect cost its own bucket RESET_RESERVE_PER_SOCKET: what a reset
    // reserves on the attacker for it (the host's also carries the house's alarms and wakes)
    r.honestUnits.slice(1).forEach((u, i) => expect(u).toBe((1 + r.honestCuts[i + 1]) * RESET_RESERVE_PER_SOCKET));
    expect(r.honestUnits[0]).toBeLessThan(NEW_HOUSE_RESERVE + 4 * RESET_RESERVE_PER_SOCKET);
  }, 120_000);

  it("24 h, the attacker back as soon as each bar ends: resets stop at its daily share, the fuse is nowhere near tripping", async () => {
    const r = await attack({ minutes: 24 * 60 - 5, every: BAR_MS + 1_000 });
    console.log(`[reset] router+fuse 24 h, patient attacker: ${JSON.stringify(r)}`);
    // the reserve puts the others' reconnects on the attacker's bucket: its share runs out first
    expect(r.attackerCutOffAtMin).not.toBeNull();
    expect(r.attackerUnits).toBeLessThanOrEqual(ipDailyCap({ FUSE_DAILY_BUDGET: String(BUDGET) }) + 40);
    expect(r.honestRefused).toEqual([]);
    expect(r.honestCuts).toEqual(Array(8).fill(r.resets)); // nothing but the resets cut them
    r.honestUnits.slice(1).forEach((u, i) => expect(u).toBe((1 + r.honestCuts[i + 1]) * RESET_RESERVE_PER_SOCKET));
    expect(r.fuseTotal).toBeLessThan(BUDGET * NEW_GAME_SHARE * 0.5);
  }, 300_000);

  it("24 h, the same attacker sending its late frames as one burst, the fuse 5-50 ms away: one reserve per reset, each in the fuse before its abort; same cut-off", async () => {
    // was (PR #20 review): 113 resets, the attacker never cut off, the day at 5,006 of 5,000
    const r = await attack({ minutes: 24 * 60 - 5, every: BAR_MS + 1_000, burst: BURST });
    console.log(`[reset] router+fuse 24 h, burst attacker: resets=${r.resets}; cut off at min ${r.attackerCutOffAtMin}; attacker units=${r.attackerUnits}; day total=${r.fuseTotal} of ${BUDGET}; reserves=${r.reserves.length} (${[...new Set(r.reserves)]}); per-reset reserve in the fuse at the abort, min=${Math.min(...r.burstDiffs)}; flushes in flight at the aborts=${r.abandoned}, left in flight=${r.inflight}`);
    expect(r.reserves).toEqual(Array(r.resets).fill(RESET_RESERVE_PER_SOCKET * 8));
    // the resets did cut flushes in flight (PR #20 review 2), and none was left for a later reset to wait on
    expect(r.abandoned).toBeGreaterThan(0);
    expect(r.inflight).toBe(0);
    expect(r.burstDiffs).toHaveLength(r.resets);
    for (const d of r.burstDiffs) expect(d).toBeGreaterThanOrEqual(RESET_RESERVE_PER_SOCKET * 8);
    expect(r.attackerCutOffAtMin).not.toBeNull();
    // the share is checked when a connect is accepted and a reset's cost lands after it, so the
    // reset that crosses it overshoots by at most its own cost: its reserve, its burst's late frames
    // (counted in full now that a cut flush's units go out again: PR #20 review 2), and its
    // connect, flood and bar row (~45 units in all here; average per reset = attackerUnits / resets)
    const oneReset = RESET_RESERVE_PER_SOCKET * 8 + BURST / BILLED_MSGS_PER_REQUEST + 10;
    expect(r.attackerUnits).toBeLessThanOrEqual(ipDailyCap({ FUSE_DAILY_BUDGET: String(BUDGET) }) + oneReset);
    expect(r.attackerUnits / r.resets).toBeLessThan(oneReset);
    expect(r.honestRefused).toEqual([]);
    expect(r.honestCuts).toEqual(Array(8).fill(r.resets));
    expect(r.fuseTotal).toBeLessThan(BUDGET * NEW_GAME_SHARE * 0.5);
  }, 300_000);
});

// ---------------------------------------------------------------- PR #20 review, MAJOR 1: a burst zombie

/** late frames a burst zombie gets delivered before its reset (it writes thousands; the fake stops at the cut) */
const BURST = 300;

/**
 * The reset path used to run once per late frame, not once per reset: the frames workerd delivers
 * while the reset awaits the bar's write and the fuse each reserved again, and one that found the
 * fuse batch already handed to a flush aborted at once, cutting that flush and the reserve in it
 * (workerd: 2-10 reserves per reset, or none with the fuse 5-50 ms away). Now the reset is decided
 * before the first await, every later late frame returns, and the abort waits for the reserve to
 * reach the fuse object (FuseClient.drain).
 */
describe("PR #20 review, MAJOR 1: a burst zombie resets the house once, and its reserve reaches the fuse before the abort", () => {
  /** a 12-player house (11 honest players, each its own address) and the zombie, flooded to its 4029 */
  async function burstHouse(w: ReturnType<typeof world>, zombies = 1) {
    const CODE = "K7Q4XM";
    const honest: FakeWs[] = [];
    for (let i = 0; i < MAX_PLAYERS - zombies; i++) {
      const r = await w.open(CODE, i === 0 ? "u:host" : `a:guest${i}`, `P${i}`, `203.0.113.${i + 1}`, i === 0);
      honest.push(r.ws!);
    }
    const zs: { ws: FakeWs; ip: string }[] = [];
    for (let i = 0; i < zombies; i++) {
      const ip = `198.51.100.${7 + i}`;
      const r = await w.open(CODE, `a:zed${i}`, `Zed${i}`, ip);
      zs.push({ ws: r.ws!, ip });
    }
    for (const z of zs) for (let i = 0; i < 12 && !z.ws.closedWith; i++) await w.send(CODE, z.ws, { type: "ping", t: i });
    for (const z of zs) expect(z.ws.closedWith).toMatchObject({ code: CLOSE.rateLimited });
    return { CODE, honest, zs };
  }
  const held = (w: ReturnType<typeof world>, b: string) => ((w.store.get("count") as { ip?: Record<string, number> } | undefined)?.ip ?? {})[b] ?? 0;

  for (const ms of [1, 5, 20, 50]) {
    it(`the fuse ${ms} ms away, ${BURST} late frames back to back: 1 reset, 1 reserve (33 units), in the fuse before the abort`, async () => {
      const w = world({ fuseMs: () => ms });
      const { CODE, honest, zs } = await burstHouse(w);
      const zb = await w.bucketOf(zs[0].ip);
      const before = held(w, zb);
      const r = await w.burst(CODE, zs[0].ws, BURST);
      const kept = w.logs.filter((l) => l.event === "closed_socket_kept_sending");
      console.log(`[reset] burst, fuse ${ms} ms: ${r.delivered} frames delivered; aborts ${w.aborts}; reserves ${JSON.stringify(w.reserves.filter((x) => x.ipb === zb).map((x) => x.n))}; the attacker's bucket at the abort +${(w.atAbort[0]?.ip[zb] ?? 0) - before}; ${JSON.stringify(w.logs.find((l) => l.event === "reset")?.data)}`);
      expect(r.res).toBe("aborted");
      expect(r.delivered).toBeGreaterThan(LATE_MAX); // frames kept arriving while the reset waited
      expect(w.aborts).toBe(1);
      expect(kept).toHaveLength(1);
      expect(w.reserves.filter((x) => x.ipb === zb)).toEqual([{ n: RESET_RESERVE_PER_SOCKET * 11, ipb: zb }]);
      // the fuse object had the reserve when the abort ran (anything still in flight is cut)
      expect(w.atAbort).toHaveLength(1);
      expect((w.atAbort[0].ip[zb] ?? 0) - before).toBeGreaterThanOrEqual(RESET_RESERVE_PER_SOCKET * 11);
      expect(w.logs.find((l) => l.event === "reset")?.data).toEqual({ reserved: 33, fuse: "delivered" });
      expect(honest.every((h) => h.gone)).toBe(true);
      // and it stays in the fuse: the day's row, after everything else has flushed
      expect(await w.ipUnits(zs[0].ip)).toBeGreaterThanOrEqual(RESET_RESERVE_PER_SOCKET * 11);
    });
  }

  it("the reset's own bar write tips the batch over FLUSH_EVERY: that flush carries the reserve, and the abort waits for it", async () => {
    const w = world({ fuseMs: () => 20 });
    const { CODE, zs } = await burstHouse(w);
    const zb = await w.bucketOf(zs[0].ip);
    const before = held(w, zb);
    // 8.5 units batched: the 20 late frames add 1, the bar's row 1 more (10.5): that row's count
    // starts a flush (fuse.ts FLUSH_EVERY) holding the reserve, before the reset calls flushFuse
    const pending = (w.doFuse as unknown as { pending: number }).pending;
    w.doFuse.count(8.5 - pending);
    const r = await w.burst(CODE, zs[0].ws, BURST);
    expect(r.res).toBe("aborted");
    expect(w.aborts).toBe(1);
    expect((w.atAbort[0].ip[zb] ?? 0) - before).toBeGreaterThanOrEqual(RESET_RESERVE_PER_SOCKET * 11);
    expect(await w.ipUnits(zs[0].ip)).toBeGreaterThanOrEqual(RESET_RESERVE_PER_SOCKET * 11);
  });

  it("two zombies bursting at once: still one reset and one reserve (the first to reach LATE_MAX); the reset cuts both", async () => {
    const w = world({ fuseMs: () => 20 });
    const { CODE, zs } = await burstHouse(w, 2);
    const [r1, r2] = await Promise.all(zs.map((z) => w.burst(CODE, z.ws, BURST)));
    expect([r1.res, r2.res]).toContain("aborted");
    expect(w.aborts).toBe(1);
    expect(w.reserves.filter((x) => x.n !== NEW_HOUSE_RESERVE)).toHaveLength(1);
    expect(zs.every((z) => z.ws.gone)).toBe(true);
  });

  it("the fuse unreachable: the reset still happens, once, after a bounded wait (fail open), and says so", async () => {
    let down = false;
    const w = world({ fuseMs: () => 5, fuseDown: () => down });
    const { CODE, zs } = await burstHouse(w);
    // from now on the Durable Object side can't reach the fuse
    down = true;
    const t = Date.now();
    const r = await w.burst(CODE, zs[0].ws, BURST);
    expect(r.res).toBe("aborted");
    expect(w.aborts).toBe(1);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(w.logs.find((l) => l.event === "reset")?.data).toEqual({ reserved: 33, fuse: "unreachable" });
  });
});

// ---------------------------------------------------------------- PR #20 review 2: the batch outlives each reset

/**
 * index.ts keeps ONE fuse batch per isolate (doFuse), and it outlives every instance. The flushes
 * a burst starts while its reset waits for the fuse are cut by the abort and never settle; they
 * stayed in the batch's in-flight set, so every later drain() in that isolate waited on them (on
 * workerd it fails at once: "can never settle"). Later resets were `unreachable` 53/53 and lost 6
 * of 8 reserves with the fuse 30 ms away. Now a reset abandons its own flushes right before
 * ctx.abort() (FuseClient.abandon): their units go back into the batch, the next drain starts clean.
 */
describe("PR #20 review 2, MAJOR: the isolate's fuse batch outlives each reset, and every later reset still delivers its reserve", () => {
  /** `p` within `ms`, or a clear failure (a drain waiting on a flush that never settles never aborts) */
  const within = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, rej) => (t = setTimeout(() => rej(new Error(`${what}: no abort after ${ms} ms (its drain is waiting on flushes an earlier reset cut, which never settle)`)), ms)));
    return Promise.race([p, late]).finally(() => clearTimeout(t));
  };
  const CODES = ["K7Q4XM", "H3NW8P", "R2T6YB", "M9F4QD"];
  /** the zombie writes until its socket is cut: its frames keep starting flushes while the reset waits */
  const UNTIL_CUT = 5_000;
  const reserve = RESET_RESERVE_PER_SOCKET * (MAX_PLAYERS - 1);

  for (const ms of [30, 50]) {
    it(`${CODES.length} burst resets in one isolate (a new house and zombie each), the fuse ${ms} ms away: each reserve is in the fuse before its abort, and counted exactly once`, async () => {
      const w = world({ fuseMs: () => ms });
      const rows: string[] = [];
      const once: { reset: number; charged: number; gained: number }[] = [];
      for (const [k, code] of CODES.entries()) {
        for (let i = 0; i < MAX_PLAYERS - 1; i++) expect((await w.open(code, i === 0 ? `u:host${k}` : `a:g${k}-${i}`, `P${i}`, `10.${k}.0.${i + 1}`, i === 0)).ws).not.toBeNull();
        const zip = `198.51.100.${10 + k}`;
        const z = (await w.open(code, `a:zed${k}`, "Zed", zip)).ws!;
        for (let i = 0; i < 12 && !z.closedWith; i++) await w.send(code, z, { type: "ping", t: i });
        expect(z.closedWith).toMatchObject({ code: CLOSE.rateLimited });
        const zb = await w.bucketOf(zip);
        // everything batched so far is in the fuse object: from here on, only this reset adds to the bucket
        const before = await w.ipUnits(zip);
        // every other reset: the reset's own bar write tips the batch over FLUSH_EVERY, so that flush
        // carries the reserve (the case review 2 saw lost on workerd)
        if (k % 2 === 1) w.doFuse.count(8.5);
        const [c0, r0, a0, l0, ab0] = [w.counted.length, w.reserves.length, w.atAbort.length, w.logs.length, w.abandoned];
        const r = await within(w.burst(code, z, UNTIL_CUT), 3_000, `reset ${k + 1}`);
        expect(r.res).toBe("aborted");
        expect(w.aborts).toBe(k + 1);
        // one reserve, delivered before the abort (not "unreachable": no wait on a dead flush)
        expect(w.reserves.slice(r0)).toEqual([{ n: reserve, ipb: zb }]);
        expect(w.logs.slice(l0).filter((l) => l.event === "reset").map((l) => l.data)).toEqual([{ reserved: reserve, fuse: "delivered" }]);
        const atAbort = +((w.atAbort[a0].ip[zb] ?? 0) - before).toFixed(3);
        expect(atAbort).toBeGreaterThanOrEqual(reserve);
        // exactly once: once every batch is out, the bucket gained what this reset charged it (the
        // reserve, the bar's row, the late frames the instance took), no reserve lost or doubled
        const charged = reserve + w.counted.slice(c0).reduce((t, c) => t + (c.ipb === zb ? c.n : 0), 0);
        const gained = (await w.ipUnits(zip)) - before;
        rows.push(`reset ${k + 1}: ${r.delivered} frames; ${w.abandoned - ab0} flushes in flight at the abort (cut); bucket at the abort +${atAbort}; charged ${charged.toFixed(3)}, gained ${gained.toFixed(3)}`);
        once.push({ reset: k + 1, charged: +charged.toFixed(3), gained: +gained.toFixed(3) });
      }
      console.log(`[reset] review 2, fuse ${ms} ms:\n  ${rows.join("\n  ")}`);
      // within a late frame (1/20 unit): the cut flushes' units arrived once too (put back, sent again)
      for (const o of once) expect(Math.abs(o.gained - o.charged), JSON.stringify(o)).toBeLessThan(1 / BILLED_MSGS_PER_REQUEST);
      // the resets did cut flushes in flight (the state that broke every later reset), and none is
      // left for a later reset to wait on
      expect(w.abandoned).toBeGreaterThan(0);
      expect(inflightOf(w.doFuse)).toBe(0);
    });
  }
});
