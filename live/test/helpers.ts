/** Test harnesses: a pure-engine simulator and a fake Durable Object ctx for the shell. */
import fixtures from "../fixtures/listings.json";
import { createState, nextAlarm, reduce, type Effect, type EngineEvent, type EngineState } from "../src/engine";
import { DealResponse, FixtureDealer, type Deal, type DealRequest, type FixtureHouse } from "../src/dealer";
import type { ClientMsg, ServerMsg, Settings } from "../src/protocol";
import type { CtxLike, OpenHouseShell, StorageLike, WsLike } from "../src/shell";
import type { Refusal } from "../src/refusal";
import type { Player } from "../src/ticket";

export const HOUSES = fixtures as FixtureHouse[];
export const T0 = Date.UTC(2026, 10, 29, 20, 0, 0);

export function dealFrom(houses: FixtureHouse[], req: Pick<DealRequest, "rounds" | "excludeListingIds">, id = "ohg_test"): Deal {
  const pool = houses.filter((h) => !req.excludeListingIds.includes(h.listing.id)).slice(0, req.rounds);
  return DealResponse.parse({
    openHouseGameId: id,
    listings: pool.map((h) => h.listing),
    answers: pool.map((h) => h.answer),
    reveal: pool.map((h) => ({ streetAddress: h.streetAddress, exact: h.exact })),
  });
}

export interface Frame {
  at: number;
  conn: string;
  msg: ServerMsg;
  /** Listing ids the engine had already revealed before the step that emitted this frame. */
  released: ReadonlySet<string>;
  /** The engine step (one reduce call) that emitted it. */
  step: number;
}

/**
 * Drives the pure engine the way the shell does: routes send/broadcast effects into per-conn
 * inboxes (recipients = conns attached to a player after the step), turns `close` effects into
 * `disconnect` events (the socket's close handler), and answers callDeal from fixtures when asked.
 */
export class Sim {
  s: EngineState;
  now = T0;
  frames: Frame[] = [];
  calls: Effect[] = [];
  closed = new Map<string, { code: number; reason: string }>();
  private ids = 0;
  autoDeal = true;
  houses = HOUSES;

  constructor(code = "K7Q4XM", creatorKey: string | null = "u:host", settings?: Partial<Settings>) {
    this.s = createState(code, this.now, creatorKey);
    if (settings) this.s.settings = { ...this.s.settings, ...settings };
  }

  id(prefix = "p"): string {
    return `${prefix}${++this.ids}`;
  }

  /** Every listing id the engine has revealed so far (across rematches). */
  revealed = new Set<string>();
  /** listing id → the engine step that revealed it */
  revealStep = new Map<string, number>();
  steps = 0;

  dispatch(ev: EngineEvent): Effect[] {
    const released: ReadonlySet<string> = new Set(this.revealed);
    const step = ++this.steps;
    const { state, effects } = reduce(this.s, ev, this.now);
    this.s = state;
    for (const r of this.s.game?.rounds ?? []) {
      if (r.revealedAt === null || this.revealed.has(r.listing.id)) continue;
      this.revealed.add(r.listing.id);
      this.revealStep.set(r.listing.id, step);
    }
    const attached = new Set(this.s.players.map((p) => p.conn).filter(Boolean) as string[]);
    // as the shell: a conn connecting in this step gets nothing broadcast before its welcome
    const welcoming = new Set<string>();
    for (const e of effects) if (e.kind === "send" && e.msg.type === "welcome") welcoming.add(e.conn);
    const followUps: EngineEvent[] = [];
    for (const e of effects) {
      if (e.kind === "send") {
        if (!this.closed.has(e.conn)) this.frames.push({ at: this.now, conn: e.conn, msg: e.msg, released, step });
        if (e.msg.type === "welcome") welcoming.delete(e.conn);
      } else if (e.kind === "broadcast") {
        for (const c of attached) if (c !== e.except && !this.closed.has(c) && !welcoming.has(c)) this.frames.push({ at: this.now, conn: c, msg: e.msg, released, step });
      } else if (e.kind === "close") {
        if (!this.closed.has(e.conn)) {
          this.closed.set(e.conn, { code: e.code, reason: e.reason });
          followUps.push({ type: "disconnect", conn: e.conn });
        }
      } else {
        this.calls.push(e);
        if (e.kind === "callDeal" && this.autoDeal) {
          const d = dealFrom(this.houses, e.req, `ohg_${e.req.seq}`);
          followUps.push({ type: "dealt", seq: e.req.seq, deal: d, tokens: d.listings.map(() => this.id("tok")) });
        }
      }
    }
    for (const f of followUps) this.dispatch(f);
    return effects;
  }

