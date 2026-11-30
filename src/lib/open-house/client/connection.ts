/**
 * The Open House socket client (spec multiplayer §5, §6, §10). A plain WebSocket with:
 *
 *  - a fresh join ticket before EVERY (re)connect (tickets live 10 min and may become single-use);
 *  - reconnect with capped exponential backoff + jitter, reset once a `welcome` arrives;
 *  - the worker's heartbeat: the text frame "h" every 20 s (the edge answers "h" without waking
 *    the object), plus a liveness watchdog that drops a half-open socket;
 *  - the clock offset (`serverNow − Date.now()`), from `welcome` and refined by ping/pong (RTT/2);
 *  - the close codes (protocol.ts CLOSE): which ones end the session, which ones retry.
 *
 * No React here: `useOpenHouse` wraps it. Everything time- or network-related is injectable,
 * so the unit tests drive it with a fake socket and fake timers.
 */
import { CLOSE, HEARTBEAT, HEARTBEAT_MS, ServerMsg, type ClientMsg } from "@/lib/open-house/protocol";

export interface Ticket {
  token: string;
  wsUrl: string;
  expiresAt: number;
  name?: string;
}

/** A ticket request the server refused (HTTP status + its `error` code). */
export class TicketError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`ticket ${status} ${code}`);
  }
}

export type FetchTicket = (signal: AbortSignal) => Promise<Ticket>;

/** The slice of the browser WebSocket this client uses. */
export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type WsFactory = (url: string) => WsLike;

/** Why a session ended for good (no automatic retry). */
export type EndReason =
  | "kicked"
  | "full"
  | "gone"
  | "replaced"
  | "break"
  | "left"
  | "name_required"
  | "invalid_name"
  | "unavailable";

export type ConnStatus =
  | { kind: "idle" }
  | { kind: "connecting"; attempt: number }
  | { kind: "open" }
  | { kind: "waiting"; attempt: number; retryAt: number }
  | { kind: "ended"; reason: EndReason };

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export interface ConnectionOpts {
  fetchTicket: FetchTicket;
  onMessage: (msg: ServerMsg) => void;
  onStatus?: (st: ConnStatus) => void;
  /** Called whenever the clock offset estimate changes. */
  onClock?: (offsetMs: number) => void;
  createSocket?: WsFactory;
  timers?: Timers;
  now?: () => number;
  random?: () => number;
}

/** Reconnect backoff: 0.5 s, 1, 2, 4, 8, 10, 10 … (±25 % jitter). */
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 10_000;
/** No frame at all (not even the edge's "h" reply) for this long = the socket is dead. */
export const LIVENESS_MS = HEARTBEAT_MS * 2 + 5_000;
/** Clock samples: one ping right after welcome, one shortly after, then this often. */
export const PING_EVERY_MS = 60_000;
export const PING_SECOND_MS = 3_000;

export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** Close codes that end the session (anything else reconnects). */
export function endReasonForClose(code: number): EndReason | null {
  switch (code) {
    case CLOSE.kicked:
      return "kicked";
    case CLOSE.full:
      return "full";
    case CLOSE.gone:
      return "gone";
    case CLOSE.replaced:
      return "replaced";
    case CLOSE.break:
      return "break";
    default:
      return null;
  }
}

/** Ticket refusals that end the session; null = transient, retry with backoff. */
export function endReasonForTicket(e: TicketError): EndReason | null {
  if (e.status === 404) return "gone";
  if (e.code === "name_required") return "name_required";
  if (e.code === "invalid_name") return "invalid_name";
  if (e.status === 503 || e.status === 403) return "unavailable";
  if (e.status === 429 || e.status >= 500) return null;
  return "unavailable";
}

const defaultTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

const OPEN = 1;

export class OpenHouseConnection {
  private ws: WsLike | null = null;
  private status: ConnStatus = { kind: "idle" };
  private attempt = 0;
  /** Consecutive retries since the last welcome (drives the backoff). */
  private failures = 0;
  private tokenFailures = 0;
  private retryTimer: unknown = null;
  private heartbeatTimer: unknown = null;
  private pingTimer: unknown = null;
  private abort: AbortController | null = null;
  private lastFrameAt = 0;
  private welcomed = false;
  /** An `error` frame that announces a refusal close (full / break / expired). */
  private pendingEnd: EndReason | null = null;
  private bestRtt = Infinity;
  private bestAt = 0;
  private haveRttSample = false;
  offset = 0;

  private readonly timers: Timers;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly createSocket: WsFactory;

  constructor(private readonly opts: ConnectionOpts) {
    this.timers = opts.timers ?? defaultTimers;
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.createSocket = opts.createSocket ?? ((url) => new WebSocket(url) as unknown as WsLike);
  }

  get current(): ConnStatus {
    return this.status;
  }

  /** A method, not an inline check: TS would keep a narrowed `this.status` across awaits. */
  private ended(): boolean {
    return this.status.kind === "ended";
  }

  start(): void {
    if (this.status.kind !== "idle") return;
    void this.connect();
  }

  /** Reconnect now if waiting on a backoff (back online, tab visible again). */
  nudge(): void {
    if (this.status.kind !== "waiting") return;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.connect();
  }

