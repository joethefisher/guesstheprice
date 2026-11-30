/**
 * The OpenHouseServer Durable Object's body (spec §5), written against small interfaces so it
 * runs in Node tests with a fake `ctx` as well as in workerd. It holds no game rules: it parses
 * frames, feeds the pure engine (engine.ts) and performs the effects.
 *
 *  - Hibernation API: sockets are accepted with ctx.acceptWebSocket(ws, [conn]); the attachment
 *    carries { conn, strikes, rate bucket }, so a hibernation wake keeps every socket's identity.
 *    The engine maps conn → playerId. No setTimeout is left pending (only around a dealer call),
 *    so an idle lobby hibernates and costs no duration.
 *  - Storage: the whole engine state under one key ("state"), written after every event that
 *    changed it (every transition and every guess). SQLite-backed (free plan).
 *  - Alarm: always nextAlarm(state), the earliest named timer.
 *  - Dealer: deal / results / status calls run in the background and feed their outcome back as
 *    events (dealt, deal_failed, results_ok, results_failed).
 */
import { createState, nextAlarm, persistable, reduce, restore, type Effect, type EngineEvent, type EngineState } from "./engine";
import { CLOSE, HEARTBEAT, MSG_BURST, MSG_PER_S, STALE_MS, STRIKES_MAX, WRITE_BURST, WRITE_PER_S, WRITE_TYPES, parseClientFrame, type ServerMsg } from "./protocol";
import type { Dealer } from "./dealer";
import type { Player } from "./ticket";
import { BILLED_MSGS_PER_REQUEST } from "./fuse";

export interface WsLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}

export interface StorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm(): Promise<number | null>;
}

export interface CtxLike {
  storage: StorageLike;
  acceptWebSocket(ws: WsLike, tags?: string[]): void;
  getWebSockets(tag?: string): WsLike[];
  /** When the edge last answered this socket's heartbeat (setWebSocketAutoResponse). */
  getWebSocketAutoResponseTimestamp?(ws: WsLike): Date | null;
}

export interface ShellDeps {
  now(): number;
  id(): string;
  dealer: Dealer;
  /** false on staging/dev (spec §9.8): results and status are not posted, only logged. */
  persistResults: boolean;
  /** "dev" | "staging" | "production": stamped on results (staging rows are swept). */
  env: string;
  dealTimeoutMs?: number;
  /** Billable units for the daily fuse (fuse.ts); fractional (1/20 per incoming message). */
  count?(units: number): void;
  /** The daily fuse's HARD level is reached: live sockets are closed too (4503). */
  hardTripped?(): Promise<boolean>;
  log?(event: string, data?: Record<string, unknown>): void;
}

interface Attachment {
  av: 1;
  conn: string;
  strikes: number;
  /** message bucket (MSG_PER_S) */
  tokens: number;
  /** last frame from this socket (also the bucket's refill clock) */
  at: number;
  /** state-changing message bucket (WRITE_PER_S) */
  wtokens: number;
  wat: number;
}

export const DEAL_TIMEOUT_MS = 15_000;
const RESULTS_TIMEOUT_MS = 15_000;

export class OpenHouseShell {
  state: EngineState | null = null;
  /** Storage holds a state this build can't read (after a rollback): refuse, never overwrite. */
  unreadable = false;
  private persistedJson = "";
  private alarmAt: number | null = null;
  /** Background dealer calls (tests await them via settled()). */
  private pending = new Set<Promise<void>>();
  /** Serializes dispatches across awaits so effects and storage stay in event order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(readonly ctx: CtxLike, readonly deps: ShellDeps) {}

  private count(n: number): void {
    this.deps.count?.(n);
  }

  async load(): Promise<void> {
    const raw = await this.ctx.storage.get("state");
    this.state = restore(raw);
    this.unreadable = raw !== undefined && this.state === null;
    this.persistedJson = this.state ? JSON.stringify(persistable(this.state)) : "";
    this.alarmAt = await this.ctx.storage.getAlarm();
    if (!this.state) return;
    // players whose socket died with a restart (not a hibernation wake, which keeps sockets)
    const live = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = readAtt(ws);
      if (a) live.add(a.conn);
    }
    for (const p of this.state.players) {
      if (p.conn && !live.has(p.conn)) await this.dispatch({ type: "disconnect", conn: p.conn });
    }
  }

  /** A socket the worker already authenticated (ticket checked, code matched). */
  async connect(ws: WsLike, player: Player, acceptNew: boolean): Promise<void> {
    const conn = this.deps.id();
    this.ctx.acceptWebSocket(ws, [conn]);
    const t = this.deps.now();
    ws.serializeAttachment({ av: 1, conn, strikes: 0, tokens: MSG_BURST, at: t, wtokens: WRITE_BURST, wat: t } satisfies Attachment);
    const brk = () => {
      send(ws, { type: "error", code: "break", message: "Open House is taking a break. Try again later." });
      ws.close(CLOSE.break, "taking a break");
    };
    if (this.unreadable) return brk();
    if (!this.state) {
      // a new open house. The kill switch / soft fuse refuses only these (spec §9.5)
      if (!acceptNew) return brk();
      this.state = createState(player.code, this.deps.now(), player.host ? player.pk : null);
      this.deps.log?.("open_house_created", { code: player.code });
    }
    await this.dispatch({ type: "connect", conn, key: player.pk, name: player.name, signedIn: player.si, creator: player.host, newId: this.deps.id() });
  }

