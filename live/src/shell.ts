/**
 * The OpenHouseServer Durable Object's body (spec §5), written against small interfaces so it
 * runs in Node tests with a fake `ctx` as well as in workerd. It holds no game rules: it parses
 * frames, feeds the pure engine (engine.ts) and performs the effects.
 *
 *  - Hibernation API: sockets are accepted with ctx.acceptWebSocket(ws, [conn]); the attachment
 *    carries { conn, playerId, IP bucket, strikes, rate buckets }, so a hibernation wake keeps
 *    every socket's identity (load() hands the live sockets to the engine as a `resume` event).
 *    No setTimeout is left pending (only around a dealer call), so an idle lobby hibernates and
 *    costs no duration.
 *  - Storage: the whole engine state under one key ("state"), written after every event that
 *    changed what storage holds (engine.persistable). That includes the PRESENCE facts the
 *    deadlines run from, so they are never stale (see persist(): the presence invariant). The only
 *    connection fact not stored is the socket id; a connect that changes nothing else (a new tab
 *    replacing an open socket, a wake that finds every socket) writes nothing.
 *  - Alarm: only ever moved EARLIER, to nextAlarm(state). One that fires early finds nothing due
 *    and is set again, so churn moves it at most once per timer window, not twice per reconnect.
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
  /**
   * Billable units for the daily fuse (fuse.ts); fractional (1/20 per incoming message).
   * `ipBucket` = the address whose socket caused them (its messages, the rows its events write).
   */
  count?(units: number, ipBucket?: string): void;
  /** The daily fuse's HARD level is reached: live sockets are closed too (4503). */
  hardTripped?(): Promise<boolean>;
  /** This address has spent its daily share (fuse.ts IP_DAILY_SHARE): its sockets are closed (4029). */
  ipOver?(ipBucket: string): boolean;
  log?(event: string, data?: Record<string, unknown>): void;
}

interface Attachment {
  av: 1;
  conn: string;
  /** the engine's player on this socket (set once the connect is accepted) */
  pid?: string;
  /** the router's IP bucket for this socket's address (router.ipBucket) */
  ipb?: string;
  strikes: number;
  /** message bucket (MSG_PER_S) */
  tokens: number;
  /** last frame from this socket (also the bucket's refill clock) */
  at: number;
  /** state-changing message bucket (WRITE_PER_S) */
  wtokens: number;
  wat: number;
  /** when this socket connected */
  at0?: number;
}

export const DEAL_TIMEOUT_MS = 15_000;
const RESULTS_TIMEOUT_MS = 15_000;

export class OpenHouseShell {
  state: EngineState | null = null;
  /** Storage holds a state this build can't read (after a rollback): refuse, never overwrite. */
  unreadable = false;
  /** persistable(state) as storage holds it ("" = nothing stored). */
  private persistedJson = "";
  private alarmAt: number | null = null;
  /**
   * load() found NO alarm in storage and set one. Inside an alarm handler getAlarm() is null
   * until it is set again (Cloudflare docs), so when the event that woke this instance is that
   * alarm, load()'s set IS the re-arm and alarm() must not set it a second time (review 3,
   * finding 2). Any other first event clears it.
   */
  private armedOnLoad = false;
  /** Background dealer calls (tests await them via settled()). */
  private pending = new Set<Promise<void>>();
  /** Serializes dispatches across awaits so effects and storage stay in event order. */
  private queue: Promise<void> = Promise.resolve();

  constructor(readonly ctx: CtxLike, readonly deps: ShellDeps) {}

  private count(n: number, ipb?: string): void {
    this.deps.count?.(n, ipb);
  }

