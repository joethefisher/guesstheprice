/**
 * Review 5 (issue #19, the two MAJORs) on real workerd (`wrangler dev`), with the reviewer's raw-TCP
 * client that never answers a Close frame (zombie.ts). Every client of wrangler dev is 127.0.0.1:
 * one address, so the honest players here are "a household behind the griefer's NAT" (already
 * players: they get back in; new keys from that address don't).
 *
 *  1. The loop (probe C1): after the first reset the offender is barred. Its barred reconnect used
 *     to be accepted by the object and closed 4029, and its LATE_MAX late frames reset the house
 *     again: 6/6 cut the host and the guest. Now the object refuses it before accepting anything
 *     and the Worker closes it (refusal.ts): 0 resets, 0 cuts, the host never hears of it.
 *  2. Mid-round (probe C2): a reset with ~41 s left, the locked player back first. It used to
 *     reveal the round at once (the others scored 0); now the round waits for them
 *     (RESUME_GRACE_MS) and their guesses count.
 *  3. Nobody else comes back: the alarm reveals the round RESUME_GRACE_MS after the wake.
 *  4. PR #20 review, MAJOR 1: a zombie writing its late frames in one burst used to run the reset
 *     once per frame (2-10 reserves, or none when an abort cut the flush carrying it). Now one
 *     reset, one reserve, and the fuse row (read from workerd's storage) has it.
 */