  async message(ws: WsLike, data: string | ArrayBuffer): Promise<void> {
    // incoming WebSocket messages are billed 20:1 as Durable Object requests (fractional, so a
    // hibernation wake loses nothing)
    this.count(1 / BILLED_MSGS_PER_REQUEST);
    const a = readAtt(ws);
    if (!a) {
      ws.close(CLOSE.bad, "bad socket");
      return;
    }
    // the daily budget is spent: stop live games too, not only new sockets
    if (this.deps.hardTripped && (await this.deps.hardTripped())) {
      send(ws, { type: "error", code: "break", message: "Open House is taking a break. Try again later." });
      ws.close(CLOSE.break, "taking a break");
      return;
    }
    const now = this.deps.now();
    a.tokens = Math.min(MSG_BURST, a.tokens + ((now - a.at) / 1000) * MSG_PER_S);
    a.at = now;
    if (a.tokens < 1) {
      ws.close(CLOSE.rateLimited, "rate limited");
      return;
    }
    a.tokens -= 1;
    ws.serializeAttachment(a);
    await this.sweep(now, a.conn);
    // a heartbeat the edge didn't answer itself (e.g. an older runtime): just a liveness signal
    if (data === HEARTBEAT) {
      sendRaw(ws, HEARTBEAT);
      return;
    }
    const parsed = parseClientFrame(data);
    if (!parsed.ok) {
      if (parsed.unknownType) {
        ws.serializeAttachment(a);
        return; // unknown types are ignored (spec §6)
      }
      a.strikes++;
      ws.serializeAttachment(a);
      send(ws, { type: "error", code: "bad_message", message: "Invalid message" });
      if (a.strikes >= STRIKES_MAX) ws.close(CLOSE.bad, "invalid messages");
      return;
    }
    if (parsed.msg.type === "ping") {
      // answered here: no state change, no storage
      ws.serializeAttachment(a);
      send(ws, { type: "pong", t: parsed.msg.t, serverNow: now });
      return;
    }
    if (WRITE_TYPES.has(parsed.msg.type)) {
      a.wtokens = Math.min(WRITE_BURST, a.wtokens + ((now - a.wat) / 1000) * WRITE_PER_S);
      a.wat = now;
      if (a.wtokens < 1) {
        ws.serializeAttachment(a);
        send(ws, { type: "error", code: "slow_down", message: "Slow down" });
        return;
      }
      a.wtokens -= 1;
    }
    ws.serializeAttachment(a);
    await this.dispatch({ type: "msg", conn: a.conn, msg: parsed.msg });
  }

