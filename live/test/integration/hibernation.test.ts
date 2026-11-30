/**
 * Hibernation on real workerd (review 2, findings 1 and 2). Every client heartbeats ("h", answered
 * by the edge without waking the object), so during each quiet stretch the Durable Object is
 * evicted from memory while its sockets stay open; the next event (an alarm, a message) runs a
 * fresh instance that rebuilds itself from storage + the sockets' attachments.
 *
 *  1. The host refreshes (a drop + a reconnect, both written), then 75 s of quiet: the lobby-prune
 *     alarm the drop set fires (early) on a fresh instance. The host must still be the host:
 *     `set_settings` answers, and a guest joining after sees the right roster.
 *  2. A guest goes away 22 s in: one `players` frame (offline), then one without them at the
 *     60 s lobby deadline after the drop, and nothing after (no frame per wake, no re-dating).
 *  3. The same with the host refreshing first, so the guest's drop does not move the alarm (the
 *     drop that used to stay unwritten): the deadline still holds, and the host stays.
 *  4. A guest drops, reconnects, and drops again 22 s after the first drop (review 3, finding 1c):
 *     pruned 60 s after the SECOND drop, not at the first drop's deadline.
 *
 * Local `wrangler dev` by default (about 2.5 min, the three run concurrently); against LIVE_URL
 * only with LIVE_SLOW=1 (it keeps a staging window open that long).
 */
import { afterAll, describe, expect, it } from "vitest";
import { generateCode } from "../../src/codes";
import { LOBBY_OFFLINE_MS } from "../../src/protocol";
import { BASE, Client, LOCAL, closeAll } from "./client";

const SLOW = LOCAL || process.env.LIVE_SLOW === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[hib] ${s}`);

afterAll(closeAll);

/** every `players` frame a client got, as [seconds since t0, roster summary] */
function timeline(c: Client, t0: number): string[] {
  return c.frames
    .filter((f) => f.msg.type === "players")
    .map((f) => {
      const m = f.msg as Extract<typeof f.msg, { type: "players" }>;
      return `${((f.at - t0) / 1000).toFixed(1)}s ${m.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`).join(",")}`;
    });
}