  connect(conn: string, key: string, name: string, opts: { signedIn?: boolean; creator?: boolean } = {}): string | null {
    this.closed.delete(conn);
    this.dispatch({ type: "connect", conn, key, name, signedIn: opts.signedIn ?? key.startsWith("u:"), creator: opts.creator ?? false, newId: this.id() });
    return this.s.players.find((p) => p.conn === conn)?.id ?? null;
  }

  msg(conn: string, msg: ClientMsg): Effect[] {
    return this.dispatch({ type: "msg", conn, msg });
  }

  drop(conn: string): void {
    this.closed.set(conn, { code: 1006, reason: "dropped" });
    this.dispatch({ type: "disconnect", conn });
  }

  /** Move the clock, firing the alarm whenever it is due (as the DO would). */
  advance(ms: number): void {
    const until = this.now + ms;
    for (let i = 0; i < 1000; i++) {
      const at = nextAlarm(this.s);
      if (at === null || at > until) break;
      this.now = Math.max(this.now, at);
      this.dispatch({ type: "alarm" });
    }
    this.now = until;
  }

  inbox(conn: string): ServerMsg[] {
    return this.frames.filter((f) => f.conn === conn).map((f) => f.msg);
  }

  last<T extends ServerMsg["type"]>(conn: string, type: T): Extract<ServerMsg, { type: T }> | undefined {
    const all = this.inbox(conn).filter((m) => m.type === type);
    return all[all.length - 1] as Extract<ServerMsg, { type: T }> | undefined;
  }

  errors(conn: string): string[] {
    return this.inbox(conn)
      .filter((m): m is Extract<ServerMsg, { type: "error" }> => m.type === "error")
      .map((m) => m.code);
  }

  player(id: string) {
    return this.s.players.find((p) => p.id === id)!;
  }

  round() {
    return this.s.game!.rounds[this.s.game!.n - 1];
  }
}

/** Host + 2 guests in the lobby. Returns their player ids. */
export function lobby3(sim: Sim): { a: string; b: string; c: string } {
  const a = sim.connect("ca", "u:host", "Avery", { creator: true })!;
  const b = sim.connect("cb", "a:pid-b", "Blake")!;
  const c = sim.connect("cc", "a:pid-c", "Casey")!;
  return { a, b, c };
}

// ---------------------------------------------------------------- fake Durable Object ctx

/**
 * A hibernatable server-side socket as workerd has it (review 4):
 *  - close() (the server's Close frame) makes it CLOSING: send() throws, but it stays in
 *    getWebSockets() and its peer can keep sending, until the peer answers or the TCP goes;
 *  - drop() is the peer going away (it answered the close, or the connection died): from then on
 *    it is not listed and delivers nothing.
 * A test delivers the matching webSocketClose itself (shell.close(ws)), if workerd would.
 */