  /**
   * Half-open sockets: no frame and no answered heartbeat for STALE_MS → close 4010 and mark
   * the player offline (so a dead host can be replaced, a round can reveal early, an empty open
   * house can expire). Runs whenever the object runs anyway (any message, any alarm): no extra
   * alarm, so an idle lobby still costs nothing.
   */
  async sweep(now: number, exceptConn?: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      const a = readAtt(ws);
      if (!a || a.conn === exceptConn) continue;
      const hb = this.ctx.getWebSocketAutoResponseTimestamp?.(ws)?.getTime() ?? 0;
      if (now - Math.max(a.at, hb) <= STALE_MS) continue;
      try {
        ws.close(CLOSE.stale, "no heartbeat");
      } catch {
        /* already closing */
      }
      if (this.state?.players.some((p) => p.conn === a.conn)) await this.dispatch({ type: "disconnect", conn: a.conn });
    }
  }

  async close(ws: WsLike): Promise<void> {
    const a = readAtt(ws);
    if (a) await this.dispatch({ type: "disconnect", conn: a.conn });
  }

  async alarm(): Promise<void> {
    this.count(1); // an alarm invocation is a Durable Object request
    this.alarmAt = null; // fired: reschedule() must set it again if a timer is still ahead
    await this.sweep(this.deps.now());
    await this.dispatch({ type: "alarm" });
  }

  /** Every background dealer call has finished (tests). */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
    await this.queue;
  }

  dispatch(ev: EngineEvent): Promise<void> {
    const run = this.queue.then(() => this.step(ev));
    this.queue = run.catch(() => {});
    return run;
  }

  private async step(ev: EngineEvent): Promise<void> {
    if (!this.state) return;
    const { state, effects } = reduce(this.state, ev, this.deps.now());
    this.state = state;
    const wipe = effects.some((e) => e.kind === "wipe");
    if (wipe) {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      this.persistedJson = "";
      this.count(2);
    }
    await this.persist();
    await this.reschedule();
    for (const e of effects) this.perform(e);
  }

  private async persist(): Promise<void> {
    if (!this.state) return;
    const json = JSON.stringify(persistable(this.state));
    if (json === this.persistedJson) return;
    await this.ctx.storage.put("state", JSON.parse(json));
    this.persistedJson = json;
    this.count(1);
  }

  private async reschedule(): Promise<void> {
    if (!this.state) return;
    const next = nextAlarm(this.state);
    if (next === this.alarmAt) return;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
    this.alarmAt = next;
    this.count(1);
  }

  private socketsFor(conn: string): WsLike[] {
    return this.ctx.getWebSockets(conn);
  }

  private perform(e: Effect): void {
    switch (e.kind) {
      case "send":
        for (const ws of this.socketsFor(e.conn)) send(ws, e.msg);
        return;
      case "broadcast": {
        const conns = new Set(this.state?.players.map((p) => p.conn).filter((c): c is string => c !== null));
        const frame = JSON.stringify(e.msg);
        for (const ws of this.ctx.getWebSockets()) {
          const a = readAtt(ws);
          if (!a || a.conn === e.except || !conns.has(a.conn)) continue;
          sendRaw(ws, frame);
        }
        return;
      }
      case "close":
        for (const ws of this.socketsFor(e.conn)) {
          try {
            ws.close(e.code, e.reason);
          } catch {
            /* already closed */
          }
        }
        return;
      case "callDeal":
        this.background(this.runDeal(e.req.seq, e.req));
        return;
      case "callResults":
        this.background(this.runResults(e.payload.seq, e.payload));
        return;
      case "callStatus":
        if (this.deps.persistResults) this.background(this.deps.dealer.postStatus(e.status).catch((err) => this.deps.log?.("status_failed", { err: String(err) })));
        return;
      case "wipe":
        return; // handled in step()
    }
  }

  private background(p: Promise<void>): void {
    const q = p.finally(() => this.pending.delete(q));
    this.pending.add(q);
  }

  private async runDeal(seq: number, req: Parameters<Dealer["deal"]>[0]): Promise<void> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), this.deps.dealTimeoutMs ?? DEAL_TIMEOUT_MS);
    try {
      const deal = await this.deps.dealer.deal(req, ac.signal);
      const tokens = deal.listings.map(() => this.deps.id());
      await this.dispatch({ type: "dealt", seq, deal, tokens });
    } catch (err) {
      this.deps.log?.("deal_failed", { code: req.code, seq, err: String(err) });
      await this.dispatch({ type: "deal_failed", seq });
    } finally {
      clearTimeout(t);
    }
  }

  private async runResults(seq: number, payload: Parameters<Dealer["postResults"]>[0]): Promise<void> {
    if (!this.deps.persistResults) {
      this.deps.log?.("results_skipped", { code: payload.code, seq, env: this.deps.env, players: payload.players.length });
      await this.dispatch({ type: "results_ok", seq });
      return;
    }
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), RESULTS_TIMEOUT_MS);
    try {
      await this.deps.dealer.postResults({ ...payload, env: this.deps.env }, ac.signal);
      await this.dispatch({ type: "results_ok", seq });
    } catch (err) {
      this.deps.log?.("results_failed", { code: payload.code, seq, err: String(err) });
      await this.dispatch({ type: "results_failed", seq });
    } finally {
      clearTimeout(t);
    }
  }
}

function readAtt(ws: WsLike): Attachment | null {
  try {
    const a = ws.deserializeAttachment() as Attachment | null;
    return a && a.av === 1 && typeof a.conn === "string" ? a : null;
  } catch {
    return null;
  }
}

function sendRaw(ws: WsLike, frame: string): void {
  try {
    ws.send(frame);
  } catch {
    /* socket closing: its close event will follow */
  }
}

function send(ws: WsLike, msg: ServerMsg): void {
  sendRaw(ws, JSON.stringify(msg));
}
