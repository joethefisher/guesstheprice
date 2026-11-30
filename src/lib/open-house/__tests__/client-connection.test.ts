import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKOFF_MAX_MS,
  LIVENESS_MS,
  OpenHouseConnection,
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

function setup(opts: { ticket?: () => Promise<Ticket> } = {}) {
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
    random: () => 0.5,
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
    expect(t.statuses.at(-1)?.kind).toBe("waiting");
    vi.advanceTimersByTime(BACKOFF_MAX_MS);
    await flush();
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
});
