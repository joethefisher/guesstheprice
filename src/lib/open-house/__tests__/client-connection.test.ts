import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  LIVENESS_MS,
  OpenHouseConnection,
  PROBE_TIMEOUT_MS,
  RATE_LIMITED_RETRY_MS,
  TicketError,
  backoffMs,
  type ConnStatus,
  type Ticket,
  type WsLike,
} from "@/lib/open-house/client/connection";
import { CLOSE, DEFAULT_SETTINGS, HEARTBEAT, HEARTBEAT_MS, type ServerMsg } from "@/lib/open-house/protocol";

class FakeWs implements WsLike {
  static all: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeWs.all.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
  // test drivers
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  recv(msg: ServerMsg | string) {
    this.onmessage?.({ data: typeof msg === "string" ? msg : JSON.stringify(msg) });
  }
  serverClose(code: number, reason = "") {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  json(): Record<string, unknown>[] {
    return this.sent.filter((s) => s !== HEARTBEAT).map((s) => JSON.parse(s));
  }
}

const snapshot = (serverNow: number) => ({
  type: "snapshot" as const,
  phase: "lobby" as const,
  code: "K7Q4XM",
  settings: DEFAULT_SETTINGS,
  players: [],
  hostId: null,
  standings: [],
  serverNow,
});
const welcome = (serverNow: number, you = "p1"): ServerMsg => ({ type: "welcome", v: 1, you, serverNow, snapshot: snapshot(serverNow) });

function setup(opts: { ticket?: () => Promise<Ticket>; random?: () => number } = {}) {
  let n = 0;
  const fetchTicket = vi.fn(opts.ticket ?? (async () => ({ token: `tok${++n}`, wsUrl: "ws://live.test/parties/open-house/K7Q4XM", expiresAt: Date.now() + 600_000 })));
  const statuses: ConnStatus[] = [];
  const messages: ServerMsg[] = [];
  const clock: number[] = [];
  const conn = new OpenHouseConnection({
    fetchTicket,
    onMessage: (m) => messages.push(m),
    onStatus: (s) => statuses.push(s),
    onClock: (o) => clock.push(o),
    createSocket: (url) => new FakeWs(url),
    random: opts.random ?? (() => 0.5),
  });
  return { conn, fetchTicket, statuses, messages, clock, last: () => FakeWs.all[FakeWs.all.length - 1] };
}

/** Let the ticket promise resolve. */
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  FakeWs.all = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("OpenHouseConnection", () => {
  it("fetches a ticket, connects with it, and is open only once the welcome arrives", async () => {
    const t = setup();
    t.conn.start();
    expect(t.statuses.at(-1)).toEqual({ kind: "connecting", attempt: 1 });
    await flush();
    expect(t.last().url).toBe("ws://live.test/parties/open-house/K7Q4XM?token=tok1");
    t.last().open();
    expect(t.conn.send({ type: "start" })).toBe(false); // not before welcome
    t.last().recv(welcome(1_000_500));
    expect(t.statuses.at(-1)).toEqual({ kind: "open" });
    expect(t.conn.send({ type: "start" })).toBe(true);
    expect(t.messages.map((m) => m.type)).toEqual(["welcome"]);
  });

  it("sends the heartbeat frame every 20 s while open", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv(welcome(Date.now()));
    const beats = () => t.last().sent.filter((s) => s === HEARTBEAT).length;
    expect(beats()).toBe(0);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    t.last().recv(HEARTBEAT); // the edge answers
    expect(beats()).toBe(1);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    t.last().recv(HEARTBEAT);
    expect(beats()).toBe(2);
    expect(t.messages.every((m) => m.type !== ("h" as never))).toBe(true); // "h" never reaches the app
  });

  it("drops a half-open socket (no frame, not even the heartbeat reply) and reconnects with a fresh ticket", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    const first = t.last();
    first.open();
    first.recv(welcome(Date.now()));
    vi.advanceTimersByTime(LIVENESS_MS + HEARTBEAT_MS);
    expect(first.closedWith).not.toBeNull();
    expect(t.statuses.some((s) => s.kind === "waiting")).toBe(true);
    vi.advanceTimersByTime(BACKOFF_MAX_MS);
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(2);
    expect(t.last()).not.toBe(first);
    expect(t.last().url).toContain("token=tok2");
  });