  async load(): Promise<void> {
    this.armedOnLoad = false;
    const raw = await this.ctx.storage.get("state");
    this.state = restore(raw);
    this.unreadable = raw !== undefined && this.state === null;
    this.persistedJson = this.state ? JSON.stringify(persistable(this.state)) : "";
    const storedAlarm = await this.ctx.storage.getAlarm();
    this.alarmAt = storedAlarm;
    if (!this.state) return;
    // connections from the sockets still open (a hibernation wake keeps them; a restart doesn't).
    // A player may briefly hold two (the replaced one is closing): the newest wins.
    const live = new Map<string, { conn: string; at0: number }>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = readAtt(ws);
      if (!a?.pid) continue;
      const at0 = a.at0 ?? 0;
      const cur = live.get(a.pid);
      if (!cur || at0 >= cur.at0) live.set(a.pid, { conn: a.conn, at0 });
    }
    await this.dispatch({ type: "resume", live: [...live].map(([playerId, l]) => ({ playerId, conn: l.conn })) });
    this.armedOnLoad = storedAlarm === null && this.alarmAt !== null;
  }

  /** A socket the worker already authenticated (ticket checked, code matched). */
  async connect(ws: WsLike, player: Player, acceptNew: boolean, ipb?: string): Promise<void> {
    this.armedOnLoad = false;
    const conn = this.deps.id();
    this.ctx.acceptWebSocket(ws, [conn]);
    const t = this.deps.now();
    const att: Attachment = { av: 1, conn, ipb, at0: t, strikes: 0, tokens: MSG_BURST, at: t, wtokens: WRITE_BURST, wat: t };
    ws.serializeAttachment(att);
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
    await this.dispatch({ type: "connect", conn, key: player.pk, name: player.name, signedIn: player.si, creator: player.host, newId: this.deps.id() }, ipb);
    // remember who this socket is, so a hibernation wake can rebuild the connection unwritten
    const pid = this.state?.players.find((p) => p.conn === conn)?.id;
    if (pid) ws.serializeAttachment({ ...att, pid } satisfies Attachment);
  }

  async message(ws: WsLike, data: string | ArrayBuffer): Promise<void> {
    this.armedOnLoad = false;
    // incoming WebSocket messages are billed 20:1 as Durable Object requests (fractional, so a
    // hibernation wake loses nothing)
    const a = readAtt(ws);
    this.count(1 / BILLED_MSGS_PER_REQUEST, a?.ipb);
    if (!a) {
      ws.close(CLOSE.bad, "bad socket");
      return;
    }
    // this address has spent its daily share: its sockets stop too, not only its new ones
    if (a.ipb && this.deps.ipOver?.(a.ipb)) {
      ws.close(CLOSE.rateLimited, "daily limit");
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
    await this.dispatch({ type: "msg", conn: a.conn, msg: parsed.msg }, a.ipb);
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
    this.armedOnLoad = false;
    const a = readAtt(ws);
    if (a) await this.dispatch({ type: "disconnect", conn: a.conn }, a.ipb);
  }

  async alarm(): Promise<void> {
    this.count(1); // an alarm invocation is a Durable Object request
    // the alarm that fired is consumed: step() sets the next one, once. Unless this wake's load()
    // already did (`armedOnLoad`). Decided without the clock: an alarm whose handler reads a
    // Date.now() a few ms before its scheduled time must still be re-armed, not lost.
    if (!this.armedOnLoad) this.alarmAt = null;
    this.armedOnLoad = false;
    const now = this.deps.now();
    await this.sweep(now);
    await this.dispatch({ type: "alarm" });
  }

  /** Every background dealer call has finished (tests). */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
    await this.queue;
  }

  /** `ipb` = the IP bucket of the socket that caused this event (its writes are charged to it). */
  dispatch(ev: EngineEvent, ipb?: string): Promise<void> {
    const run = this.queue.then(() => this.step(ev, ipb));
    this.queue = run.catch(() => {});
    return run;
  }

  private async step(ev: EngineEvent, ipb?: string): Promise<void> {
    if (!this.state) return;
    const { state, effects } = reduce(this.state, ev, this.deps.now());
    this.state = state;
    const wipe = effects.some((e) => e.kind === "wipe");
    if (wipe) {
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.deleteAlarm();
      this.alarmAt = null;
      this.persistedJson = "";
      this.count(2, ipb);
    }
    await this.persist(ipb);
    // the alarm only moves EARLIER (see the header)
    const next = nextAlarm(this.state);
    if (next !== null && (this.alarmAt === null || next < this.alarmAt)) {
      await this.ctx.storage.setAlarm(next);
      this.alarmAt = next;
      this.count(1, ipb);
    }
    for (const e of effects) this.perform(e);
  }

  /**
   * PRESENCE INVARIANT (review 3). Every presence fact a deadline runs from is part of the stored
   * state and is written whenever it CHANGES:
   *   - a player's `offlineSince` (lobby prune at +60 s, host check at +15 s): a drop, a re-drop,
   *     and a reconnect that clears a stored drop;
   *   - `emptySince` (idle expiry at +2 h): the last player leaving, and the first coming back;
   *   - `hostId` (the host seat), and the connection timers derived from all three.
   * A wake (hibernation or restart) then starts from the presence storage really had, never from a
   * stale drop: so it can't prune or replace a player who reconnected, expire an open house that
   * was occupied, or run a second drop's deadline from the first one's time (review 3, finding 1).
   * The one connection fact NOT stored is the socket id (`conn`): after a hibernation wake the
   * sockets' attachments restore it (`resume`), after a restart it means nothing. So the only
   * connection events that write nothing are those that change nothing stored: a new tab
   * replacing a socket that is still open (and that old socket's close), a wake that finds every
   * socket where storage has its player. That is the socket churn the per-IP limits and the fuse
   * bound (README "Free plan"; a close-and-reconnect costs its drop row and its reconnect row).
   *
   * Enforced HERE and only here: after every event the state is written iff persistable(state)
   * differs from what storage holds. No other code decides to skip (or make) a state write.
   */
  private async persist(ipb?: string): Promise<void> {
    if (!this.state) return;
    const json = JSON.stringify(persistable(this.state));
    if (json === this.persistedJson) return; // nothing storage holds changed
    await this.ctx.storage.put("state", JSON.parse(json));
    this.persistedJson = json;
    this.count(1, ipb);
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
