/**
 * Open House game engine (spec §4 rules, §6 state machine). A PURE reducer:
 *
 *   reduce(state, event, now) → { state, effects[] }
 *
 * No I/O, no clocks, no randomness: ids and round tokens arrive inside events, time arrives as
 * `now`. The Durable Object shell (shell.ts) owns sockets, storage, the alarm and the dealer; it
 * feeds events in and performs the effects. The alarm is not an effect: the shell always sets it
 * to `nextAlarm(state)`, the earliest named timer (a DO holds one alarm).
 *
 * The answer (price, address, exact pin, real listing id) for round n exists only in
 * `state.game.rounds[n]` until `reveal()` builds the `reveal` message. Every message built
 * before that goes through `toRoundListing`, an explicit field whitelist (spec §9.1).
 *
 * Solo is complete. Teams (P5): the types carry `team` and `mode: "teams"`, but the engine refuses
 * teams mode with `teams_unavailable` until the team rules land.
 */
import { scoreGuess } from "../../src/lib/scoring";
import type { Deal, DealRequest, ResultsPayload, StatusPayload } from "./dealer";
import {
  CLOSE,
  COUNTDOWN_MS,
  DEAL_DEADLINE_MS,
  DEFAULT_SETTINGS,
  EMOTE_BURST,
  EMOTE_PER_S,
  GUESS_GRACE_MS,
  HOST_OFFLINE_MS,
  IDLE_EXPIRE_MS,
  LOBBY_OFFLINE_MS,
  MAX_AGE_MS,
  MAX_PLAYERS,
  PROTOCOL_V,
  RESULTS_MAX_ATTEMPTS,
  RESULTS_WATCHDOG_MS,
  RESUME_GRACE_MS,
  REVEAL_MS,
  Settings,
  cleanName,
  type ClientMsg,
  type ErrorCode,
  type FinalMsg,
  type LatLng,
  type ListingPublic,
  type Phase,
  type PublicPlayer,
  type RevealMsg,
  type RoundListing,
  type RoundResult,
  type ServerMsg,
  type Snapshot,
  type Standing,
} from "./protocol";

export const STATE_V = 1;

export type TimerName = "countdownEnd" | "dealDeadline" | "roundEnd" | "revealEnd" | "hostCheck" | "lobbyPrune" | "idleExpire" | "resultsRetry" | "resumeGrace";

export interface PlayerRec {
  id: string;
  /** "u:<userId>" | "a:<gtp_pid>". Never leaves the server except on the HMAC results call. */
  key: string;
  name: string;
  signedIn: boolean;
  /** The live connection id, null while offline. */
  conn: string | null;
  joinSeq: number;
  joinedAt: number;
  joinedRound: number | null;
  offlineSince: number | null;
  left: boolean;
  team: "A" | "B" | null;
}

export interface RoundRec {
  n: number;
  /** Opaque id the client sees instead of the listing id. */
  token: string;
  /** SERVER-ONLY until reveal: the real listing (incl. id), the answer, address and exact pin. */
  listing: ListingPublic;
  answer: number;
  streetAddress: string;
  exact: LatLng | null;
  startedAt: number | null;
  endsAt: number | null;
  revealedAt: number | null;
  /** Player ids in this round (in the game at round start). */
  active: string[];
  guesses: Record<string, { value: number; at: number }>;
  results: RoundResult[] | null;
  /**
   * Active players a wake found without a socket while storage had them online (an object reset,
   * a restart) and who hadn't locked: until the `resumeGrace` timer, the early reveal waits for
   * them (review 5). Never sent to a client.
   */
  waitFor?: string[];
}

export interface GameRec {
  seq: number;
  openHouseGameId: string | null;
  dealt: boolean;
  n: number;
  startsAt: number;
  total: number;
  rounds: RoundRec[];
}

export interface EngineState {
  v: typeof STATE_V;
  code: string;
  createdAt: number;
  /** Since when nobody is connected (null while someone is). */
  emptySince: number | null;
  expired: boolean;
  phase: Phase;
  settings: Settings;
  creatorKey: string | null;
  /**
   * The creator has been in this open house once. Their FIRST arrival takes host from a guest who
   * got there first; a later return (after a lobby prune or a leave) is a normal player (spec §4).
   */
  creatorArrived: boolean;
  hostId: string | null;
  players: PlayerRec[];
  /** Kicked playerKeys, banned for the life of this open house. */
  banned: string[];
  joinSeq: number;
  /** Game number in this open house (0 before the first start). */
  seq: number;
  usedListingIds: string[];
  game: GameRec | null;
  lastReveal: RevealMsg | null;
  final: FinalMsg | null;
  timers: Partial<Record<TimerName, number>>;
  results: { seq: number; attempt: number; payload: ResultsPayload } | null;
  /** Emote buckets: volatile (not persisted, see `persistable`). */
  emotes: Record<string, { tokens: number; at: number }>;
  /** The shell's own stored facts (shell.ts). The engine carries them and never reads them. */
  shell?: ShellFacts;
}