export class FakeWs implements WsLike {
  sent: string[] = [];
  /** when the edge last auto-answered this socket's heartbeat */
  hb: number | null = null;
  closedWith: { code?: number; reason?: string } | null = null;
  /** the peer is gone (answered the close / disconnected / the object was reset): not listed */
  gone = false;
  tags: string[] = [];
  private att: unknown = null;
  send(d: string): void {
    if (this.closedWith) throw new Error("closed");
    this.sent.push(d);
  }
  close(code?: number, reason?: string): void {
    this.closedWith ??= { code, reason };
  }
  /** The client goes away (or answers the server's close): no longer listed. */
  drop(code = 1006): void {
    this.closedWith ??= { code };
    this.gone = true;
  }
  /** The object refused this connect before accepting it (review 5): set when it did. */
  refused: Refusal | null = null;
  /**
   * What the client sees of a refusal: the Worker's own socket sends the refusal's frames and
   * closes. The object never accepted this one, so it is not listed and delivers nothing.
   */
  refuse(r: Refusal): void {
    this.refused = r;
    for (const f of r.frames) this.sent.push(JSON.stringify(f));
    this.closedWith = { code: r.code, reason: r.reason };
    this.gone = true;
  }
  serializeAttachment(v: unknown): void {
    this.att = structuredClone(v);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.att);
  }
  msgs(): ServerMsg[] {
    return this.sent.map((s) => JSON.parse(s) as ServerMsg);
  }
  last<T extends ServerMsg["type"]>(type: T): Extract<ServerMsg, { type: T }> | undefined {
    const all = this.msgs().filter((m) => m.type === type);
    return all[all.length - 1] as Extract<ServerMsg, { type: T }> | undefined;
  }
}

export class FakeStorage implements StorageLike {
  map = new Map<string, unknown>();
  alarm: number | null = null;
  rowsWritten = 0;
  /** setAlarm() calls (each also counts in rowsWritten) */
  alarmSets = 0;
  async get<T>(key: string): Promise<T | undefined> {
    const v = this.map.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async put(key: string, value: unknown): Promise<void> {
    this.rowsWritten++;
    this.map.set(key, structuredClone(value));
  }
  async deleteAll(): Promise<void> {
    this.rowsWritten++;
    this.map.clear();
  }
  async setAlarm(at: number): Promise<void> {
    this.rowsWritten++;
    this.alarmSets++;
    this.alarm = at;
  }
  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }
}

export class FakeCtx implements CtxLike {
  storage = new FakeStorage();
  sockets: FakeWs[] = [];
  /** ctx.abort() calls (reasons) */
  aborts: string[] = [];
  acceptWebSocket(ws: WsLike, tags: string[] = []): void {
    (ws as FakeWs).tags = tags;
    this.sockets.push(ws as FakeWs);
  }
  /** As workerd: every socket not yet gone, CLOSING ones (server closed, peer silent) included. */
  getWebSockets(tag?: string): WsLike[] {
    return this.sockets.filter((s) => !s.gone && (!tag || s.tags.includes(tag)));
  }
  /** As workerd: every socket is cut (TCP included), memory is dropped, storage stays; throws. */
  abort(reason = "aborted"): void {
    this.aborts.push(reason);
    for (const s of this.sockets) s.drop(1006);
    throw new AbortedError(reason);
  }
  getWebSocketAutoResponseTimestamp(ws: WsLike): Date | null {
    const t = (ws as FakeWs).hb;
    return t === null ? null : new Date(t);
  }
  /** A real restart: every socket is gone, storage stays. */
  restart(): void {
    this.sockets = [];
  }
}

export class AbortedError extends Error {}

/**
 * One upgrade as index.ts + router.ts run it: the shell accepts the socket, or refuses before
 * accepting it and the Worker answers on its own socket (FakeWs.refuse). Works against a shell
 * whose connect() returns nothing too (the code before review 5: accept, then close).
 */
export async function connectWs(shell: OpenHouseShell, ws: FakeWs, player: Player, acceptNew: boolean, ipb?: string): Promise<Refusal | null> {
  const r = (await shell.connect(ws, player, acceptNew, ipb)) ?? null;
  if (r) ws.refuse(r);
  return r;
}

export function fixtureDealer(opts: { failDeals?: number; failResults?: number } = {}): FixtureDealer {
  let x = 42;
  return new FixtureDealer(HOUSES, () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31), opts);
}
