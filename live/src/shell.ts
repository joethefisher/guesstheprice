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
 *  - Closing sockets (review 4): a socket the shell closes stays in getWebSockets() and keeps
 *    delivering messages until its peer answers the Close frame (Cloudflare docs, getWebSockets:
 *    "getWebSockets may still return WebSockets even after ws.close has been called ... The client
 *    might send more messages"), and its readyState can read OPEN again after a wake. So every
 *    close the shell makes first MARKS the socket in its attachment (`closing`); a marked socket
 *    is never re-attached by load(), never swept, never sent to, and nothing it sends is applied.
 *    Its player is detached when it is marked. A marked socket that keeps sending (LATE_MAX
 *    frames) is a client ignoring the close: workerd has no per-socket terminate, so the object
 *    resets itself (ctx.abort(), docs: "immediately resets a Durable Object"; verified on workerd:
 *    every socket is cut, the zombie's TCP included) after barring the offender here for BAR_MS.
 *    State is already stored (the presence invariant), so the reset loses nothing but sockets;
 *    the other players reconnect (and a round in play waits for them: engine RESUME_GRACE_MS).
 *    Their reconnects are the offender's doing: RESET_RESERVE_PER_SOCKET is reserved on its IP
 *    bucket for each socket the reset cuts. One reset and one reserve per instance, the reserve
 *    reaches the fuse before the abort, and the flushes the abort cuts leave the isolate's drain
 *    state with it, so every later reset does the same (lateFrame: `resetting`, flushFuse,
 *    abandonFuse).
 *  - Refused connects never get a socket here (review 5): connect() decides every refusal (taking
 *    a break, unknown open house, barred, kicked, full, ended) BEFORE ctx.acceptWebSocket and
 *    returns it; index.ts answers it as a plain HTTP response and the Worker closes the client's
 *    socket itself (refusal.ts). A barred client used to be accepted, closed 4029, and its late
 *    frames reset the object again: the bar renewed itself and stopped nothing.
 */
import { createState, nextAlarm, persistable, reduce, restore, type Effect, type EngineEvent, type EngineState, type Step } from "./engine";
import type { Refusal } from "./refusal";
import { CLOSE, HEARTBEAT, MSG_BURST, MSG_PER_S, STALE_MS, STRIKES_MAX, WRITE_BURST, WRITE_PER_S, WRITE_TYPES, parseClientFrame, type ServerMsg } from "./protocol";
import type { Dealer } from "./dealer";
import type { Player } from "./ticket";
import { BILLED_MSGS_PER_REQUEST, utcDay } from "./fuse";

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
  /** Wait until every write so far is durable (before ctx.abort()). */
  sync?(): Promise<void>;
}

export interface CtxLike {
  storage: StorageLike;
  acceptWebSocket(ws: WsLike, tags?: string[]): void;
  getWebSockets(tag?: string): WsLike[];
  /** When the edge last answered this socket's heartbeat (setWebSocketAutoResponse). */
  getWebSocketAutoResponseTimestamp?(ws: WsLike): Date | null;
  /**
   * Reset the object at once: every socket is disconnected, memory is dropped, storage stays.
   * Throws (workerd: an error application code can't catch); nothing after it runs.
   */
  abort?(reason?: string): void;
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
  /** Units charged to `ipBucket` only, not to the day's total (fuse.ts FuseClient.reserve). */
  reserve?(units: number, ipBucket: string): void;
  /** The daily fuse's HARD level is reached: live sockets are closed too (4503). */
  hardTripped?(): Promise<boolean>;
  /** This address has spent its daily share (fuse.ts IP_DAILY_SHARE): its sockets are closed (4029). */
  ipOver?(ipBucket: string): boolean;
  /**
   * Before ctx.abort(): wait until everything this isolate batched for the fuse has reached it (the
   * flushes in flight, then the rest). The abort cuts any fetch still in flight, and the batch it
   * carried is gone. Resolves true when it all arrived, false when the fuse couldn't be reached.
   */
  flushFuse?(): Promise<boolean | void>;
  /**
   * Right before ctx.abort(): the fuse flushes this instance started and still in flight are about
   * to be cut, and would never settle. The isolate's batch forgets them and takes their units back
   * (fuse.ts FuseClient.abandon), so the next reset in this isolate doesn't wait on them.
   */
  abandonFuse?(): void;
  log?(event: string, data?: Record<string, unknown>): void;
}

interface Attachment {
  av: 1;
  conn: string;
  /** the engine's player on this socket (set once the connect is accepted) */
  pid?: string;
  /** the ticket's player key (to bar it even after its player was pruned: lateFrame) */
  pk?: string;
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
  /**
   * The shell closed this socket (`code`, at `at`); `late` = frames it sent since. Set BEFORE the
   * close and never cleared: until its peer answers, the socket is still listed and still talks.
   */
  closing?: { code: number; at: number; late: number };
}

export const DEAL_TIMEOUT_MS = 15_000;
const RESULTS_TIMEOUT_MS = 15_000;
/**
 * Frames a socket may send after the shell closed it before the object resets to cut it. A browser
 * answers a Close frame at once, so only what it had in flight arrives; 20 frames cost 1 unit.
 */
export const LATE_MAX = 20;
/** How long a player key and its address are refused here after the object reset to cut them. */
export const BAR_MS = 10 * 60_000;
/**
 * Charged to the creator's IP bucket (only: FuseClient.reserve) when its connect creates an open
 * house: what that house's alarms will cost if it is left at once (the lobby-prune wake and the
 * idle-expiry wake, with their rows: 7 units, measured in churn.test.ts "one address, a new open
 * house per connect"), rounded up. Those are billed minutes to hours later, after the address
 * may have stopped connecting; reserved now, they count against its share the day they are made.
 */
export const NEW_HOUSE_RESERVE = 8;
/**
 * Reserved on the offender's IP bucket (only: FuseClient.reserve) for every other socket a reset
 * cuts: that player's reconnect (its Worker request and Durable Object request, and the row its
 * return writes: 3 units, measured in reset.test.ts), billed to that player's own address. Without
 * it a reset externalized its cost: one address could spend the day on other players' buckets.
 */
export const RESET_RESERVE_PER_SOCKET = 3;

const BREAK: Refusal = { code: CLOSE.break, reason: "taking a break", frames: [{ type: "error", code: "break", message: "Open House is taking a break. Try again later." }] };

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
  /**
   * This instance is resetting itself (lateFrame): set synchronously when the reset is decided,
   * before its first await, and never cleared (the abort drops the instance). Every late frame
   * delivered meanwhile returns at once: one reset, one reserve (PR #20 review, MAJOR 1).
   */
  private resetting = false;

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
    // A socket the shell closed is still listed until its peer answers: never re-attached (its
    // player was detached when it was closed, and that drop is stored). The newest socket wins.
    const live = new Map<string, { conn: string; at0: number }>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = readAtt(ws);
      if (!a?.pid || a.closing) continue;
      const at0 = a.at0 ?? 0;
      const cur = live.get(a.pid);
      if (!cur || at0 >= cur.at0) live.set(a.pid, { conn: a.conn, at0 });
    }
    // a wake's writes (presence it settles) are caused by no socket: the open house's creator pays
    await this.dispatch({ type: "resume", live: [...live].map(([playerId, l]) => ({ playerId, conn: l.conn })) }, this.houseIpb());
    this.armedOnLoad = storedAlarm === null && this.alarmAt !== null;
  }

  /** The IP bucket of the address that created this open house, while it is still today's. */
  private houseIpb(): string | undefined {
    const f = this.state?.shell;
    return f?.ipb && f.ipbDay === utcDay(this.deps.now()) ? f.ipb : undefined;
  }

  /**
   * Mark, then close (review 4). The mark comes first: from here on the socket is closing for the
   * shell whatever workerd's readyState says, on this instance and on every later wake.
   */
  private markClosed(ws: WsLike, a: Attachment | null, code: number, reason: string): Attachment {
    const now = this.deps.now();
    const att: Attachment = a ?? { av: 1, conn: "", strikes: 0, tokens: 0, at: now, wtokens: 0, wat: now };
    if (!att.closing) {
      att.closing = { code, at: now, late: 0 };
      try {
        ws.serializeAttachment(att);
      } catch {
        /* already gone */
      }
    }
    try {
      ws.close(code, reason);
    } catch {
      /* already closing */
    }
    return att;
  }

  /** Close a socket the engine still has a player on: mark + close, then detach the player now. */
  private async closeSocket(ws: WsLike, a: Attachment | null, code: number, reason: string, ipb = a?.ipb): Promise<void> {
    const att = this.markClosed(ws, a, code, reason);
    if (att.conn && this.state?.players.some((p) => p.conn === att.conn)) await this.dispatch({ type: "disconnect", conn: att.conn }, ipb);
  }

  /**
   * A frame from a socket the shell already closed: never applied. Its peer is ignoring the Close
   * frame and every frame is still billed (1/20 unit), so after LATE_MAX the object bars it here
   * and resets itself, which is the only way workerd cuts one socket's TCP.
   *
   * Exactly one reset and one reserve per instance (PR #20 review, MAJOR 1). The reset awaits the
   * bar's write and the fuse, and workerd delivers more frames meanwhile (a zombie sends them as
   * fast as TCP takes them): each used to reserve again, and one finding the fuse batch already
   * handed to a flush aborted at once, cutting that flush and losing the reserve. Now the reset is
   * decided synchronously (`resetting`, before any await) and every later late frame returns; and
   * the abort waits for the reserve to REACH the fuse object (flushFuse: the flushes in flight,
   * then the rest), so an abort can't cut it.
   *
   * The fuse batch is the isolate's and outlives this instance (PR #20 review 2): the flushes the
   * burst starts during that wait are cut by the abort and never settle, and the next reset in the
   * isolate used to wait on them, fail at once ("unreachable") and abort, cutting its own reserve.
   * abandonFuse, right before the abort, takes them out of the drain state and their units back.
   */
  private async lateFrame(ws: WsLike, a: Attachment & { closing: NonNullable<Attachment["closing"]> }): Promise<void> {
    if (this.resetting) return;
    a.closing.late++;
    try {
      ws.serializeAttachment(a);
    } catch {
      /* gone */
    }
    if (a.closing.late < LATE_MAX || !this.ctx.abort) return;
    this.resetting = true;
    const now = this.deps.now();
    const key = a.pk ?? (a.pid ? this.state?.players.find((p) => p.id === a.pid)?.key : undefined);
    // every other socket the reset cuts comes back: charged to the offender's share now
    const cut = this.ctx.getWebSockets().filter((w) => w !== ws && !readAtt(w)?.closing).length;
    const reserved = a.ipb ? RESET_RESERVE_PER_SOCKET * cut : 0;
    this.deps.log?.("closed_socket_kept_sending", { code: a.closing.code, late: a.closing.late, since: now - a.closing.at, cut, reserved });
    if (reserved) this.deps.reserve?.(reserved, a.ipb!);
    try {
      await this.serial(async () => {
        if (!this.state || this.state.expired) return;
        const bar: Record<string, number> = {};
        for (const [k, until] of Object.entries(this.state.shell?.bar ?? {})) if (until > now) bar[k] = until;
        if (key) bar[`k:${key}`] = now + BAR_MS;
        if (a.ipb) bar[`i:${a.ipb}`] = now + BAR_MS;
        this.state = { ...this.state, shell: { ...this.state.shell, bar } };
        await this.persist(a.ipb);
      });
      await this.ctx.storage.sync?.();
      const delivered = await this.deps.flushFuse?.();
      this.deps.log?.("reset", { reserved, fuse: delivered === undefined ? "none" : delivered ? "delivered" : "unreachable" });
    } finally {
      // the flushes the burst started meanwhile are cut by the abort: out of the isolate's drain
      // state first (PR #20 review 2), or every later reset in this isolate waits on them
      try {
        this.deps.abandonFuse?.();
      } catch {
        /* never in the way of the reset */
      }
      // whatever failed above, the zombie is cut: the bar or the reserve may be missing, never the reset
      this.ctx.abort?.("a closed socket kept sending");
    }
  }

  /**
   * The offender's key is refused from anywhere; its address only brings back the players already
   * here (a household behind one NAT), not new keys (a griefer minting fresh tickets).
   */
  private barred(ipb: string | undefined, key: string): boolean {
    const bar = this.state?.shell?.bar;
    if (!bar) return false;
    const now = this.deps.now();
    if ((bar[`k:${key}`] ?? 0) > now) return true;
    return !!ipb && (bar[`i:${ipb}`] ?? 0) > now && !this.state!.players.some((p) => p.key === key);
  }

  /**
   * A socket the worker already authenticated (ticket checked, code matched). Every refusal is
   * decided BEFORE the socket is accepted (review 5) and returned instead: the socket is then never
   * accepted here, so nothing its client sends can reach this object (index.ts answers the upgrade
   * with refusal.refusalResponse; the Worker closes the client's socket). null = accepted.
   *
   * The engine's own refusals (kicked = banned, full, ended) come from the connect's real step,
   * computed first: if it closes this connection, nothing of it is applied (no socket, no write, no
   * frame to anyone; a timer that was due stays for the alarm, which is set for it). Otherwise the
   * socket is accepted and that same step is applied, so the decision and the outcome can't differ.
   */
  async connect(ws: WsLike, player: Player, acceptNew: boolean, ipb?: string): Promise<Refusal | null> {
    this.armedOnLoad = false;
    const conn = this.deps.id();
    return this.serial(async () => {
      const t = this.deps.now();
      if (this.unreadable) return BREAK;
      if (!this.state) {
        // a new open house. The kill switch / soft fuse refuses only these (spec §9.5)
        if (!acceptNew) return BREAK;
        this.state = createState(player.code, t, player.host ? player.pk : null);
        // its alarms are charged to the address that created it, and their cost is reserved now
        if (ipb) {
          this.state.shell = { ipb, ipbDay: utcDay(t) };
          this.deps.reserve?.(NEW_HOUSE_RESERVE, ipb);
        }
        this.deps.log?.("open_house_created", { code: player.code });
      } else if (this.barred(ipb, player.pk)) {
        // this player (or a new key from its address) kept a closed socket talking: the object reset
        return { code: CLOSE.rateLimited, reason: "rate limited", frames: [] };
      }
      const ev: EngineEvent = { type: "connect", conn, key: player.pk, name: player.name, signedIn: player.si, creator: player.host, newId: this.deps.id() };
      const result = reduce(this.state, ev, t);
      const refused = refusalIn(result, conn);
      if (refused) return refused;
      this.ctx.acceptWebSocket(ws, [conn]);
      ws.serializeAttachment({ av: 1, conn, pk: player.pk, ipb, at0: t, strikes: 0, tokens: MSG_BURST, at: t, wtokens: WRITE_BURST, wat: t } satisfies Attachment);
      await this.apply(result, ipb);
      // remember who this socket is, so a hibernation wake can rebuild the connection unwritten
      const pid = this.state?.players.find((p) => p.conn === conn)?.id;
      const cur = readAtt(ws);
      if (pid && cur && !cur.closing) ws.serializeAttachment({ ...cur, pid } satisfies Attachment);
      return null;
    });
  }

  async message(ws: WsLike, data: string | ArrayBuffer): Promise<void> {
    this.armedOnLoad = false;
    // incoming WebSocket messages are billed 20:1 as Durable Object requests (fractional, so a
    // hibernation wake loses nothing)
    const a = readAtt(ws);
    this.count(1 / BILLED_MSGS_PER_REQUEST, a?.ipb);
    if (!a) {
      this.markClosed(ws, null, CLOSE.bad, "bad socket");
      return;
    }
    // a socket this shell closed: its peer ignored the Close frame (review 4)
    if (a.closing) return this.lateFrame(ws, a as Attachment & { closing: NonNullable<Attachment["closing"]> });
    // this address has spent its daily share: its sockets stop too, not only its new ones
    if (a.ipb && this.deps.ipOver?.(a.ipb)) return this.closeSocket(ws, a, CLOSE.rateLimited, "daily limit");
    // the daily budget is spent: stop live games too, not only new sockets
    if (this.deps.hardTripped && (await this.deps.hardTripped())) {
      send(ws, { type: "error", code: "break", message: "Open House is taking a break. Try again later." });
      return this.closeSocket(ws, a, CLOSE.break, "taking a break");
    }
    const now = this.deps.now();
    a.tokens = Math.min(MSG_BURST, a.tokens + ((now - a.at) / 1000) * MSG_PER_S);
    a.at = now;
    if (a.tokens < 1) return this.closeSocket(ws, a, CLOSE.rateLimited, "rate limited");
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
      if (a.strikes >= STRIKES_MAX) await this.closeSocket(ws, a, CLOSE.bad, "invalid messages");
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
      // a socket already closed (marked) is not swept again: its drop is stored, once
      if (!a || a.closing || a.conn === exceptConn) continue;
      const hb = this.ctx.getWebSocketAutoResponseTimestamp?.(ws)?.getTime() ?? 0;
      if (now - Math.max(a.at, hb) <= STALE_MS) continue;
      await this.closeSocket(ws, a, CLOSE.stale, "no heartbeat");
    }
  }

  async close(ws: WsLike): Promise<void> {
    this.armedOnLoad = false;
    const a = readAtt(ws);
    // a socket the shell closed: its player was detached when it was marked
    if (a && !a.closing) await this.dispatch({ type: "disconnect", conn: a.conn }, a.ipb);
  }

  async alarm(): Promise<void> {
    // an alarm invocation is a Durable Object request; no socket caused it: the creator pays
    this.count(1, this.houseIpb());
    // the alarm that fired is consumed: step() sets the next one, once. Unless this wake's load()
    // already did (`armedOnLoad`). Decided without the clock: an alarm whose handler reads a
    // Date.now() a few ms before its scheduled time must still be re-armed, not lost.
    if (!this.armedOnLoad) this.alarmAt = null;
    this.armedOnLoad = false;
    const now = this.deps.now();
    await this.sweep(now);
    await this.dispatch({ type: "alarm" }, this.houseIpb());
  }

  /** Every background dealer call has finished (tests). */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.all([...this.pending]);
    await this.queue;
  }

  /** `ipb` = the IP bucket of the socket that caused this event (its writes are charged to it). */
  dispatch(ev: EngineEvent, ipb?: string): Promise<void> {
    return this.serial(() => this.step(ev, ipb));
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async step(ev: EngineEvent, ipbOf?: string): Promise<void> {
    if (!this.state) return;
    await this.apply(reduce(this.state, ev, this.deps.now()), ipbOf);
  }

  /** Adopt one engine step: storage, the alarm, then its effects. */
  private async apply({ state, effects }: Step, ipbOf?: string): Promise<void> {
    // what no socket caused (a wake, an alarm, a dealer outcome) is charged to the house's creator
    const ipb = ipbOf ?? this.houseIpb();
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
    // a socket connecting in this step gets its `welcome` first: a broadcast from a timer that was
    // due when it connected (fired before the connect) is already in the welcome's snapshot
    const welcoming = new Set<string>();
    for (const e of effects) if (e.kind === "send" && e.msg.type === "welcome") welcoming.add(e.conn);
    for (const e of effects) {
      this.perform(e, welcoming);
      if (e.kind === "send" && e.msg.type === "welcome") welcoming.delete(e.conn);
    }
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

  /** The open (not shell-closed) sockets of one connection id. */
  private socketsFor(conn: string): WsLike[] {
    return this.ctx.getWebSockets(conn).filter((ws) => !readAtt(ws)?.closing);
  }

  private perform(e: Effect, welcoming: ReadonlySet<string>): void {
    switch (e.kind) {
      case "send":
        for (const ws of this.socketsFor(e.conn)) send(ws, e.msg);
        return;
      case "broadcast": {
        const conns = new Set(this.state?.players.map((p) => p.conn).filter((c): c is string => c !== null));
        const frame = JSON.stringify(e.msg);
        for (const ws of this.ctx.getWebSockets()) {
          const a = readAtt(ws);
          if (!a || a.closing || a.conn === e.except || !conns.has(a.conn) || welcoming.has(a.conn)) continue;
          sendRaw(ws, frame);
        }
        return;
      }
      case "close":
        // the engine already let this connection go (kicked, replaced, full, ended, left)
        for (const ws of this.socketsFor(e.conn)) this.markClosed(ws, readAtt(ws), e.code, e.reason);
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

/**
 * The engine refuses a connect by closing its connection in the same step (banned, full, ended):
 * that close and the frames it sends that connection first, or null when it lets the connect in.
 */
function refusalIn(step: Step, conn: string): Refusal | null {
  const close = step.effects.find((e): e is Extract<Effect, { kind: "close" }> => e.kind === "close" && e.conn === conn);
  if (!close) return null;
  const frames: ServerMsg[] = [];
  for (const e of step.effects) {
    if (e === close) break;
    if (e.kind === "send" && e.conn === conn) frames.push(e.msg);
  }
  return { code: close.code, reason: close.reason, frames };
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