/** Stored with the state for the shell (shell.ts); opaque to the engine. */
export interface ShellFacts {
  /**
   * The IP bucket (router.ipBucket) of the address whose connect created this open house, and
   * its UTC day. Work no socket causes (alarm wakes and the rows they write) is charged to it
   * that day (review 4, finding 2).
   */
  ipb?: string;
  ipbDay?: string;
  /**
   * `k:<playerKey>` / `i:<ipBucket>` → refused here until then (ms). Set when a socket the shell
   * had closed kept sending and the object was reset to cut it (shell.ts lateFrame).
   */
  bar?: Record<string, number>;
}

export type EngineEvent =
  | { type: "connect"; conn: string; key: string; name: string; signedIn: boolean; creator: boolean; newId: string }
  | { type: "disconnect"; conn: string }
  /**
   * The shell (re)loaded the state from storage: `live` = the sockets still open (from their
   * attachments; empty after a real restart). Socket ids are not stored (`persistable`), so the
   * connections are rebuilt from it; presence that changed while no event ran (a restart dropped
   * every socket) is settled here before any stored timer fires.
   */
  | { type: "resume"; live: { conn: string; playerId: string }[] }
  | { type: "msg"; conn: string; msg: ClientMsg }
  | { type: "alarm" }
  | { type: "dealt"; seq: number; deal: Deal; tokens: string[] }
  | { type: "deal_failed"; seq: number }
  | { type: "results_ok"; seq: number }
  | { type: "results_failed"; seq: number };

export type Effect =
  | { kind: "send"; conn: string; msg: ServerMsg }
  | { kind: "broadcast"; msg: ServerMsg; except?: string }
  | { kind: "close"; conn: string; code: number; reason: string }
  | { kind: "callDeal"; req: DealRequest }
  | { kind: "callResults"; payload: ResultsPayload }
  | { kind: "callStatus"; status: StatusPayload }
  | { kind: "wipe" };

export interface Step {
  state: EngineState;
  effects: Effect[];
}

export function createState(code: string, now: number, creatorKey: string | null, settings: Settings = DEFAULT_SETTINGS): EngineState {
  return {
    v: STATE_V,
    code,
    createdAt: now,
    emptySince: now,
    expired: false,
    phase: "lobby",
    settings: { ...settings },
    creatorKey,
    creatorArrived: false,
    hostId: null,
    players: [],
    banned: [],
    joinSeq: 0,
    seq: 0,
    usedListingIds: [],
    game: null,
    lastReveal: null,
    final: null,
    timers: { idleExpire: now + IDLE_EXPIRE_MS },
    results: null,
    emotes: {},
  };
}

/**
 * The state as stored: without the volatile emote buckets, and without connection ids (a socket
 * id means nothing after a restart; after a hibernation wake `resume` rebuilds them from the
 * sockets' attachments). Everything else is in it, including the presence facts the deadlines run
 * from (offlineSince, emptySince, hostId): the shell writes it whenever it changes (shell.ts
 * persist(), the presence invariant).
 */
export function persistable(s: EngineState): EngineState {
  return { ...s, emotes: {}, players: s.players.map((p) => ({ ...p, conn: null })) };
}

/** A stored value back into a state, or null when it is not one this build can read. */
export function restore(raw: unknown): EngineState | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as EngineState;
  if (s.v !== STATE_V || typeof s.code !== "string" || !Array.isArray(s.players)) return null;
  // creatorArrived: states stored before the field existed. A creator who is in the roster has arrived.
  const creatorArrived = s.creatorArrived ?? s.players.some((p) => p.key === s.creatorKey);
  return { ...s, creatorArrived, emotes: {}, players: s.players.map((p) => ({ ...p, conn: null })) };
}

/** The earliest named deadline: the one alarm the DO should hold. */
export function nextAlarm(s: EngineState): number | null {
  let t: number | null = null;
  for (const v of Object.values(s.timers)) if (typeof v === "number" && (t === null || v < t)) t = v;
  return t;
}

// ---------------------------------------------------------------- public views

/** Round listing for clients: an explicit whitelist, never a spread of the private record. */
export function toRoundListing(r: RoundRec): RoundListing {
  const l = r.listing;
  return {
    roundToken: r.token,
    neighborhood: l.neighborhood,
    city: l.city,
    state: l.state,
    beds: l.beds,
    baths: l.baths,
    sqft: l.sqft,
    lotSqft: l.lotSqft,
    yearBuilt: l.yearBuilt,
    yearSold: l.yearSold,
    homeType: l.homeType,
    photos: l.photos.map((p) => ({ url: p.url, caption: p.caption ?? null, thumbnailUrl: p.thumbnailUrl ?? null })),
    map: l.map ? { centroid: { lat: l.map.centroid.lat, lng: l.map.centroid.lng }, zoom: l.map.zoom } : null,
  };
}

export function publicPlayers(s: EngineState): PublicPlayer[] {
  return s.players.map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    isHost: p.id === s.hostId,
    connected: p.conn !== null,
    joinedRound: p.joinedRound,
    signedIn: p.signedIn,
    left: p.left,
  }));
}

const EPS = 1e-9;

interface StandRow {
  p: PlayerRec;
  total: number;
  err: number;
  lockMs: number;
  roundScores: (number | null)[];
}

