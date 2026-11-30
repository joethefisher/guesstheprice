/**
 * The client's mirror of an open house (spec multiplayer §10): a pure reducer that applies
 * server → client messages (protocol.ts ServerMsg) to local state. No I/O, no clock reads:
 * `now` is passed in, so the views and tests drive it.
 *
 * Server-authoritative by construction: nothing here computes a score, a tier or a price.
 * A round's listing arrives without its id, price, address or pin (RoundListing); the only
 * way an answer enters this state is a `reveal` (or `final`) message from the server.
 * The player's own locked guess is only kept once the server confirms it (`locked` for me,
 * or `round.myGuess` in a snapshot), never on send.
 *
 * A guess sent into a socket that died before the server read it survives the reconnect's
 * `welcome` as `pendingGuess` while the round is still open and the server has no guess for me;
 * `guessToResend` names it and useOpenHouse sends it again (the server keeps the first guess and
 * answers a second with `already_locked`, so a resend is safe). Otherwise the welcome clears it.
 */
import type {
  EmoteId,
  ErrorCode,
  FinalMsg,
  Phase,
  PublicPlayer,
  RevealMsg,
  RoundListing,
  ServerMsg,
  Settings,
  Snapshot,
  Standing,
} from "@/lib/open-house/protocol";
import { DEFAULT_SETTINGS, GUESS_GRACE_MS } from "@/lib/open-house/protocol";

export interface MirrorRound {
  n: number;
  total: number;
  listing: RoundListing;
  /** Server time the round closes; null = untimed (host reveals). */
  endsAt: number | null;
  lockedIds: string[];
  /** My locked guess, as confirmed by the server. */
  myGuess: number | null;
}

export interface EmoteEvent {
  /** Local id for keyed rendering. */
  id: number;
  playerId: string;
  emote: EmoteId;
  /** Local receive time (ms, client clock). */
  at: number;
}

export interface Mirror {
  /** My playerId, set by `welcome`. Null until the first welcome. */
  you: string | null;
  code: string | null;
  /** Null until the first snapshot. */
  phase: Phase | null;
  settings: Settings;
  players: PublicPlayer[];
  hostId: string | null;
  /** Countdown phase: server time round 1 starts. */
  startsAt: number | null;
  round: MirrorRound | null;
  /**
   * The listing of the round that was just revealed (kept from round_start so the reveal can
   * show the house). Null after a reconnect straight into a reveal (the snapshot has no listing).
   */
  revealedListing: RoundListing | null;
  reveal: RevealMsg | null;
  final: FinalMsg | null;
  standings: Standing[];
  /**
   * A guess sent and not yet confirmed or refused. Cleared by `locked`(me), an error, or a
   * snapshot whose round can't take it any more; kept across a reconnect's welcome otherwise.
   */
  pendingGuess: { n: number; value: number } | null;
  /** `welcome` messages applied (one per (re)connect): the resend effect keys on it. */
  welcomes: number;
  lastError: { code: ErrorCode; message: string; seq: number } | null;
  emotes: EmoteEvent[];
  /** Bumped on every applied message (cheap change detection for tests and effects). */
  seq: number;
}

export function initialMirror(code: string | null = null): Mirror {
  return {
    you: null,
    code,
    phase: null,
    settings: { ...DEFAULT_SETTINGS },
    players: [],
    hostId: null,
    startsAt: null,
    round: null,
    revealedListing: null,
    reveal: null,
    final: null,
    standings: [],
    pendingGuess: null,
    welcomes: 0,
    lastError: null,
    emotes: [],
    seq: 0,
  };
}

/** Emotes older than this are dropped from state (they're bursts, not history). */
export const EMOTE_TTL_MS = 4_000;
const EMOTE_MAX = 24;

/** Replace everything the snapshot carries (welcome / snapshot / rematch / desync). */
function applySnapshot(s: Mirror, snap: Snapshot): Mirror {
  const round: MirrorRound | null = snap.round
    ? {
        n: snap.round.n,
        total: snap.round.total,
        listing: snap.round.listing,
        endsAt: snap.round.endsAt,
        lockedIds: [...snap.round.lockedIds],
        myGuess: snap.round.myGuess,
      }
    : null;
  // A snapshot in the reveal phase carries no listing: keep the one we saw, if it's that round's.
  let revealedListing: RoundListing | null = null;
  if (snap.phase === "reveal" && snap.lastReveal) {
    if (s.round?.n === snap.lastReveal.n) revealedListing = s.round.listing;
    else if (s.reveal?.n === snap.lastReveal.n) revealedListing = s.revealedListing;
  }
  return {
    ...s,
    code: snap.code,
    phase: snap.phase,
    settings: { ...snap.settings },
    players: snap.players,
    hostId: snap.hostId,
    startsAt: snap.phase === "countdown" ? (snap.startsAt ?? null) : null,
    round,
    revealedListing,
    reveal: snap.phase === "reveal" ? (snap.lastReveal ?? null) : null,
    final: snap.phase === "final" ? (snap.final ?? null) : null,
    standings: snap.standings,
    pendingGuess: keepPending(s.pendingGuess, round, s.you, snap.serverNow),
  };
}

