/**
 * A protocol-validating WebSocket client for the integration tests (live.test.ts, hibernation.test.ts).
 * Target: `wrangler dev` (global-setup.ts) or LIVE_URL.
 */
import { inject } from "vitest";
import WebSocket from "ws";
import { ServerMsg } from "../../src/protocol";
import { signTicket } from "../../src/ticket";

export const BASE = inject("liveUrl");
export const SECRET = inject("tokenSecret");
export const LOCAL = inject("local");
export const WS_BASE = BASE.replace(/^http/, "ws");
const ORIGIN = "http://localhost:3000";

type Msg = ServerMsg;
const open: Client[] = [];

export class Client {
  ws!: WebSocket;
  frames: { at: number; msg: Msg; raw: string }[] = [];
  heartbeats = 0;
  closed: { code: number; reason: string } | null = null;
  invalid: string[] = [];
  private waiters: (() => void)[] = [];
  private beat: ReturnType<typeof setInterval> | null = null;

  /** `base`: another local `wrangler dev` than the suite's (fuse-latency.test.ts) */
  static async connect(code: string, pk: string, name: string, opts: { host?: boolean; token?: string; origin?: string; base?: string } = {}): Promise<Client> {
    const c = new Client();
    const now = Math.floor(Date.now() / 1000);
    const token = opts.token ?? (await signTicket({ v: 1, code, pk, name, si: pk.startsWith("u:"), host: opts.host, iat: now, exp: now + 600 }, SECRET));
    const wsBase = opts.base ? opts.base.replace(/^http/, "ws") : WS_BASE;
    c.ws = new WebSocket(`${wsBase}/parties/open-house/${code}?token=${encodeURIComponent(token)}`, { headers: { origin: opts.origin ?? ORIGIN } });
    c.ws.on("message", (d) => {
      const raw = d.toString();
      if (raw === "h") {
        c.heartbeats++;
        c.wake();
        return;
      }
      const parsed = ServerMsg.safeParse(JSON.parse(raw));
      if (!parsed.success) c.invalid.push(raw);
      c.frames.push({ at: Date.now(), msg: JSON.parse(raw) as Msg, raw });
      c.wake();
    });
    c.ws.on("close", (code, reason) => {
      c.closed = { code, reason: reason.toString() };
      c.wake();
    });
    c.ws.on("error", () => c.wake());
    open.push(c);
    return c;
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }

  async until<T>(pick: () => T | undefined | null | false, what: string, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout waiting for ${what}; last frames: ${this.frames.slice(-4).map((f) => f.raw.slice(0, 160)).join(" | ")}; closed=${JSON.stringify(this.closed)}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 250);
      });
    }
  }

  next<T extends Msg["type"]>(type: T, pred: (m: Extract<Msg, { type: T }>) => boolean = () => true, ms?: number) {
    return this.until(() => this.frames.map((f) => f.msg).find((m): m is Extract<Msg, { type: T }> => m.type === type && pred(m as Extract<Msg, { type: T }>)), type, ms);
  }

  closeWait() {
    return this.until(() => this.closed, "close");
  }

  /**
   * The client's heartbeat (spec: "h" every HEARTBEAT_MS): the edge answers it without waking
   * the object, so a quiet open house hibernates while its sockets stay alive (no 4010 sweep).
   */
  startHeartbeat(ms = 10_000) {
    this.stopHeartbeat();
    this.beat = setInterval(() => {
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send("h");
    }, ms);
  }

  stopHeartbeat() {
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
  }

  /** frames of one type, in arrival order */
  all<T extends Msg["type"]>(type: T): Extract<Msg, { type: T }>[] {
    return this.frames.map((f) => f.msg).filter((m): m is Extract<Msg, { type: T }> => m.type === type);
  }
}

/** Close every client still open (afterAll). */
export function closeAll(): void {
  for (const c of open) {
    c.stopHeartbeat();
    if (c.ws.readyState === WebSocket.OPEN) c.ws.close();
  }
}