/**
 * Solo standings over the revealed rounds: total desc; ties → lower Σ errorPct, then earlier
 * Σ lock time (spec §4). A round without a guess (or one the player missed) counts as errorPct 1
 * and the full round time. Players fully tied share a rank (1, 2, 2, 4).
 */
export function computeStandings(s: EngineState): Standing[] {
  const g = s.game;
  if (!g) return [];
  const revealed = g.rounds.filter((r) => r.results);
  const rows: StandRow[] = s.players
    .filter((p) => p.joinedRound !== null)
    .map((p) => {
      let total = 0;
      let err = 0;
      let lockMs = 0;
      const roundScores: (number | null)[] = [];
      for (const r of revealed) {
        const res = r.results!.find((x) => x.playerId === p.id);
        const dur = (r.revealedAt ?? 0) - (r.startedAt ?? 0);
        const gu = r.guesses[p.id];
        if (!res) {
          roundScores.push(null);
          err += 1;
          lockMs += dur;
          continue;
        }
        total += res.score;
        roundScores.push(res.score);
        err += res.errorPct ?? 1;
        lockMs += gu ? gu.at - (r.startedAt ?? gu.at) : dur;
      }
      return { p, total, err, lockMs, roundScores };
    });
  const cmp = (a: StandRow, b: StandRow) =>
    b.total - a.total || (Math.abs(a.err - b.err) > EPS ? a.err - b.err : 0) || a.lockMs - b.lockMs;
  rows.sort((a, b) => cmp(a, b) || a.p.joinSeq - b.p.joinSeq);
  const out: Standing[] = [];
  rows.forEach((r, i) => {
    const rank = i > 0 && cmp(rows[i - 1], r) === 0 ? out[i - 1].rank : i + 1;
    out.push({ playerId: r.p.id, total: r.total, rank, roundScores: r.roundScores });
  });
  return out;
}

export function snapshotFor(s: EngineState, playerId: string | null, now: number): Snapshot {
  const g = s.game;
  const snap: Snapshot = {
    type: "snapshot",
    phase: s.phase,
    code: s.code,
    settings: { ...s.settings },
    players: publicPlayers(s),
    hostId: s.hostId,
    standings: computeStandings(s),
    serverNow: now,
  };
  if (s.phase === "countdown" && g) snap.startsAt = g.startsAt;
  if (s.phase === "round" && g) {
    const r = g.rounds[g.n - 1];
    snap.round = {
      n: r.n,
      total: g.rounds.length,
      listing: toRoundListing(r),
      endsAt: r.endsAt,
      lockedIds: Object.keys(r.guesses),
      myGuess: playerId ? (r.guesses[playerId]?.value ?? null) : null,
    };
  }
  if (s.phase === "reveal" && s.lastReveal) snap.lastReveal = s.lastReveal;
  if (s.phase === "final" && s.final) snap.final = s.final;
  return snap;
}

// ---------------------------------------------------------------- reducer

interface Ctx {
  s: EngineState;
  fx: Effect[];
  now: number;
}

const byConn = (s: EngineState, conn: string) => s.players.find((p) => p.conn === conn);
const byId = (s: EngineState, id: string) => s.players.find((p) => p.id === id);

function err(c: Ctx, conn: string, code: ErrorCode, message: string): void {
  c.fx.push({ kind: "send", conn, msg: { type: "error", code, message } });
}

function broadcastPlayers(c: Ctx, except?: string): void {
  c.fx.push({ kind: "broadcast", msg: { type: "players", players: publicPlayers(c.s), hostId: c.s.hostId }, except });
}

/** Every connected player gets their own snapshot (myGuess differs per player). */
function snapshotAll(c: Ctx): void {
  for (const p of c.s.players) if (p.conn) c.fx.push({ kind: "send", conn: p.conn, msg: snapshotFor(c.s, p.id, c.now) });
}