  it("reconnects after an abnormal close with backoff, a NEW ticket each time, and resets once welcomed", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv(welcome(Date.now()));
    t.last().serverClose(1006);
    const waiting = t.statuses.at(-1) as Extract<ConnStatus, { kind: "waiting" }>;
    expect(waiting.kind).toBe("waiting");
    expect(waiting.retryAt - Date.now()).toBe(backoffMs(1, () => 0.5));
    vi.advanceTimersByTime(backoffMs(1, () => 0.5));
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(2);
    // fails again before the welcome: the next wait is longer
    t.last().serverClose(1006);
    const w2 = t.statuses.at(-1) as Extract<ConnStatus, { kind: "waiting" }>;
    expect(w2.retryAt - Date.now()).toBe(backoffMs(2, () => 0.5));
    expect(backoffMs(2, () => 0.5)).toBeGreaterThan(backoffMs(1, () => 0.5));
    vi.advanceTimersByTime(w2.retryAt - Date.now());
    await flush();
    t.last().open();
    t.last().recv(welcome(Date.now()));
    expect(t.statuses.at(-1)).toEqual({ kind: "open" });
    // after a welcome the attempt counter starts over
    t.last().serverClose(CLOSE.stale);
    const w3 = t.statuses.at(-1) as Extract<ConnStatus, { kind: "waiting" }>;
    expect(w3.retryAt - Date.now()).toBe(backoffMs(1, () => 0.5));
  });

  it("4001 (bad ticket) refetches at once, without a backoff", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().serverClose(CLOSE.token);
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(2);
    expect(t.last().url).toContain("token=tok2");
  });

  it.each([
    [CLOSE.kicked, "kicked"],
    [CLOSE.full, "full"],
    [CLOSE.gone, "gone"],
    [CLOSE.replaced, "replaced"],
    [CLOSE.break, "break"],
  ])("close %i ends the session (%s) and never retries", async (code, reason) => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv(welcome(Date.now()));
    t.last().serverClose(code);
    expect(t.statuses.at(-1)).toEqual({ kind: "ended", reason });
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(1);
  });

  it("an error frame announcing a refusal ends the session before the TCP close lands", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv({ type: "error", code: "full", message: "full" });
    expect(t.statuses.at(-1)).toEqual({ kind: "ended", reason: "full" });
    expect(t.last().closedWith).not.toBeNull();
  });

  it("kicked: the message ends the session", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv(welcome(Date.now()));
    t.last().recv({ type: "kicked" });
    expect(t.statuses.at(-1)).toEqual({ kind: "ended", reason: "kicked" });
  });

  it.each([
    [404, "not_found", { kind: "ended", reason: "gone" }],
    [404, "ended", { kind: "ended", reason: "gone" }],
    [400, "name_required", { kind: "ended", reason: "name_required" }],
    [400, "invalid_name", { kind: "ended", reason: "invalid_name" }],
    [503, "not_configured", { kind: "ended", reason: "unavailable" }],
  ])("ticket %i %s → %j", async (status, code, want) => {
    const t = setup({ ticket: async () => Promise.reject(new TicketError(status, code)) });
    t.conn.start();
    await flush();
    expect(t.statuses.at(-1)).toEqual(want);
    expect(FakeWs.all).toHaveLength(0);
  });

  it("a rate-limited or failed ticket request is retried", async () => {
    let calls = 0;
    const t = setup({
      ticket: async () => {
        calls++;
        if (calls === 1) throw new TicketError(429, "Too many requests");
        if (calls === 2) throw new TypeError("network");
        return { token: "ok", wsUrl: "ws://live.test/x", expiresAt: 0 };
      },
    });
    t.conn.start();
    await flush();
    const w = t.statuses.at(-1) as Extract<ConnStatus, { kind: "waiting" }>;
    expect(w.kind).toBe("waiting");
    // a 429 waits the rate-limit delay (retrying a rate limit every 3 s only extends it)
    expect(w.retryAt - Date.now()).toBe(RATE_LIMITED_RETRY_MS);
    vi.advanceTimersByTime(RATE_LIMITED_RETRY_MS);
    await flush();
    expect(calls).toBe(2);
    // a network failure: the normal backoff
    vi.advanceTimersByTime(BACKOFF_MAX_MS);
    await flush();
    expect(calls).toBe(3);
    expect(t.last().url).toBe("ws://live.test/x?token=ok");
  });

  it("clock: welcome gives a first offset, a ping/pong refines it by RTT/2", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    const ws = t.last();
    ws.open();
    ws.recv(welcome(Date.now() + 5_000)); // server 5 s ahead (one-way latency unknown)
    expect(t.conn.offset).toBe(5_000);
    const ping = ws.json().find((m) => m.type === "ping")!;
    expect(ping.t).toBe(Date.now());
    vi.advanceTimersByTime(200); // RTT 200 ms
    ws.recv({ type: "pong", t: ping.t as number, serverNow: (ping.t as number) + 4_000 + 100 });
    // the server read its clock RTT/2 after the ping left: offset = serverNow + RTT/2 - now
    expect(t.conn.offset).toBe(4_000);
    expect(t.clock).toEqual([5_000, 4_000]);
  });

  it("nudge() skips the backoff when back online", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().serverClose(1006);
    expect(t.statuses.at(-1)?.kind).toBe("waiting");
    t.conn.nudge();
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(2);
  });

  it("leave() tells the server and ends the session for good", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    const ws = t.last();
    ws.open();
    ws.recv(welcome(Date.now()));
    t.conn.leave();
    expect(ws.json().some((m) => m.type === "leave")).toBe(true);
    expect(t.statuses.at(-1)).toEqual({ kind: "ended", reason: "left" });
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(t.fetchTicket).toHaveBeenCalledTimes(1);
  });

  it("ignores frames that aren't protocol messages", async () => {
    const t = setup();
    t.conn.start();
    await flush();
    t.last().open();
    t.last().recv("not json");
    t.last().recv(JSON.stringify({ type: "from_the_future", x: 1 }));
    expect(t.messages).toEqual([]);
  });

  describe("PR #21 review: reconnect inside the server's 10 s resume grace", () => {
    it("backoff schedule: 0.5 s, 1, 2, then 2.4 s, ±25 % jitter, never above 3 s (jitter included)", () => {
      const mid = [1, 2, 3, 4, 5, 6, 10, 50].map((a) => backoffMs(a, () => 0.5));
      expect(mid).toEqual([500, 1_000, 2_000, 2_400, 2_400, 2_400, 2_400, 2_400]);
      for (let a = 1; a <= 60; a++) {
        for (const r of [0, 0.25, 0.5, 0.75, 0.999999]) {
          const d = backoffMs(a, () => r);
          expect(d).toBeLessThanOrEqual(BACKOFF_MAX_MS);
          expect(d).toBeGreaterThanOrEqual(375);
        }
      }
      expect(BACKOFF_MAX_MS).toBe(3_000);
      // PR #20's client contract (live/src/protocol.ts): RECONNECT_MAX_DELAY_MS = 4 s, RESUME_GRACE_MS = 10 s,
      // RECONNECT_HANDSHAKE_MS = 1.5 s. Two worst-case waits and a handshake land inside the grace.
      expect(BACKOFF_MAX_MS).toBeLessThanOrEqual(4_000);
      expect(2 * BACKOFF_MAX_MS + 1_500).toBeLessThan(10_000);
    });

    it("a 12 s outage: every retry is ≤ 3 s apart, and the first after the network returns lands within 3 s", async () => {
      let down = true;
      const t = setup({ random: () => 0.999999 }); // worst-case jitter every time
      t.conn.start();
      await flush();
      t.last().open();
      t.last().recv(welcome(Date.now()));
      const cut = Date.now();
      t.last().serverClose(1006);
      const attempts: number[] = [];
      const onNewSocket = () => {
        attempts.push(Date.now() - cut);
        if (down) t.last().serverClose(1006);
        else {
          t.last().open();
          t.last().recv(welcome(Date.now()));
        }
      };
      let seen = FakeWs.all.length;
      for (let ms = 0; ms < 20_000 && t.conn.current.kind !== "open"; ms += 50) {
        if (Date.now() - cut >= 12_000) down = false;
        vi.advanceTimersByTime(50);
        await flush();
        if (FakeWs.all.length > seen) {
          seen = FakeWs.all.length;
          onNewSocket();
        }
      }
      expect(t.conn.current.kind).toBe("open");
      expect(attempts.length).toBeGreaterThanOrEqual(6); // 0.5 + 1 + 2 + 3 x 3 s: 6+ tries in 12 s
      const gaps = attempts.map((a, i) => a - (i === 0 ? 0 : attempts[i - 1]));
      expect(Math.max(...gaps)).toBeLessThanOrEqual(BACKOFF_MAX_MS + 50);
      expect(attempts.at(-1)! - 12_000).toBeLessThanOrEqual(BACKOFF_MAX_MS + 50);
    });

    it("a 4029 (rate-limited socket) still retries within the cap", async () => {
      const t = setup({ random: () => 0.999999 });
      t.conn.start();
      await flush();
      t.last().open();
      t.last().recv(welcome(Date.now()));
      t.last().serverClose(CLOSE.rateLimited);
      const w = t.statuses.at(-1) as Extract<ConnStatus, { kind: "waiting" }>;
      expect(w.retryAt - Date.now()).toBeLessThanOrEqual(BACKOFF_MAX_MS);
    });
  });

  describe("PR #21 review: half-open sockets (probe)", () => {
    async function openConn() {
      const t = setup();
      t.conn.start();
      await flush();
      const ws = t.last();
      ws.open();
      ws.recv(welcome(Date.now()));
      vi.advanceTimersByTime(3_500); // past the second clock ping
      ws.sent = [];
      return { t, ws };
    }
    const pings = (ws: FakeWs) => ws.json().filter((m) => m.type === "ping");

    it("probe(): no pong within PROBE_TIMEOUT_MS → drop the socket and reconnect at once with a fresh ticket", async () => {
      const { t, ws } = await openConn();
      t.conn.probe();
      expect(pings(ws)).toHaveLength(1);
      vi.advanceTimersByTime(PROBE_TIMEOUT_MS - 1);
      expect(ws.closedWith).toBeNull();
      vi.advanceTimersByTime(1);
      expect(ws.closedWith).not.toBeNull();
      await flush();
      expect(t.fetchTicket).toHaveBeenCalledTimes(2);
      expect(t.last()).not.toBe(ws);
      expect(t.last().url).toContain("token=tok2");
    });

    it("probe(): a pong for the probe's ping keeps the socket", async () => {
      const { t, ws } = await openConn();
      t.conn.probe();
      const ping = pings(ws)[0];
      vi.advanceTimersByTime(300);
      ws.recv({ type: "pong", t: ping.t as number, serverNow: Date.now() });
      vi.advanceTimersByTime(PROBE_TIMEOUT_MS * 2);
      expect(ws.closedWith).toBeNull();
      expect(t.fetchTicket).toHaveBeenCalledTimes(1);
      expect(t.conn.current).toEqual({ kind: "open" });
    });

    it("probe(): other frames (or an older ping's pong) don't count, only a round trip does", async () => {
      const { t, ws } = await openConn();
      const old = Date.now() - 10_000;
      vi.advanceTimersByTime(10);
      t.conn.probe();
      ws.recv(HEARTBEAT);
      ws.recv({ type: "pong", t: old, serverNow: Date.now() });
      vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
      expect(ws.closedWith).not.toBeNull();
    });

    it("probe() while one is running doesn't restart it; while waiting it reconnects now; while connecting it does nothing", async () => {
      const { t, ws } = await openConn();
      t.conn.probe();
      vi.advanceTimersByTime(PROBE_TIMEOUT_MS - 500);
      t.conn.probe();
      expect(pings(ws)).toHaveLength(1);
      vi.advanceTimersByTime(500);
      expect(ws.closedWith).not.toBeNull(); // the first probe's deadline held
      await flush();
      expect(t.conn.current.kind).toBe("connecting");
      t.conn.probe(); // connecting: the connect is the probe
      expect(t.fetchTicket).toHaveBeenCalledTimes(2);
      t.last().serverClose(1006);
      expect(t.conn.current.kind).toBe("waiting");
      t.conn.probe(); // waiting: skip the backoff
      await flush();
      expect(t.fetchTicket).toHaveBeenCalledTimes(3);
    });

    it("a socket closed normally clears the probe (no stray reconnect later)", async () => {
      const { t, ws } = await openConn();
      t.conn.probe();
      t.conn.stop();
      vi.advanceTimersByTime(PROBE_TIMEOUT_MS * 2);
      await flush();
      expect(t.fetchTicket).toHaveBeenCalledTimes(1);
      expect(ws.closedWith).not.toBeNull();
    });
  });
});
