/**
 * Review 4, finding 1 on real workerd: a client that NEVER answers a Close frame (a raw TCP
 * WebSocket client, below). workerd keeps such a socket in getWebSockets() and delivers what it
 * sends (Cloudflare docs, DurableObjectState.getWebSockets), so the shell marks every socket it
 * closes and drops what a marked socket sends; one that keeps sending is cut by ctx.abort().
 *
 *  1. 4029 zombie: flooded, closed 4029, then 3 renames: none reaches the host. It keeps sending:
 *     the server cuts its TCP within LATE_MAX frames, it is barred (4029) when it comes back, and
 *     the host (cut by the reset too) gets straight back into the same seat.
 *  2. 4010 zombie host: its connection goes silent and never answers the stale sweep's close. The
 *     guest becomes host at +15 s and the host is pruned at +60 s after the sweep (was +180 s:
 *     every wake re-attached the zombie and cleared its stored drop).
 *
 * Local `wrangler dev` only (raw TCP to 127.0.0.1; about 2.5 min, the two run concurrently).
 */
import { randomBytes } from "node:crypto";
import net from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { generateCode } from "../../src/codes";
import { CLOSE, HOST_OFFLINE_MS, LOBBY_OFFLINE_MS, STALE_MS } from "../../src/protocol";
import { LATE_MAX } from "../../src/shell";
import { signTicket } from "../../src/ticket";
import { BASE, Client, LOCAL, SECRET, closeAll } from "./client";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[closing] ${s}`);

afterAll(closeAll);

/** A raw WebSocket client that never answers a Close frame and can keep sending after one. */
class Zombie {
  frames: { at: number; msg: { type: string; [k: string]: unknown } }[] = [];
  closeFrame: { at: number; code: number | null; reason: string } | null = null;
  tcpClosedAt: number | null = null;
  private buf = Buffer.alloc(0);
  private upgraded = false;
  private sock!: net.Socket;

  static async connect(code: string, pk: string, name: string): Promise<Zombie> {
    const z = new Zombie();
    const url = new URL(BASE);
    const now = Math.floor(Date.now() / 1000);
    const token = await signTicket({ v: 1, code, pk, name, si: pk.startsWith("u:"), iat: now, exp: now + 600 }, SECRET);
    await new Promise<void>((resolve, reject) => {
      const s = net.connect(Number(url.port), url.hostname);
      z.sock = s;
      s.on("connect", () => {
        s.write(
          `GET /parties/open-house/${code}?token=${encodeURIComponent(token)} HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\nOrigin: http://localhost:3000\r\n\r\n`,
        );
      });
      s.on("data", (d) => {
        z.buf = Buffer.concat([z.buf, d]);
        if (!z.upgraded) {
          const i = z.buf.indexOf("\r\n\r\n");
          if (i < 0) return;
          const head = z.buf.subarray(0, i).toString();
          if (!head.startsWith("HTTP/1.1 101")) return reject(new Error(head.split("\r\n")[0]));
          z.upgraded = true;
          z.buf = z.buf.subarray(i + 4);
          resolve();
        }
        z.parse();
      });
      s.on("close", () => (z.tcpClosedAt = Date.now()));
      s.on("error", () => {});
    });
    return z;
  }

  private parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const op = this.buf[0] & 0x0f;
      let len = this.buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        off = 10;
      }
      if (this.buf.length < off + len) return;
      const payload = this.buf.subarray(off, off + len);
      this.buf = this.buf.subarray(off + len);
      if (op === 1) {
        const raw = payload.toString();
        this.frames.push({ at: Date.now(), msg: raw === "h" ? { type: "h" } : JSON.parse(raw) });
      } else if (op === 8) this.closeFrame = { at: Date.now(), code: payload.length >= 2 ? payload.readUInt16BE(0) : null, reason: payload.subarray(2).toString() };
    }
  }

  get you(): string | undefined {
    return this.frames.find((f) => f.msg.type === "welcome")?.msg.you as string | undefined;
  }

  /** a masked client text frame, sent whether or not the server has closed */
  send(m: unknown) {
    const p = Buffer.from(JSON.stringify(m));
    const mask = randomBytes(4);
    const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255]);
    const body = Buffer.from(p.map((b: number, i: number) => b ^ mask[i % 4]));
    if (!this.sock.destroyed) this.sock.write(Buffer.concat([head, mask, body]));
  }

  async until<T>(pick: () => T | null | undefined | false, what: string, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error(`zombie: timeout waiting for ${what}`);
      await sleep(50);
    }
  }

  destroy() {
    this.sock.destroy();
  }
}

