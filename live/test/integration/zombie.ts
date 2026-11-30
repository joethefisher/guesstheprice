/**
 * A raw-TCP WebSocket client for the integration tests that never answers a Close frame and can
 * keep sending after one (closing.test.ts, reset.test.ts): what a griefer's script does, and what
 * a browser never does. Local `wrangler dev` only (plain TCP to its host:port).
 */
import { randomBytes } from "node:crypto";
import net from "node:net";
import { signTicket } from "../../src/ticket";
import { BASE, SECRET } from "./client";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a masked client text frame */
function frame(m: unknown): Buffer {
  const p = Buffer.from(JSON.stringify(m));
  const mask = randomBytes(4);
  const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : Buffer.from([0x81, 0x80 | 126, p.length >> 8, p.length & 255]);
  const body = Buffer.from(p.map((b: number, i: number) => b ^ mask[i % 4]));
  return Buffer.concat([head, mask, body]);
}

/** A raw WebSocket client that never answers a Close frame and can keep sending after one. */
export class Zombie {
  frames: { at: number; msg: { type: string; [k: string]: unknown } }[] = [];
  closeFrame: { at: number; code: number | null; reason: string } | null = null;
  tcpClosedAt: number | null = null;
  private buf = Buffer.alloc(0);
  private upgraded = false;
  private sock!: net.Socket;

  /** `base`: another local `wrangler dev` than the suite's (fuse-latency.test.ts) */
  static async connect(code: string, pk: string, name: string, base = BASE): Promise<Zombie> {
    const z = new Zombie();
    const url = new URL(base);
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
    if (!this.sock.destroyed) this.sock.write(frame(m));
  }

  /** `n` frames in ONE write: back to back on the wire, as fast as TCP takes them (PR #20 review) */
  burst(n: number, m: (i: number) => unknown) {
    if (!this.sock.destroyed) this.sock.write(Buffer.concat(Array.from({ length: n }, (_, i) => frame(m(i)))));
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