describe.runIf(SLOW)(`hibernation @ ${BASE}`, () => {
  it.concurrent("1. host refreshes, 75 s of quiet: still the host, set_settings answers, a new guest sees the right roster", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:hib1-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    a.ws.close(); // the refresh: a drop (written with the lobby-prune alarm) ...
    await a.closeWait();
    const a2 = await Client.connect(code, "u:hib1-host", "Avery", { host: true }); // ... and its reconnect (written)
    const wa2 = await a2.next("welcome");
    expect(wa2.you).toBe(wa.you);
    a2.startHeartbeat();
    const t0 = Date.now();
    await sleep(75_000); // the stored prune deadline (drop + 60 s) passes while the object is hibernated
    a2.send({ type: "set_settings", settings: { rounds: 3 } });
    const st = await a2.next("settings", (m) => m.settings.rounds === 3, 10_000);
    log(`1: set_settings after ${((Date.now() - t0) / 1000).toFixed(0)} s of quiet → settings rounds=${st.settings.rounds}`);
    const b = await Client.connect(code, "a:hib1-guest", "Blake");
    const wb = await b.next("welcome");
    const roster = wb.snapshot.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`);
    log(`1: joining guest sees roster [${roster.join(", ")}], hostId=${wb.snapshot.hostId === wa.you ? "Avery" : wb.snapshot.hostId}`);
    expect(wb.snapshot.hostId).toBe(wa.you);
    expect(roster).toEqual(["Avery*", "Blake"]);
    await a2.next("players", (m) => m.players.length === 2);
    expect(a2.closed).toBeNull();
  }, 240_000);

  it.concurrent("2. a guest gone at 22 s is pruned at the 60 s lobby deadline, one players frame each, none per wake", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:hib2-host", "Avery", { host: true });
    await a.next("welcome");
    a.startHeartbeat();
    const b = await Client.connect(code, "a:hib2-guest", "Blake");
    const wb = await b.next("welcome");
    b.startHeartbeat();
    const t0 = Date.now();
    await a.next("players", (m) => m.players.length === 2);
    await sleep(22_000);
    b.stopHeartbeat();
    b.ws.terminate(); // gone: no close frame
    const tGone = Date.now();
    const gone = await a.until(() => a.frames.find((f) => f.at >= tGone && f.msg.type === "players" && !f.msg.players.some((p) => p.id === wb.you)), "Blake pruned", 100_000);
    const after = gone.at - tGone;
    log(`2: Blake gone at ${((tGone - t0) / 1000).toFixed(1)} s, pruned ${(after / 1000).toFixed(1)} s later`);
    await sleep(LOBBY_OFFLINE_MS + 5_000); // one more alarm window: nothing more may arrive
    const tl = timeline(a, t0);
    log(`2: host's players frames: ${tl.join(" | ")}`);
    expect(after).toBeGreaterThanOrEqual(LOBBY_OFFLINE_MS - 1_000);
    expect(after).toBeLessThan(LOBBY_OFFLINE_MS + 8_000);
    const sinceGone = a.frames.filter((f) => f.at >= tGone && f.msg.type === "players");
    expect(sinceGone).toHaveLength(2); // Blake offline, then Blake removed
    expect(a.closed).toBeNull();
  }, 240_000);

  it.concurrent("3. host refreshes at 10 s, a guest is gone at 22 s (its drop doesn't move the alarm): pruned at its own deadline, host stays", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:hib3-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    const b = await Client.connect(code, "a:hib3-guest", "Blake");
    const wb = await b.next("welcome");
    b.startHeartbeat();
    const t0 = Date.now();
    await sleep(10_000);
    a.ws.close(); // host refresh: lobby prune alarm at +60 s ...
    await a.closeWait();
    const a2 = await Client.connect(code, "u:hib3-host", "Avery", { host: true });
    expect((await a2.next("welcome")).you).toBe(wa.you);
    a2.startHeartbeat();
    await sleep(Math.max(0, t0 + 22_000 - Date.now()));
    b.stopHeartbeat();
    b.ws.terminate(); // ... so this drop's deadline (+60 s) is later than the pending alarm
    const tGone = Date.now();
    const gone = await a2.until(() => a2.frames.find((f) => f.at >= tGone && f.msg.type === "players" && !f.msg.players.some((p) => p.id === wb.you)), "Blake pruned", 120_000);
    const after = gone.at - tGone;
    log(`3: Blake gone at ${((tGone - t0) / 1000).toFixed(1)} s, pruned ${(after / 1000).toFixed(1)} s later`);
    await sleep(LOBBY_OFFLINE_MS + 5_000);
    const tl = timeline(a2, t0);
    log(`3: host's players frames: ${tl.join(" | ")}`);
    expect(after).toBeGreaterThanOrEqual(LOBBY_OFFLINE_MS - 1_000);
    expect(after).toBeLessThan(LOBBY_OFFLINE_MS + 8_000);
    expect(a2.frames.filter((f) => f.at >= tGone && f.msg.type === "players")).toHaveLength(2);
    // the host is still the host and still answered
    a2.send({ type: "set_settings", settings: { rounds: 4 } });
    await a2.next("settings", (m) => m.settings.rounds === 4, 10_000);
    expect(gone.msg.type === "players" && gone.msg.hostId).toBe(wa.you);
  }, 240_000);

  it.concurrent("4. a guest drops at 2 s, is back at 6 s, drops again at 24 s: pruned 60 s after the second drop", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:hib4-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    a.startHeartbeat();
    let b = await Client.connect(code, "a:hib4-guest", "Blake");
    const wb = await b.next("welcome");
    const t0 = Date.now();
    await sleep(2_000);
    b.ws.close(); // drop 1: the prune alarm at +60 s from here
    await b.closeWait();
    await sleep(Math.max(0, t0 + 6_000 - Date.now()));
    b = await Client.connect(code, "a:hib4-guest", "Blake");
    expect((await b.next("welcome")).you).toBe(wb.you);
    b.startHeartbeat();
    await sleep(Math.max(0, t0 + 24_000 - Date.now()));
    b.stopHeartbeat();
    b.ws.close(); // drop 2, inside drop 1's window
    await b.closeWait();
    const tGone = Date.now();
    const gone = await a.until(() => a.frames.find((f) => f.at >= tGone && f.msg.type === "players" && !f.msg.players.some((p) => p.id === wb.you)), "Blake pruned", 120_000);
    const after = gone.at - tGone;
    log(`4: Blake's second drop at ${((tGone - t0) / 1000).toFixed(1)} s, pruned ${(after / 1000).toFixed(1)} s after it`);
    log(`4: host's players frames: ${timeline(a, t0).join(" | ")}`);
    expect(after).toBeGreaterThanOrEqual(LOBBY_OFFLINE_MS - 1_000);
    expect(after).toBeLessThan(LOBBY_OFFLINE_MS + 8_000);
    expect(gone.msg.type === "players" && gone.msg.hostId).toBe(wa.you);
  }, 240_000);
});