function uniqueName(s: EngineState, name: string, selfId?: string): string {
  const taken = new Set(s.players.filter((p) => p.id !== selfId && !p.left).map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let i = 2; i < 100; i++) {
    const suffix = ` ${i}`;
    const cand = name.slice(0, 20 - suffix.length) + suffix;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return name;
}

function roster(s: EngineState): PlayerRec[] {
  return s.players.filter((p) => !p.left);
}

export function reduce(prev: EngineState, ev: EngineEvent, now: number): Step {
  const c: Ctx = { s: structuredClone(prev), fx: [], now };
  // A load puts every live socket back on its player and settles presence BEFORE any timer
  // fires: a timer due at this wake acts on the players' live sockets (the deal deadline's lobby
  // snapshot, the expiry's 4004 close), and storage holds no socket ids, so fired first it would
  // find every player without one: nobody would get the snapshot, nobody would be closed.
  if (ev.type === "resume" && !c.s.expired) {
    onResume(c, ev.live);
    settle(c);
  }
  // deadlines that passed before this event happened fire first (the event is later in time)
  fireDue(c);
  if (c.s.expired) {
    if (ev.type === "connect") {
      err(c, ev.conn, "expired", "This open house has ended");
      c.fx.push({ kind: "close", conn: ev.conn, code: CLOSE.gone, reason: "ended" });
    }
    return { state: c.s, effects: c.fx };
  }
  switch (ev.type) {
    case "connect":
      onConnect(c, ev);
      break;
    case "disconnect":
      onDisconnect(c, ev.conn);
      break;
    case "resume":
      break; // done above, before the timers
    case "msg":
      onMsg(c, ev.conn, ev.msg);
      break;
    case "alarm":
      break; // fireDue below does the work
    case "dealt":
      onDealt(c, ev.seq, ev.deal, ev.tokens);
      break;
    case "deal_failed":
      onDealFailed(c, ev.seq);
      break;
    case "results_ok":
      if (c.s.results?.seq === ev.seq) {
        c.s.results = null;
        delete c.s.timers.resultsRetry;
      }
      break;
    case "results_failed": {
      const r = c.s.results;
      if (r?.seq === ev.seq) {
        if (r.attempt >= RESULTS_MAX_ATTEMPTS) {
          c.s.results = null;
          delete c.s.timers.resultsRetry;
        } else {
          c.s.timers.resultsRetry = now + 5_000 * 2 ** (r.attempt - 1);
        }
      }
      break;
    }
  }
  settle(c);
  fireDue(c);
  return { state: c.s, effects: c.fx };
}

/** Bookkeeping after every event and every timer: early reveal, idle tracking, the derived timers. */
function settle(c: Ctx): void {
  const s = c.s;
  if (s.expired) return;
  // checked after EVERY event, not only the ones that can obviously cause it (a lock, a drop):
  // a locked player reconnecting alone to an untimed round must reveal it too (review 3, finding 4)
  maybeEarlyReveal(c);
  const anyConnected = s.players.some((p) => p.conn !== null);
  if (anyConnected) s.emptySince = null;
  else if (s.emptySince === null) s.emptySince = c.now;
  s.timers.idleExpire = Math.min(s.createdAt + MAX_AGE_MS, s.emptySince !== null ? s.emptySince + IDLE_EXPIRE_MS : Infinity);

  // host check: only while the host is offline and someone could take over
  const host = s.hostId ? byId(s, s.hostId) : undefined;
  const candidate = roster(s).some((p) => p.conn !== null && p.id !== s.hostId);
  if (host && host.conn === null && host.offlineSince !== null && candidate) s.timers.hostCheck = host.offlineSince + HOST_OFFLINE_MS;
  else if (!host && candidate) s.timers.hostCheck = c.now;
  else delete s.timers.hostCheck;

  // lobby prune: the earliest offline lobby player
  if (s.phase === "lobby") {
    let t: number | null = null;
    for (const p of s.players) if (p.conn === null && p.offlineSince !== null) t = Math.min(t ?? Infinity, p.offlineSince + LOBBY_OFFLINE_MS);
    if (t !== null) s.timers.lobbyPrune = t;
    else delete s.timers.lobbyPrune;
  } else delete s.timers.lobbyPrune;
}

/** Fire every timer that is due, earliest first (a fired timer may schedule another). */
function fireDue(c: Ctx): void {
  for (let guard = 0; guard < 64; guard++) {
    if (c.s.expired) return;
    let name: TimerName | null = null;
    let at = Infinity;
    for (const [k, v] of Object.entries(c.s.timers) as [TimerName, number][]) {
      if (typeof v === "number" && v <= c.now && v < at) {
        at = v;
        name = k;
      }
    }
    if (!name) return;
    delete c.s.timers[name];
    onTimer(c, name);
    settle(c);
  }
}

function onTimer(c: Ctx, name: TimerName): void {
  const s = c.s;
  switch (name) {
    case "countdownEnd":
      if (s.phase === "countdown" && s.game?.dealt) startRound(c, 1);
      // not dealt yet: onDealt starts round 1 as soon as the deal lands
      return;
    case "dealDeadline":
      // the deal never came back (object restarted mid-call, or a hung dealer): back to the lobby
      if (s.phase === "countdown" && s.game && !s.game.dealt) onDealFailed(c, s.game.seq);
      return;
    case "roundEnd":
      if (s.phase === "round") reveal(c);
      return;
    case "revealEnd":
      if (s.phase === "reveal") advance(c);
      return;
    case "hostCheck":
      migrateHost(c);
      return;
    case "lobbyPrune": {
      if (s.phase !== "lobby") return;
      const before = s.players.length;
      s.players = s.players.filter((p) => !(p.conn === null && p.offlineSince !== null && p.offlineSince + LOBBY_OFFLINE_MS <= c.now));
      if (s.players.length !== before) {
        if (s.hostId && !byId(s, s.hostId)) s.hostId = null;
        migrateHost(c, true);
        broadcastPlayers(c);
      }
      return;
    }
    case "idleExpire":
      expire(c);
      return;
    case "resumeGrace": {
      // the grace is over: settle() (right after this) reveals early if every connected player locked
      const r = s.phase === "round" && s.game ? s.game.rounds[s.game.n - 1] : undefined;
      if (r) delete r.waitFor;
      return;
    }
    case "resultsRetry":
      // a backoff after a failure, or the watchdog for a call that never reported back
      if (!s.results) return;
      if (s.results.attempt >= RESULTS_MAX_ATTEMPTS) {
        s.results = null;
        return;
      }
      s.results.attempt++;
      s.timers.resultsRetry = c.now + RESULTS_WATCHDOG_MS;
      c.fx.push({ kind: "callResults", payload: s.results.payload });
      return;
  }
}

/** Hand host to the earliest-joined connected player (if the host is gone/offline). */
function migrateHost(c: Ctx, onlyIfMissing = false): void {
  const s = c.s;
  const host = s.hostId ? byId(s, s.hostId) : undefined;
  if (onlyIfMissing && host) return;
  if (host && host.conn !== null && !host.left) return;
  const next = roster(s)
    .filter((p) => p.conn !== null && p.id !== s.hostId)
    .sort((a, b) => a.joinSeq - b.joinSeq)[0];
  if (!next) {
    if (host?.left) s.hostId = null;
    return;
  }
  s.hostId = next.id;
  c.fx.push({ kind: "broadcast", msg: { type: "host", hostId: s.hostId } });
  broadcastPlayers(c);
}

function expire(c: Ctx): void {
  const s = c.s;
  for (const p of s.players) {
    if (!p.conn) continue;
    c.fx.push({ kind: "send", conn: p.conn, msg: { type: "error", code: "expired", message: "This open house has ended" } });
    c.fx.push({ kind: "close", conn: p.conn, code: CLOSE.gone, reason: "ended" });
  }
  c.fx.push({ kind: "callStatus", status: { code: s.code, status: "expired", at: c.now } });
  c.fx.push({ kind: "wipe" });
  // tombstone: the code must never come back to life (a still-valid ticket would recreate it)
  c.s = { ...createState(s.code, s.createdAt, null), expired: true, emptySince: null, timers: {} };
}

// ---------------------------------------------------------------- connections

function joinedRoundFor(s: EngineState): number | null {
  if (s.phase === "lobby" || s.phase === "final" || !s.game) return null;
  if (s.phase === "countdown") return 1;
  return s.game.n + 1;
}

function onConnect(c: Ctx, ev: Extract<EngineEvent, { type: "connect" }>): void {
  const s = c.s;
  if (s.banned.includes(ev.key)) {
    c.fx.push({ kind: "send", conn: ev.conn, msg: { type: "kicked" } });
    c.fx.push({ kind: "close", conn: ev.conn, code: CLOSE.kicked, reason: "removed" });
    return;
  }
  let p = s.players.find((x) => x.key === ev.key);
  let fresh = false;
  if (p) {
    if (p.conn && p.conn !== ev.conn) c.fx.push({ kind: "close", conn: p.conn, code: CLOSE.replaced, reason: "replaced" });
    if (p.left) {
      if (roster(s).length >= MAX_PLAYERS) return refuseFull(c, ev.conn);
      p.left = false;
      p.name = uniqueName(s, p.name, p.id);
    }
    p.conn = ev.conn;
    p.offlineSince = null;
  } else {
    if (roster(s).length >= MAX_PLAYERS) return refuseFull(c, ev.conn);
    const name = cleanName(ev.name) ?? "Player";
    p = {
      id: ev.newId,
      key: ev.key,
      name: uniqueName(s, name),
      signedIn: ev.signedIn,
      conn: ev.conn,
      joinSeq: ++s.joinSeq,
      joinedAt: c.now,
      joinedRound: joinedRoundFor(s),
      offlineSince: null,
      left: false,
      team: null,
    };
    s.players.push(p);
    fresh = true;
  }
  // the creator's ticket (host: true) may arrive after a guest created the object
  if (ev.creator && s.creatorKey === null) s.creatorKey = ev.key;
  const creatorFirstArrival = ev.creator && s.creatorKey === ev.key && !s.creatorArrived;
  if (ev.creator && s.creatorKey === ev.key) s.creatorArrived = true;
  let hostChanged = false;
  if (!s.hostId || !byId(s, s.hostId) || byId(s, s.hostId)!.left) {
    s.hostId = p.id;
    hostChanged = true;
  } else if (fresh && creatorFirstArrival && s.phase === "lobby" && s.hostId !== p.id) {
    // the creator's FIRST arrival after a guest: the open house is theirs. A creator coming back
    // after a prune or a leave is a normal player (spec §4: the host can hand it back).
    s.hostId = p.id;
    hostChanged = true;
  }
  c.fx.push({ kind: "send", conn: ev.conn, msg: { type: "welcome", v: PROTOCOL_V, you: p.id, serverNow: c.now, snapshot: snapshotFor(s, p.id, c.now) } });
  if (hostChanged) c.fx.push({ kind: "broadcast", msg: { type: "host", hostId: s.hostId }, except: ev.conn });
  broadcastPlayers(c, ev.conn);
}

function refuseFull(c: Ctx, conn: string): void {
  err(c, conn, "full", `This open house is full (${MAX_PLAYERS} players)`);
  c.fx.push({ kind: "close", conn, code: CLOSE.full, reason: "full" });
}

function onDisconnect(c: Ctx, conn: string): void {
  const p = byConn(c.s, conn);
  if (!p) return;
  p.conn = null;
  p.offlineSince = c.now;
  broadcastPlayers(c);
}

/**
 * After a load: players with an open socket are connected on it; everyone else is offline. A
 * player stored offline keeps the stored time (every drop and every reconnect is written, so it
 * is that player's real, latest drop); a player stored as online but without a socket (a restart,
 * a socket lost without a close event) went offline at the latest now, and is dated now. The
 * shell writes that date at once (it changed what storage holds), so the next wake finds it
 * stored: the prune / idle deadlines run from it instead of being re-dated on every wake, and
 * peers get one `players` frame about it, not one per wake.
 */
function onResume(c: Ctx, live: { conn: string; playerId: string }[]): void {
  const s = c.s;
  const sockets = new Map(live.map((l) => [l.playerId, l.conn]));
  // peers already saw every connect and drop as it happened; they only need a new `players`
  // frame if someone they last saw online has no socket any more (not on a plain wake)
  const vanished: string[] = [];
  for (const p of s.players) {
    const conn = p.left ? undefined : sockets.get(p.id);
    if (conn) {
      p.conn = conn;
      p.offlineSince = null;
    } else {
      p.conn = null;
      if (p.offlineSince === null && !p.left) {
        p.offlineSince = c.now;
        vanished.push(p.id);
      }
    }
  }
  if (vanished.length && live.length) broadcastPlayers(c);
  holdForVanished(c, vanished);
}

/**
 * Review 5: a reset (or a restart) mid-round cuts every socket at once, and the first player back
 * used to be "every connected player": if they had locked, the round revealed at once and everyone
 * else scored 0 (a griefer with a spare identity could do that every round). So the players the
 * wake found gone, who are in this round and haven't locked, are waited for: the early reveal is
 * held until RESUME_GRACE_MS after the wake (a second wake extends it). The round timer is not
 * touched: a timed round still ends at `endsAt`.
 */
function holdForVanished(c: Ctx, vanished: string[]): void {
  const s = c.s;
  if (s.phase !== "round" || !s.game) return;
  const r = s.game.rounds[s.game.n - 1];
  const wait = vanished.filter((id) => r.active.includes(id) && !r.guesses[id]);
  if (!wait.length) return;
  r.waitFor = [...new Set([...(r.waitFor ?? []), ...wait])];
  s.timers.resumeGrace = Math.max(s.timers.resumeGrace ?? 0, c.now + RESUME_GRACE_MS);
}

// TODO(review finding 7, deferred; README "Known gaps"): `left` records are never dropped, so the
// players frame grows with every join + leave during a game. Drop scoreless ones at final/rematch.
function removeOrLeave(c: Ctx, p: PlayerRec): void {
  const s = c.s;
  if (s.phase === "lobby") s.players = s.players.filter((x) => x.id !== p.id);
  else {
    p.left = true;
    p.conn = null;
    p.offlineSince = c.now;
  }
}

// ---------------------------------------------------------------- messages

function onMsg(c: Ctx, conn: string, m: ClientMsg): void {
  const s = c.s;
  const me = byConn(s, conn);
  if (!me) return; // a socket the engine already let go (kicked / replaced)
  const isHost = me.id === s.hostId;
  const hostOnly = () => {
    if (!isHost) err(c, conn, "not_host", "Only the host can do that");
    return isHost;
  };
  const inPhase = (...ph: Phase[]) => {
    const ok = ph.includes(s.phase);
    if (!ok) err(c, conn, "wrong_phase", `Not allowed during ${s.phase}`);
    return ok;
  };
  switch (m.type) {
    case "ping":
      c.fx.push({ kind: "send", conn, msg: { type: "pong", t: m.t, serverNow: c.now } });
      return;
    case "set_settings": {
      if (!hostOnly() || !inPhase("lobby")) return;
      const merged = Settings.safeParse({ ...s.settings, ...m.settings });
      if (!merged.success) return err(c, conn, "bad_message", "Invalid settings");
      if (merged.data.mode === "teams") return err(c, conn, "teams_unavailable", "Teams mode is coming soon");
      s.settings = merged.data;
      c.fx.push({ kind: "broadcast", msg: { type: "settings", settings: { ...s.settings } } });
      return;
    }
    case "set_team":
      return err(c, conn, "teams_unavailable", "Teams mode is coming soon");
    case "rename": {
      if (!inPhase("lobby")) return;
      const name = cleanName(m.name);
      if (!name) return err(c, conn, "bad_message", "Invalid name");
      me.name = uniqueName(s, name, me.id);
      broadcastPlayers(c);
      return;
    }
    case "start": {
      if (!hostOnly() || !inPhase("lobby")) return;
      if (roster(s).filter((p) => p.conn !== null).length < 2) return err(c, conn, "not_enough_players", "Need at least 2 players");
      s.seq++;
      s.phase = "countdown";
      for (const p of roster(s)) p.joinedRound = 1;
      const startsAt = c.now + COUNTDOWN_MS;
      s.game = { seq: s.seq, openHouseGameId: null, dealt: false, n: 0, startsAt, total: s.settings.rounds, rounds: [] };
      s.lastReveal = null;
      s.final = null;
      s.timers.countdownEnd = startsAt;
      s.timers.dealDeadline = c.now + DEAL_DEADLINE_MS;
      c.fx.push({ kind: "callDeal", req: { code: s.code, seq: s.seq, rounds: s.settings.rounds, excludeListingIds: [...s.usedListingIds], settings: { ...s.settings } } });
      c.fx.push({ kind: "broadcast", msg: { type: "countdown", startsAt, serverNow: c.now } });
      return;
    }
    case "guess": {
      const g = s.game;
      if (s.phase !== "round" || !g) return err(c, conn, "not_in_round", "No round is open");
      if (m.n !== g.n) return err(c, conn, "wrong_round", `Round ${g.n} is open`);
      const r = g.rounds[g.n - 1];
      if (r.endsAt !== null && c.now > r.endsAt + GUESS_GRACE_MS) return err(c, conn, "too_late", "Time is up");
      if (!r.active.includes(me.id)) return err(c, conn, "not_in_round", "You join from the next round");
      if (r.guesses[me.id]) return err(c, conn, "already_locked", "Already locked in");
      r.guesses[me.id] = { value: m.value, at: c.now };
      c.fx.push({ kind: "broadcast", msg: { type: "locked", playerId: me.id, n: g.n } });
      return; // settle() reveals if this was the last connected player to lock
    }
    case "reveal_now": {
      if (!hostOnly() || !inPhase("round")) return;
      const r = s.game!.rounds[s.game!.n - 1];
      if (r.endsAt !== null) return err(c, conn, "timed_round", "The timer reveals this round");
      reveal(c);
      return;
    }
    case "next":
      if (!hostOnly() || !inPhase("reveal")) return;
      advance(c);
      return;
    case "emote": {
      if (!s.settings.emotes) return; // ignored when off (spec §4)
      const b = s.emotes[me.id] ?? { tokens: EMOTE_BURST, at: c.now };
      b.tokens = Math.min(EMOTE_BURST, b.tokens + ((c.now - b.at) / 1000) * EMOTE_PER_S);
      b.at = c.now;
      s.emotes[me.id] = b;
      if (b.tokens < 1) return; // over the rate: dropped silently
      b.tokens -= 1;
      c.fx.push({ kind: "broadcast", msg: { type: "emote", playerId: me.id, emote: m.emote } });
      return;
    }
    case "kick": {
      if (!hostOnly()) return;
      const t = byId(s, m.playerId);
      if (!t || t.id === me.id || t.left) return err(c, conn, "no_such_player", "No such player");
      s.banned.push(t.key);
      if (t.conn) {
        c.fx.push({ kind: "send", conn: t.conn, msg: { type: "kicked" } });
        c.fx.push({ kind: "close", conn: t.conn, code: CLOSE.kicked, reason: "removed" });
      }
      removeOrLeave(c, t);
      broadcastPlayers(c);
      return;
    }
    case "make_host": {
      if (!hostOnly()) return;
      const t = byId(s, m.playerId);
      if (!t || t.left || t.conn === null) return err(c, conn, "no_such_player", "That player is not here");
      s.hostId = t.id;
      c.fx.push({ kind: "broadcast", msg: { type: "host", hostId: s.hostId } });
      broadcastPlayers(c);
      return;
    }
    case "rematch": {
      if (!hostOnly() || !inPhase("final")) return;
      s.phase = "lobby";
      s.players = s.players.filter((p) => p.conn !== null && !p.left).map((p) => ({ ...p, joinedRound: null }));
      s.game = null;
      s.lastReveal = null;
      s.final = null;
      delete s.timers.countdownEnd;
      delete s.timers.dealDeadline;
      delete s.timers.roundEnd;
      delete s.timers.revealEnd;
      snapshotAll(c);
      return;
    }
    case "leave": {
      c.fx.push({ kind: "close", conn, code: 1000, reason: "left" });
      removeOrLeave(c, me);
      if (isHost) {
        // an explicit leave by the host migrates immediately (spec §4)
        s.hostId = null;
        migrateHost(c, true);
      }
      broadcastPlayers(c);
      return;
    }
  }
}

// ---------------------------------------------------------------- game flow

function onDealt(c: Ctx, seq: number, deal: Deal, tokens: string[]): void {
  const s = c.s;
  const g = s.game;
  if (!g || g.seq !== seq || g.dealt || s.phase !== "countdown") return;
  const n = Math.min(deal.listings.length, g.total);
  g.rounds = deal.listings.slice(0, n).map((l, i) => ({
    n: i + 1,
    token: tokens[i] ?? `r${i + 1}`,
    listing: l,
    answer: deal.answers[i],
    streetAddress: deal.reveal[i].streetAddress,
    exact: deal.reveal[i].exact,
    startedAt: null,
    endsAt: null,
    revealedAt: null,
    active: [],
    guesses: {},
    results: null,
  }));
  g.total = n;
  g.dealt = true;
  delete s.timers.dealDeadline;
  g.openHouseGameId = deal.openHouseGameId;
  for (const r of g.rounds) if (!s.usedListingIds.includes(r.listing.id)) s.usedListingIds.push(r.listing.id);
  if (s.timers.countdownEnd === undefined) startRound(c, 1);
}

function onDealFailed(c: Ctx, seq: number): void {
  const s = c.s;
  if (!s.game || s.game.seq !== seq || s.phase !== "countdown") return;
  s.phase = "lobby";
  s.game = null;
  for (const p of s.players) p.joinedRound = null;
  delete s.timers.countdownEnd;
  delete s.timers.dealDeadline;
  c.fx.push({ kind: "broadcast", msg: { type: "error", code: "deal_failed", message: "Couldn't deal the houses. Try again." } });
  snapshotAll(c);
}

function startRound(c: Ctx, n: number): void {
  const s = c.s;
  const g = s.game!;
  const r = g.rounds[n - 1];
  g.n = n;
  s.phase = "round";
  r.startedAt = c.now;
  r.endsAt = s.settings.timerSec !== null ? c.now + s.settings.timerSec * 1000 : null;
  r.active = roster(s)
    .filter((p) => p.joinedRound !== null && p.joinedRound <= n)
    .map((p) => p.id);
  delete s.timers.revealEnd;
  delete s.timers.countdownEnd;
  // the round closes just after the network grace: a guess at endsAt + 500 ms still counts
  if (r.endsAt !== null) s.timers.roundEnd = r.endsAt + GUESS_GRACE_MS + 1;
  else delete s.timers.roundEnd;
  c.fx.push({ kind: "broadcast", msg: { type: "round_start", n, total: g.rounds.length, listing: toRoundListing(r), endsAt: r.endsAt, serverNow: c.now } });
}

/** Early reveal: every CONNECTED active player has locked (at least one connected). Run by settle(). */
function maybeEarlyReveal(c: Ctx): void {
  const s = c.s;
  if (s.phase !== "round" || !s.game) return;
  const r = s.game.rounds[s.game.n - 1];
  const live = r.active.filter((id) => {
    const p = byId(s, id);
    return p && p.conn !== null && !p.left;
  });
  if (!(live.length > 0 && live.every((id) => r.guesses[id]))) return;
  // after a reset: players cut by it may still be on their way back (holdForVanished)
  const graceUntil = s.timers.resumeGrace;
  const waiting = (r.waitFor ?? []).some((id) => {
    const p = byId(s, id);
    return p && p.conn === null && !p.left && !r.guesses[id];
  });
  if (graceUntil !== undefined && graceUntil > c.now && waiting) return;
  reveal(c);
}

/** round(n) → reveal(n). The ONLY place a round's answer enters a message. */
function reveal(c: Ctx): void {
  const s = c.s;
  const g = s.game!;
  const r = g.rounds[g.n - 1];
  r.revealedAt = c.now;
  r.results = r.active.map((id) => {
    const gu = r.guesses[id];
    if (!gu) return { playerId: id, guess: null, score: 0, tier: null, errorPct: null };
    const sr = scoreGuess(gu.value, r.answer);
    return { playerId: id, guess: gu.value, score: sr.score, tier: sr.tier, errorPct: sr.errorPct };
  });
  s.phase = "reveal";
  delete s.timers.roundEnd;
  delete s.timers.resumeGrace;
  delete r.waitFor;
  const nextAt = c.now + REVEAL_MS;
  s.timers.revealEnd = nextAt;
  s.lastReveal = {
    type: "reveal",
    n: r.n,
    listingId: r.listing.id,
    actualPrice: r.answer,
    streetAddress: r.streetAddress,
    exact: r.exact,
    results: r.results,
    standings: computeStandings(s),
    nextAt,
  };
  c.fx.push({ kind: "broadcast", msg: s.lastReveal });
}

function advance(c: Ctx): void {
  const g = c.s.game!;
  delete c.s.timers.revealEnd;
  if (g.n < g.rounds.length) startRound(c, g.n + 1);
  else finish(c);
}

function finish(c: Ctx): void {
  const s = c.s;
  const g = s.game!;
  s.phase = "final";
  const standings = computeStandings(s);
  s.final = {
    type: "final",
    standings,
    rounds: g.rounds.map((r) => ({ n: r.n, listingId: r.listing.id, actualPrice: r.answer, photoUrl: r.listing.photos[0]?.url ?? null, results: r.results ?? [] })),
    openHouseGameId: g.openHouseGameId ?? "",
  };
  c.fx.push({ kind: "broadcast", msg: s.final });
  const byPid = new Map(s.players.map((p) => [p.id, p]));
  const payload: ResultsPayload = {
    code: s.code,
    seq: g.seq,
    openHouseGameId: g.openHouseGameId ?? "",
    completedAt: c.now,
    settings: { ...s.settings },
    players: standings.map((st) => {
      const p = byPid.get(st.playerId)!;
      return { playerId: p.id, playerKey: p.key, name: p.name, signedIn: p.signedIn, left: p.left, total: st.total, rank: st.rank, roundScores: st.roundScores };
    }),
    rounds: g.rounds.map((r) => ({
      n: r.n,
      listingId: r.listing.id,
      actualPrice: r.answer,
      results: (r.results ?? []).map((x) => ({
        ...x,
        playerKey: byPid.get(x.playerId)?.key ?? "",
        lockMs: r.guesses[x.playerId] ? r.guesses[x.playerId].at - (r.startedAt ?? 0) : null,
      })),
    })),
  };
  s.results = { seq: g.seq, attempt: 1, payload };
  // watchdog: retried if the call never reports back (survives a restart: it's a stored timer)
  s.timers.resultsRetry = c.now + RESULTS_WATCHDOG_MS;
  c.fx.push({ kind: "callResults", payload });
}