import { afterAll, describe, expect, inject, it } from "vitest";
import { generateCode } from "../../src/codes";
import { CLOSE, MAX_PLAYERS, RESUME_GRACE_MS } from "../../src/protocol";
import { LATE_MAX, RESET_RESERVE_PER_SOCKET } from "../../src/shell";
import { BILLED_MSGS_PER_REQUEST } from "../../src/fuse";
import { BASE, Client, LOCAL, closeAll } from "./client";
import { readFuseRow } from "./fuse-row";
import { Zombie } from "./zombie";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[reset] ${s}`);
afterAll(closeAll);

/** the first reset: a real player floods to its 4029, then keeps sending until its TCP is cut */
async function firstReset(z: Zombie) {
  for (let i = 0; i < 15; i++) z.send({ type: "ping", t: i });
  const cf = await z.until(() => z.closeFrame, "close frame");
  expect(cf.code).toBe(CLOSE.rateLimited);
  let sent = 0;
  while (z.tcpClosedAt === null && sent < LATE_MAX + 20) {
    z.send({ type: "ping", t: sent++ });
    await sleep(40);
  }
  await z.until(() => z.tcpClosedAt, "the reset cutting the zombie's TCP", 5_000);
  return sent;
}

describe.runIf(LOCAL)(`review 5: refused before accept, and a reset mid-round @ ${BASE}`, () => {
  it("1. probe C1: 6 barred reconnects (same key, same address), LATE_MAX+10 frames each: 0 resets, the host and the guest never cut", async () => {
    const code = generateCode();
    let a = await Client.connect(code, "u:r5-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    let b = await Client.connect(code, "a:r5-guest", "Blake");
    await b.next("welcome");
    const z = await Zombie.connect(code, "a:r5-zed", "Zed");
    await z.until(() => z.you, "welcome");
    const late = await firstReset(z);
    await a.until(() => a.closed, "host cut by the first reset", 5_000);
    await b.until(() => b.closed, "guest cut by the first reset", 5_000);
    log(`1: first reset after ${late} late frames; host ${JSON.stringify(a.closed)}, guest ${JSON.stringify(b.closed)}`);
    // the honest players reconnect (as partysocket would): same seats
    a = await Client.connect(code, "u:r5-host", "Avery", { host: true });
    expect((await a.next("welcome")).you).toBe(wa.you);
    a.startHeartbeat();
    b = await Client.connect(code, "a:r5-guest", "Blake");
    await b.next("welcome");
    b.startHeartbeat();
    await sleep(300);
    const heard = [a.frames.length, b.frames.length];
    const K = 6;
    const rows: string[] = [];
    let cuts = 0;
    const t0 = Date.now();
    for (let i = 1; i <= K; i++) {
      const zb = await Zombie.connect(code, "a:r5-zed", "Zed");
      const cf = await zb.until(() => zb.closeFrame, "barred close frame", 5_000);
      expect(cf.code).toBe(CLOSE.rateLimited);
      expect(zb.you).toBeUndefined(); // never welcomed: the object never had its socket
      const closeMs = cf.at - t0;
      let sent = 0;
      while (sent < LATE_MAX + 10) {
        zb.send({ type: "ping", t: sent++ });
        await sleep(20);
      }
      await sleep(800);
      if (a.closed || b.closed) cuts++;
      rows.push(`#${i}: close ${cf.code} "${cf.reason}" (+${closeMs} ms), ${sent} frames sent after it; host ${a.closed ? JSON.stringify(a.closed) : "connected"}, guest ${b.closed ? JSON.stringify(b.closed) : "connected"}`);
      zb.destroy();
    }
    for (const r of rows) log(`1 ${r}`);
    log(`1: ${cuts}/${K} barred reconnects cut anyone, in ${((Date.now() - t0) / 1000).toFixed(1)} s (was 6/6)`);
    expect(cuts).toBe(0);
    expect([a.closed, b.closed]).toEqual([null, null]);
    // nothing the zombie did reached the object: not even a players frame for the honest players
    expect([a.frames.length, b.frames.length]).toEqual(heard);
    a.send({ type: "ping", t: 42 });
    expect((await a.next("pong", (m) => m.t === 42, 5_000)).t).toBe(42);
    a.ws.close();
    b.ws.close();
  }, 120_000);

  it("2. probe C2: a reset with ~41 s left, the locked player back first: still the round; the others back 1 s later guess and score", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:r5b-host", "Avery", { host: true });
    const wa0 = await a.next("welcome");
    const b = await Client.connect(code, "a:r5b-b", "Blake");
    const wb0 = await b.next("welcome");
    const c = await Client.connect(code, "a:r5b-c", "Casey");
    const wc0 = await c.next("welcome");
    const z = await Zombie.connect(code, "a:r5b-zed", "Zed");
    await z.until(() => z.you, "welcome");
    a.send({ type: "start" });
    const rs = await b.next("round_start", () => true, 15_000);
    await sleep(2_000);
    b.send({ type: "guess", n: 1, value: 400_000 });
    await b.next("locked", (m) => m.playerId === wb0.you);
    await sleep(1_000);
    await firstReset(z);
    await a.until(() => a.closed, "host cut", 5_000);
    const cutAt = Date.now();
    await sleep(1_000);
    const b2 = await Client.connect(code, "a:r5b-b", "Blake");
    const wb = await b2.next("welcome");
    await sleep(1_000);
    expect(b2.all("reveal")).toEqual([]); // was: revealed the moment Blake was back
    const a2 = await Client.connect(code, "u:r5b-host", "Avery", { host: true });
    const wa = await a2.next("welcome");
    const c2 = await Client.connect(code, "a:r5b-c", "Casey");
    const wc = await c2.next("welcome");
    const left = ((rs.endsAt! - cutAt) / 1000).toFixed(0);
    log(`2: reset with ~${left} s left in round 1; phases on reconnect: locked player=${wb.snapshot.phase} (myGuess ${wb.snapshot.round?.myGuess}), host=${wa.snapshot.phase}, third=${wc.snapshot.phase}`);
    expect([wb.snapshot.phase, wa.snapshot.phase, wc.snapshot.phase]).toEqual(["round", "round", "round"]);
    expect(wb.snapshot.round!.myGuess).toBe(400_000);
    a2.send({ type: "guess", n: 1, value: 500_000 });
    c2.send({ type: "guess", n: 1, value: 600_000 });
    // everyone connected has locked, nobody the reset cut is still away (Zed's drop was stored at its 4029)
    const rev = await b2.next("reveal", () => true, 10_000);
    const byId = Object.fromEntries(rev.results.map((r) => [r.playerId, r]));
    log(`2: revealed ${((Date.now() - cutAt) / 1000).toFixed(1)} s after the reset; results ${JSON.stringify(rev.results.map((r) => ({ g: r.guess, s: r.score })))} (was [null/0, 400000/18, null/0, null/0])`);
    expect([byId[wa0.you].guess, byId[wb0.you].guess, byId[wc0.you].guess]).toEqual([500_000, 400_000, 600_000]);
    for (const w of [a2, b2, c2]) w.ws.close();
  }, 120_000);

  it("3. the locked player back alone, nobody else: the alarm reveals the round RESUME_GRACE_MS after the wake", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:r5c-host", "Avery", { host: true });
    await a.next("welcome");
    const b = await Client.connect(code, "a:r5c-b", "Blake");
    const wb0 = await b.next("welcome");
    const z = await Zombie.connect(code, "a:r5c-zed", "Zed");
    await z.until(() => z.you, "welcome");
    a.send({ type: "start" });
    await b.next("round_start", () => true, 15_000);
    b.send({ type: "guess", n: 1, value: 400_000 });
    await b.next("locked", (m) => m.playerId === wb0.you);
    await firstReset(z);
    await b.until(() => b.closed, "guest cut", 5_000);
    const b2 = await Client.connect(code, "a:r5c-b", "Blake");
    await b2.next("welcome");
    const back = Date.now();
    const rev = await b2.next("reveal", () => true, RESUME_GRACE_MS + 10_000);
    const after = (b2.frames.find((f) => f.msg.type === "reveal")!.at - back) / 1000;
    log(`3: back alone; revealed ${after.toFixed(1)} s later (grace ${RESUME_GRACE_MS / 1000} s); Blake's guess ${rev.results.find((r) => r.playerId === wb0.you)?.guess}`);
    expect(after).toBeGreaterThan(RESUME_GRACE_MS / 1000 - 1.5);
    expect(after).toBeLessThan(RESUME_GRACE_MS / 1000 + 3);
    b2.ws.close();
  }, 120_000);
  it("4. PR #20 review: a burst zombie (its late frames in one TCP write) resets the house once, reserves once, and the reserve is in the fuse when the sockets are cut", async () => {
    // the reset path used to run once per late frame: 2-10 reserves per reset here, or none (an
    // abort cut the flush carrying it). The fuse row is read from workerd's own storage.
    const persist = inject("persistDir");
    const BURST = 400;
    const reserve = RESET_RESERVE_PER_SOCKET * (MAX_PLAYERS - 1);
    const total = (r: { ip: Record<string, number> }) => Object.values(r.ip).reduce((t, u) => t + u, 0); // one address: wrangler dev
    const rows: string[] = [];
    for (let run = 1; run <= 3; run++) {
      const code = generateCode();
      const players = [await Client.connect(code, `u:r20-host-${run}`, "Avery", { host: true })];
      await players[0].next("welcome");
      for (let i = 1; i < MAX_PLAYERS - 1; i++) {
        const c = await Client.connect(code, `a:r20-g${run}-${i}`, `G${i}`);
        await c.next("welcome");
        players.push(c);
      }
      const z = await Zombie.connect(code, `a:r20-zed-${run}`, "Zed");
      await z.until(() => z.you, "welcome");
      for (let i = 0; i < 15; i++) z.send({ type: "ping", t: i });
      expect((await z.until(() => z.closeFrame, "close frame")).code).toBe(CLOSE.rateLimited);
      // the object's fuse batch goes out (index.ts doFuse: every 5 s), so the row read next holds
      // everything batched so far: from here on, only the reset adds to it
      await sleep(5_200);
      players[0].send({ type: "ping", t: 1 });
      await players[0].next("pong", (m) => m.t === 1, 5_000);
      await sleep(500);
      const before = total(readFuseRow(persist)!);
      const t0 = Date.now();
      z.burst(BURST, (i) => ({ type: "ping", t: i }));
      await z.until(() => z.tcpClosedAt, "the reset cutting the zombie's TCP", 15_000);
      for (const p of players) await p.until(() => p.closed, "player cut by the reset", 10_000);
      await sleep(300);
      const diff = +(total(readFuseRow(persist)!) - before).toFixed(2);
      rows.push(`run ${run}: ${BURST} frames in one write; TCP cut after ${z.tcpClosedAt! - t0} ms; ${players.length} players cut; the address's fuse units +${diff} (one reserve = ${reserve})`);
      // the reserve reached the fuse, once: + the bar's row + the late frames delivered (1/20 each)
      expect(diff).toBeGreaterThanOrEqual(reserve);
      expect(diff).toBeLessThanOrEqual(reserve + 1 + BURST / BILLED_MSGS_PER_REQUEST + 0.5);
    }
    for (const r of rows) log(`4 ${r}`);
  }, 120_000);
});