/**
 * Does a pending guess survive a snapshot? Only for the same round, still open (by the server's
 * clock, with the server's guess grace), with no guess of mine on the server yet.
 */
function keepPending(
  pending: Mirror["pendingGuess"],
  round: MirrorRound | null,
  you: string | null,
  serverNow: number,
): Mirror["pendingGuess"] {
  if (!pending || !round || pending.n !== round.n) return null;
  if (round.myGuess !== null || (you !== null && round.lockedIds.includes(you))) return null;
  if (round.endsAt !== null && serverNow > round.endsAt + GUESS_GRACE_MS) return null;
  return pending;
}

/**
 * The guess to send again right after a (re)connect's welcome: the pending one, if the welcome
 * kept it (see keepPending). Null otherwise.
 */
export function guessToResend(s: Mirror): { n: number; value: number } | null {
  if (s.phase !== "round" || !s.round || !s.pendingGuess || s.pendingGuess.n !== s.round.n) return null;
  return s.pendingGuess;
}

export function applyServerMsg(prev: Mirror, msg: ServerMsg, now: number): Mirror {
  let s: Mirror = { ...prev, seq: prev.seq + 1 };
  switch (msg.type) {
    case "welcome":
      s = applySnapshot({ ...s, you: msg.you, welcomes: s.welcomes + 1 }, msg.snapshot);
      break;
    case "snapshot":
      s = applySnapshot(s, msg);
      break;
    case "players":
      s.players = msg.players;
      s.hostId = msg.hostId;
      break;
    case "settings":
      s.settings = { ...msg.settings };
      break;
    case "host":
      s.hostId = msg.hostId;
      s.players = s.players.map((p) => ({ ...p, isHost: p.id === msg.hostId }));
      break;
    case "countdown":
      s.phase = "countdown";
      s.startsAt = msg.startsAt;
      // The engine puts every lobby player in from round 1 at start without re-sending `players`
      // (engine.ts "start"); mirror that so round 1 knows who plays it.
      s.players = s.players.map((p) => (p.left || p.joinedRound !== null ? p : { ...p, joinedRound: 1 }));
      s.round = null;
      s.reveal = null;
      s.revealedListing = null;
      s.final = null;
      s.standings = [];
      s.pendingGuess = null;
      break;
    case "round_start":
      s.phase = "round";
      s.startsAt = null;
      s.round = { n: msg.n, total: msg.total, listing: msg.listing, endsAt: msg.endsAt, lockedIds: [], myGuess: null };
      s.reveal = null;
      s.revealedListing = null;
      s.pendingGuess = null;
      break;
    case "locked": {
      if (!s.round || s.round.n !== msg.n) break;
      const lockedIds = s.round.lockedIds.includes(msg.playerId) ? s.round.lockedIds : [...s.round.lockedIds, msg.playerId];
      let myGuess = s.round.myGuess;
      if (msg.playerId === s.you && s.pendingGuess && s.pendingGuess.n === msg.n) {
        myGuess = s.pendingGuess.value;
        s.pendingGuess = null;
      }
      s.round = { ...s.round, lockedIds, myGuess };
      break;
    }
    case "reveal":
      s.phase = "reveal";
      s.reveal = msg;
      s.revealedListing = s.round && s.round.n === msg.n ? s.round.listing : null;
      s.standings = msg.standings;
      s.pendingGuess = null;
      break;
    case "final":
      s.phase = "final";
      s.final = msg;
      s.standings = msg.standings;
      s.round = null;
      s.reveal = null;
      s.revealedListing = null;
      s.pendingGuess = null;
      break;
    case "emote": {
      const fresh = s.emotes.filter((e) => now - e.at < EMOTE_TTL_MS).slice(-(EMOTE_MAX - 1));
      s.emotes = [...fresh, { id: s.seq, playerId: msg.playerId, emote: msg.emote, at: now }];
      break;
    }
    case "error":
      s.lastError = { code: msg.code, message: msg.message, seq: s.seq };
      // A refused guess is not locked: let the player try again (or see why).
      if (["too_late", "wrong_round", "not_in_round", "already_locked", "bad_message"].includes(msg.code)) s.pendingGuess = null;
      break;
    case "kicked":
    case "pong":
      break;
  }
  return s;
}

/** Local intent: a guess was sent. Ignored outside the current round or once locked. */
export function markGuessSent(s: Mirror, n: number, value: number): Mirror {
  if (s.phase !== "round" || !s.round || s.round.n !== n || s.round.myGuess !== null || s.round.lockedIds.includes(s.you ?? "")) return s;
  return { ...s, pendingGuess: { n, value } };
}

export function pruneEmotes(s: Mirror, now: number): Mirror {
  const emotes = s.emotes.filter((e) => now - e.at < EMOTE_TTL_MS);
  return emotes.length === s.emotes.length ? s : { ...s, emotes };
}