  /** Send a client message. False when the socket isn't open (nothing is queued). */
  send(msg: ClientMsg): boolean {
    if (!this.ws || this.ws.readyState !== OPEN || !this.welcomed) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** Leave the open house for good (the server removes or marks the player). */
  leave(): void {
    if (this.ws && this.ws.readyState === OPEN) this.ws.send(JSON.stringify({ type: "leave" } satisfies ClientMsg));
    this.end("left");
  }

  /** Tear down without telling the server (unmount). */
  stop(): void {
    this.end("left", false);
  }

  // ------------------------------------------------------------------ internals

  private setStatus(st: ConnStatus): void {
    this.status = st;
    this.opts.onStatus?.(st);
  }

  private async connect(): Promise<void> {
    if (this.ended()) return;
    this.attempt++;
    this.setStatus({ kind: "connecting", attempt: this.attempt });
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    let ticket: Ticket;
    try {
      ticket = await this.opts.fetchTicket(abort.signal);
    } catch (e) {
      if (abort.signal.aborted || this.ended()) return;
      if (e instanceof TicketError) {
        const reason = endReasonForTicket(e);
        if (reason) return this.end(reason, false);
      }
      return this.scheduleRetry();
    }
    if (abort.signal.aborted || this.ended()) return;

    const sep = ticket.wsUrl.includes("?") ? "&" : "?";
    let ws: WsLike;
    try {
      ws = this.createSocket(`${ticket.wsUrl}${sep}token=${encodeURIComponent(ticket.token)}`);
    } catch {
      return this.scheduleRetry();
    }
    this.ws = ws;
    this.welcomed = false;
    this.pendingEnd = null;
    this.lastFrameAt = this.now();

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastFrameAt = this.now();
      this.startHeartbeat(ws);
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      this.lastFrameAt = this.now();
      if (typeof ev.data !== "string") return;
      if (ev.data === HEARTBEAT) return;
      let raw: unknown;
      try {
        raw = JSON.parse(ev.data);
      } catch {
        return;
      }
      const parsed = ServerMsg.safeParse(raw);
      if (!parsed.success) return; // a newer server's message: ignore (forward compatible)
      this.handle(ws, parsed.data);
    };
    ws.onerror = () => {
      /* the close event follows */
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.dropSocket();
      if (this.ended()) return;
      const reason = this.pendingEnd ?? endReasonForClose(ev.code);
      if (reason) return this.end(reason, false);
      if (ev.code === CLOSE.token) {
        // A ticket the worker refused (expired, clock skew): fetch a fresh one at once, twice.
        this.tokenFailures++;
        if (this.tokenFailures <= 2) {
          void this.connect();
          return;
        }
      }
      if (ev.code === CLOSE.rateLimited) this.failures = Math.max(this.failures, 5);
      this.scheduleRetry();
    };
  }

  private handle(ws: WsLike, msg: ServerMsg): void {
    const now = this.now();
    if (msg.type === "welcome") {
      this.welcomed = true;
      this.attempt = 0;
      this.failures = 0;
      this.tokenFailures = 0;
      if (!this.haveRttSample) this.setOffset(msg.serverNow - now);
      this.setStatus({ kind: "open" });
      this.sendPing(ws);
      this.timers.clearInterval(this.pingTimer);
      this.timers.setTimeout(() => this.ws === ws && this.sendPing(ws), PING_SECOND_MS);
      this.pingTimer = this.timers.setInterval(() => this.ws === ws && this.sendPing(ws), PING_EVERY_MS);
    } else if (msg.type === "pong") {
      const rtt = now - msg.t;
      if (rtt >= 0 && rtt < 30_000 && (rtt <= this.bestRtt || now - this.bestAt > 5 * 60_000)) {
        this.bestRtt = rtt;
        this.bestAt = now;
        this.haveRttSample = true;
        this.setOffset(msg.serverNow + rtt / 2 - now);
      }
    } else if (msg.type === "error") {
      // These arrive right before a refusal close; act on them now (the TCP close can trail).
      const end: EndReason | null = msg.code === "full" ? "full" : msg.code === "break" ? "break" : msg.code === "expired" ? "gone" : null;
      if (end) {
        this.pendingEnd = end;
        this.opts.onMessage(msg);
        this.end(end, false);
        return;
      }
    } else if (msg.type === "kicked") {
      this.opts.onMessage(msg);
      this.end("kicked", false);
      return;
    }
    this.opts.onMessage(msg);
  }

  private setOffset(o: number): void {
    this.offset = Math.round(o);
    this.opts.onClock?.(this.offset);
  }

  private sendPing(ws: WsLike): void {
    if (ws.readyState !== OPEN) return;
    ws.send(JSON.stringify({ type: "ping", t: this.now() } satisfies ClientMsg));
  }

  private startHeartbeat(ws: WsLike): void {
    this.timers.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = this.timers.setInterval(() => {
      if (this.ws !== ws) return;
      if (this.now() - this.lastFrameAt > LIVENESS_MS) {
        // Half-open: no frame, not even the edge's "h" reply. Drop it and reconnect.
        this.dropSocket(true);
        if (!this.ended()) this.scheduleRetry();
        return;
      }
      if (ws.readyState === OPEN) ws.send(HEARTBEAT);
    }, HEARTBEAT_MS);
  }

  /** Forget the current socket (and optionally close it), stopping its timers. */
  private dropSocket(close = false): void {
    const ws = this.ws;
    this.ws = null;
    this.welcomed = false;
    this.timers.clearInterval(this.heartbeatTimer);
    this.timers.clearInterval(this.pingTimer);
    this.heartbeatTimer = null;
    this.pingTimer = null;
    if (ws && close) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000, "client");
      } catch {
        /* already closed */
      }
    }
  }

  private scheduleRetry(): void {
    if (this.ended()) return;
    this.failures++;
    const delay = backoffMs(this.failures, this.random);
    this.timers.clearTimeout(this.retryTimer);
    this.setStatus({ kind: "waiting", attempt: this.attempt, retryAt: this.now() + delay });
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, delay);
  }

  private end(reason: EndReason, closeSocket = true): void {
    if (this.ended()) return;
    this.abort?.abort();
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.dropSocket(closeSocket || this.ws !== null);
    this.setStatus({ kind: "ended", reason });
  }
}