const roster = (m: { players: { name: string; isHost: boolean; connected: boolean }[] }) => m.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`).join(",");

describe.runIf(LOCAL)(`closed sockets that keep talking @ ${BASE}`, () => {
  it.concurrent("1. a 4029 zombie: its renames never land, its TCP is cut within LATE_MAX frames, it is barred; the host gets back in", async () => {
    const code = generateCode();
    const a = await Client.connect(code, "u:cl1-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    a.startHeartbeat();
    const z = await Zombie.connect(code, "a:cl1-z", "Zed");
    await z.until(() => z.you, "welcome");
    await a.next("players", (m) => m.players.length === 2);
    for (let i = 0; i < 15; i++) z.send({ type: "ping", t: i });
    const cf = await z.until(() => z.closeFrame, "close frame");
    expect(cf.code).toBe(CLOSE.rateLimited);
    await a.next("players", (m) => m.players.some((p) => p.name === "Zed" && !p.connected), 5_000); // detached at once
    log(`1: zombie closed ${cf.code} "${cf.reason}" after a 15-ping burst; host sees Zed offline`);
    const renamed: string[] = [];
    for (let i = 1; i <= 3; i++) {
      await sleep(2_500); // its message bucket has refilled: before the fix these were applied
      z.send({ type: "rename", name: `Ghost${i}` });
    }
    await sleep(1_500);
    for (const f of a.frames) if (f.msg.type === "players" && f.msg.players.some((p) => p.name.startsWith("Ghost"))) renamed.push(roster(f.msg));
    expect(renamed).toEqual([]);
    expect(z.tcpClosedAt).toBeNull(); // 1 + 3 late frames so far: not cut yet
    // it keeps talking: cut within LATE_MAX frames after its close (15 - 11 + 3 late already)
    let sent = 0;
    while (z.tcpClosedAt === null && sent < LATE_MAX + 20) {
      z.send({ type: "ping", t: sent++ });
      await sleep(100);
    }
    await z.until(() => z.tcpClosedAt, "the server cutting the zombie's TCP", 5_000);
    log(`1: zombie's TCP cut by the server after ${sent} more frames (LATE_MAX ${LATE_MAX}); host socket: ${JSON.stringify(a.closed)}`);
    expect(sent).toBeLessThanOrEqual(LATE_MAX);
    // the reset cut every socket of this open house; the host (same address as the zombie here:
    // every client of wrangler dev is 127.0.0.1) is already a player, so it gets back in
    await a.until(() => a.closed, "host socket closed by the reset", 5_000);
    const a2 = await Client.connect(code, "u:cl1-host", "Avery", { host: true });
    const wa2 = await a2.next("welcome");
    expect(wa2.you).toBe(wa.you);
    expect(wa2.snapshot.hostId).toBe(wa.you);
    log(`1: host back: same seat, roster [${roster(wa2.snapshot)}]`);
    // barred here for BAR_MS: the zombie's key, and new keys from its address
    const zb = await Client.connect(code, "a:cl1-z", "Zed");
    const closed = await zb.closeWait();
    expect(closed.code).toBe(CLOSE.rateLimited);
    const nb = await Client.connect(code, "a:cl1-new-key", "Zed2");
    const closedNew = await nb.closeWait();
    expect(closedNew.code).toBe(CLOSE.rateLimited);
    expect(nb.frames.filter((f) => f.msg.type === "welcome")).toEqual([]);
    log(`1: zombie's key comes back → close ${closed.code} "${closed.reason}"; a new key from its address → ${closedNew.code}`);
    a2.ws.close();
  }, 60_000);

  it.concurrent("2. a 4010-swept host that never answers is replaced at +15 s and pruned at +60 s after the sweep (was +180 s)", async () => {
    const code = generateCode();
    const z = await Zombie.connect(code, "u:cl2-host", "Avery");
    await z.until(() => z.you, "welcome");
    const b = await Client.connect(code, "a:cl2-guest", "Blake");
    const wb = await b.next("welcome");
    b.startHeartbeat();
    const zid = z.you!;
    expect(wb.snapshot.hostId).toBe(zid);
    await sleep(STALE_MS + 3_000); // the host's connection is silent: no frame, no heartbeat
    const tPing = Date.now();
    b.send({ type: "ping", t: 1 }); // the object runs: sweep() closes the silent host 4010
    await b.until(() => b.frames.find((f) => f.at >= tPing && f.msg.type === "players" && f.msg.players.some((p) => p.id === zid && !p.connected)), "host offline", 10_000);
    const swept = Date.now();
    const cf = await z.until(() => z.closeFrame, "the zombie's 4010 close frame", 5_000);
    expect(cf.code).toBe(CLOSE.stale);
    log(`2: host swept (${cf.code} "${cf.reason}"), zombie never answers`);
    const host = await b.until(() => b.frames.find((f) => f.at >= swept && f.msg.type === "host" && f.msg.hostId === wb.you), "guest becomes host", HOST_OFFLINE_MS + 10_000);
    const pruned = await b.until(
      () => b.frames.find((f) => f.at >= swept && f.msg.type === "players" && !f.msg.players.some((p) => p.id === zid)),
      "host pruned",
      LOBBY_OFFLINE_MS + 20_000,
    );
    const hostAfter = (host.at - swept) / 1000;
    const prunedAfter = (pruned.at - swept) / 1000;
    log(`2: guest became host at +${hostAfter.toFixed(1)} s, zombie host pruned at +${prunedAfter.toFixed(1)} s after the sweep; zombie TCP ${z.tcpClosedAt ? "closed" : "still open (never sent anything: harmless)"}`);
    expect(hostAfter).toBeLessThan(HOST_OFFLINE_MS / 1000 + 5);
    expect(prunedAfter).toBeGreaterThan(LOBBY_OFFLINE_MS / 1000 - 5);
    expect(prunedAfter).toBeLessThan(LOBBY_OFFLINE_MS / 1000 + 10);
    // and nothing after: no wake brings the zombie back
    await sleep(25_000);
    const later = b.frames.filter((f) => f.at > pruned.at && f.msg.type === "players");
    expect(later).toEqual([]);
    b.ws.close();
    z.destroy();
  }, 240_000);
});
