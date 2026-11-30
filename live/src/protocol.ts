/**
 * Open House realtime protocol v1 (spec §6). Zod schemas for every client → server message
 * (validated by the DO shell before the engine sees it) and for every server → client message
 * (the engine's output types; the client in P3 parses with the same schemas).
 *
 * Shared-code note: P1/P3 move this file to `src/lib/open-house/protocol.ts` so the Next client
 * and the worker import one copy. It depends on zod only.
 */
import { z } from "zod";

export const PROTOCOL_V = 1;

// ---------------------------------------------------------------- rules / limits (spec §4)

export const MAX_PLAYERS = 12;
export const ROUNDS_MIN = 1;
export const ROUNDS_MAX = 20;
export const TIMER_MIN_S = 10;
export const TIMER_MAX_S = 300;
export const TIMER_STEP_S = 5;
export const GUESS_MIN = 1;
export const GUESS_MAX = 1_000_000_000;
export const COUNTDOWN_MS = 3_000;
export const REVEAL_MS = 10_000;
/** A guess may land this long after `endsAt` (network grace). */
export const GUESS_GRACE_MS = 500;
export const HOST_OFFLINE_MS = 15_000;
export const LOBBY_OFFLINE_MS = 60_000;
export const IDLE_EXPIRE_MS = 2 * 60 * 60_000;
export const MAX_AGE_MS = 24 * 60 * 60_000;
export const RESULTS_MAX_ATTEMPTS = 5;
/** Emotes: 1/s per player with a burst of 3. */
export const EMOTE_PER_S = 1;
export const EMOTE_BURST = 3;
/**
 * Any message: 3/s per connection (burst 10) in the DO shell. Over → close 4029. Incoming
 * messages are billed (20:1) on the free plan, so this caps one socket at ~13k billed DO
 * requests a day; the daily fuse bounds the total (and closes live sockets at its hard level).
 */
export const MSG_PER_S = 3;
export const MSG_BURST = 10;
/**
 * State-changing messages (they write a storage row, or call the dealer): 1/s, burst 5.
 * Over → `error slow_down`, the message is dropped (no strike).
 */
export const WRITE_PER_S = 1;
export const WRITE_BURST = 5;
export const WRITE_TYPES: ReadonlySet<string> = new Set(["set_settings", "set_team", "rename", "start", "reveal_now", "next", "kick", "make_host", "rematch"]);
/**
 * Heartbeat: the client sends the literal text frame "h" every HEARTBEAT_MS; the edge answers "h"
 * (setWebSocketAutoResponse) without waking or billing the object. A socket with no frame and no
 * heartbeat for STALE_MS is treated as dead (close 4010) the next time the object runs.
 */
export const HEARTBEAT = "h";
export const HEARTBEAT_MS = 20_000;
export const STALE_MS = 60_000;
/**
 * A wake that finds players storage has online but without a socket (the object was reset, or the
 * worker restarted: every socket cut, no close events) holds the round's EARLY reveal this long, so
 * they can reconnect and guess (review 5). partysocket's first retry comes after 1-5 s. The round
 * timer still ends the round on time, and an untimed round still has the host's `reveal_now`.
 * A player back after it, with the round still running, has forfeited the early reveal: see
 * RECONNECT_MAX_DELAY_MS, which the client's reconnect backoff must respect.
 */
export const RESUME_GRACE_MS = 10_000;
/**
 * CLIENT CONTRACT (P3, PR #21): the longest the Open House client may wait between two reconnect
 * attempts after its socket is cut (partysocket `maxReconnectionDelay`, and `minReconnectionDelay`
 * no higher). partysocket's default cap is 10 s = RESUME_GRACE_MS: a player whose retry lands
 * 10.3 s after a reset has forfeited a round with 30+ s left (PR #20 review, MINOR 2). At 4 s, a
 * first retry that fails (the object still restarting) and a second one both land inside the grace
 * with time for the handshake: 2 x 4 s + 1.5 s < 10 s, from the cut, and the grace runs from the
 * first player's return, later still (test/unit/reset.test.ts "the client contract" holds it).
 */
export const RECONNECT_MAX_DELAY_MS = 4_000;
/** What a reconnect itself may take (DNS, TLS, the upgrade, the object's wake), on top of the waits. */
export const RECONNECT_HANDSHAKE_MS = 1_500;
/** A deal that hasn't landed by then (e.g. the object restarted mid-call) counts as failed. */
export const DEAL_DEADLINE_MS = 20_000;
/** A results call with no outcome by then (e.g. a restart mid-call) is retried. */
export const RESULTS_WATCHDOG_MS = 30_000;
/** Invalid messages before close 4000. */
export const STRIKES_MAX = 3;
export const NAME_MIN = 2;
export const NAME_MAX = 20;

export const CLOSE = {
  /** 3 invalid messages. */
  bad: 4000,
  /** Bad or expired join token: fetch a new ticket and retry. */
  token: 4001,
  full: 4003,
  /** Unknown, malformed or expired open house. */
  gone: 4004,
  kicked: 4008,
  /** The same player connected from another tab; this socket is the old one. Do not retry. */
  replaced: 4009,
  /** No frame or heartbeat for STALE_MS: treated as dead. Reconnect. */
  stale: 4010,
  rateLimited: 4029,
  /** Kill switch or daily budget fuse: "taking a break", no new open houses right now. */
  break: 4503,
} as const;

// ---------------------------------------------------------------- shared shapes

export const EMOTES = ["wow", "lol", "cheap", "pricey", "nailed", "ouch", "fire", "clap"] as const;
export const EmoteId = z.enum(EMOTES);
export type EmoteId = z.infer<typeof EmoteId>;

export const Mode = z.enum(["solo", "teams"]);
export const Phase = z.enum(["lobby", "countdown", "round", "reveal", "final"]);
export type Phase = z.infer<typeof Phase>;
export const Team = z.enum(["A", "B"]);
export const Tier = z.enum(["expert", "nailed", "solid", "ballpark", "off", "yikes"]);

export const TimerSec = z
  .number()
  .int()
  .min(TIMER_MIN_S)
  .max(TIMER_MAX_S)
  .refine((n) => n % TIMER_STEP_S === 0, { message: `timer must be a multiple of ${TIMER_STEP_S}s` })
  .nullable();

/** `OpenHouseSettings` (spec §4). Strict: unknown keys are refused. */
export const Settings = z
  .object({
    mode: Mode,
    rounds: z.number().int().min(ROUNDS_MIN).max(ROUNDS_MAX),
    timerSec: TimerSec,
    emotes: z.boolean(),
  })
  .strict();
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_SETTINGS: Settings = { mode: "solo", rounds: 5, timerSec: 45, emotes: true };

/** Display names (spec §8 ticket rules): 2–20 chars of letters, digits, space, `._-`. */
export const NAME_RE = /^[\p{L}\p{N} ._-]+$/u;
export function cleanName(raw: string): string | null {
  const s = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (s.length < NAME_MIN || s.length > NAME_MAX || !NAME_RE.test(s)) return null;
  return s;
}
export const Name = z.string().max(64).transform((s, ctx) => {
  const c = cleanName(s);
  if (!c) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "invalid name" });
    return z.NEVER;
  }
  return c;
});

const Id = z.string().min(1).max(64);

export const LatLng = z.object({ lat: z.number(), lng: z.number() });
export type LatLng = z.infer<typeof LatLng>;

export const Photo = z.object({
  url: z.string(),
  caption: z.string().nullable().optional(),
  thumbnailUrl: z.string().nullable().optional(),
});

/** The app's `ListingPublic` (src/lib/game.ts), as delivered by the deal endpoint. */
export const ListingPublic = z.object({
  id: z.string(),
  neighborhood: z.string().nullable(),
  city: z.string(),
  state: z.string(),
  beds: z.number(),
  baths: z.number(),
  sqft: z.number().nullable(),
  lotSqft: z.number().nullable(),
  yearBuilt: z.number().nullable(),
  yearSold: z.number().nullable(),
  homeType: z.string().nullable(),
  photos: z.array(Photo),
  map: z.object({ centroid: LatLng, zoom: z.number() }).nullable().optional(),
});
export type ListingPublic = z.infer<typeof ListingPublic>;

// ---------------------------------------------------------------- server → client shapes
//
// Every server → client object schema is `.strict()`, nested ones included: a field the engine
// adds to any frame (a score preview, a price hint) fails ServerMsg.parse until this file names it.
// Inputs from the dealer (ListingPublic, LatLng above) stay lenient: zod strips their unknown keys
// on parse, and the engine whitelists what it forwards (engine.toRoundListing).

const LatLngOut = LatLng.strict();
const PhotoOut = z.object({ url: z.string(), caption: z.string().nullable(), thumbnailUrl: z.string().nullable() }).strict();

/**
 * What a client sees during a round: `ListingPublic` WITHOUT the real id (spec §9.1), plus an
 * opaque per-round token. Declared field by field (not derived from ListingPublic), so a field
 * added to ListingPublic later can never slip into a round frame without a change here.
 */
export const RoundListing = z
  .object({
    roundToken: z.string(),
    neighborhood: z.string().nullable(),
    city: z.string(),
    state: z.string(),
    beds: z.number(),
    baths: z.number(),
    sqft: z.number().nullable(),
    lotSqft: z.number().nullable(),
    yearBuilt: z.number().nullable(),
    yearSold: z.number().nullable(),
    homeType: z.string().nullable(),
    photos: z.array(PhotoOut),
    map: z.object({ centroid: LatLngOut, zoom: z.number() }).strict().nullable(),
  })
  .strict();
export type RoundListing = z.infer<typeof RoundListing>;

export const PublicPlayer = z.object({
  id: z.string(),
  name: z.string(),
  team: Team.nullable(),
  isHost: z.boolean(),
  connected: z.boolean(),
  /** First round this player plays (late joiners); null in the lobby. */
  joinedRound: z.number().int().nullable(),
  signedIn: z.boolean(),
  /** Left (explicit leave or kick) during a game: kept in the standings. */
  left: z.boolean(),
}).strict();
export type PublicPlayer = z.infer<typeof PublicPlayer>;

export const Standing = z.object({
  playerId: z.string(),
  total: z.number(),
  rank: z.number().int(),
  /** Per revealed round: the score, or null when the player wasn't in that round (joined late). */
  roundScores: z.array(z.number().nullable()),
}).strict();
export type Standing = z.infer<typeof Standing>;

export const RoundResult = z.object({
  playerId: z.string(),
  guess: z.number().nullable(),
  score: z.number(),
  tier: Tier.nullable(),
  errorPct: z.number().nullable(),
}).strict();
export type RoundResult = z.infer<typeof RoundResult>;

// ---------------------------------------------------------------- client → server

export const ClientMsg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_settings"), settings: Settings.partial().strict() }),
  z.object({ type: z.literal("set_team"), team: Team, playerId: Id.optional() }),
  z.object({ type: z.literal("rename"), name: Name }),
  z.object({ type: z.literal("start") }),
  z.object({ type: z.literal("guess"), n: z.number().int().min(1).max(ROUNDS_MAX), value: z.number().int().min(GUESS_MIN).max(GUESS_MAX) }),
  z.object({ type: z.literal("reveal_now") }),
  z.object({ type: z.literal("next") }),
  z.object({ type: z.literal("emote"), emote: EmoteId }),
  z.object({ type: z.literal("kick"), playerId: Id }),
  z.object({ type: z.literal("make_host"), playerId: Id }),
  z.object({ type: z.literal("rematch") }),
  z.object({ type: z.literal("leave") }),
  z.object({ type: z.literal("ping"), t: z.number() }),
]);
export type ClientMsg = z.infer<typeof ClientMsg>;
export const CLIENT_TYPES = new Set(ClientMsg.options.map((o) => o.shape.type.value));

// ---------------------------------------------------------------- server → client

export const RevealMsg = z.object({
  type: z.literal("reveal"),
  n: z.number().int(),
  listingId: z.string(),
  actualPrice: z.number(),
  streetAddress: z.string(),
  exact: LatLngOut.nullable(),
  results: z.array(RoundResult),
  standings: z.array(Standing),
  nextAt: z.number(),
}).strict();
export type RevealMsg = z.infer<typeof RevealMsg>;

export const FinalMsg = z.object({
  type: z.literal("final"),
  standings: z.array(Standing),
  rounds: z.array(
    z.object({ n: z.number().int(), listingId: z.string(), actualPrice: z.number(), photoUrl: z.string().nullable(), results: z.array(RoundResult) }).strict(),
  ),
  openHouseGameId: z.string(),
}).strict();
export type FinalMsg = z.infer<typeof FinalMsg>;

export const SnapshotRound = z.object({
  n: z.number().int(),
  total: z.number().int(),
  listing: RoundListing,
  endsAt: z.number().nullable(),
  lockedIds: z.array(z.string()),
  myGuess: z.number().nullable(),
}).strict();

export const Snapshot = z.object({
  type: z.literal("snapshot"),
  phase: Phase,
  code: z.string(),
  settings: Settings,
  players: z.array(PublicPlayer),
  hostId: z.string().nullable(),
  /** countdown phase: when round 1 starts (deal permitting). */
  startsAt: z.number().optional(),
  round: SnapshotRound.optional(),
  lastReveal: RevealMsg.optional(),
  final: FinalMsg.optional(),
  standings: z.array(Standing),
  serverNow: z.number(),
}).strict();
export type Snapshot = z.infer<typeof Snapshot>;

export const ErrorCode = z.enum([
  "bad_message",
  "not_host",
  "wrong_phase",
  "not_enough_players",
  "teams_unavailable",
  "wrong_round",
  "too_late",
  "already_locked",
  "not_in_round",
  "timed_round",
  "no_such_player",
  "deal_failed",
  "expired",
  /** sent right before a 4003 close (the client can react before the TCP close completes) */
  "full",
  /** sent right before a 4503 close: kill switch or daily fuse */
  "break",
  /** a state-changing message over WRITE_PER_S: dropped */
  "slow_down",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ServerMsg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), v: z.literal(PROTOCOL_V), you: z.string(), serverNow: z.number(), snapshot: Snapshot }).strict(),
  Snapshot,
  z.object({ type: z.literal("players"), players: z.array(PublicPlayer), hostId: z.string().nullable() }).strict(),
  z.object({ type: z.literal("settings"), settings: Settings }).strict(),
  z.object({ type: z.literal("countdown"), startsAt: z.number(), serverNow: z.number() }).strict(),
  z.object({
    type: z.literal("round_start"),
    n: z.number().int(),
    total: z.number().int(),
    listing: RoundListing,
    endsAt: z.number().nullable(),
    serverNow: z.number(),
  }).strict(),
  z.object({ type: z.literal("locked"), playerId: z.string(), n: z.number().int() }).strict(),
  RevealMsg,
  FinalMsg,
  z.object({ type: z.literal("emote"), playerId: z.string(), emote: EmoteId }).strict(),
  z.object({ type: z.literal("host"), hostId: z.string().nullable() }).strict(),
  z.object({ type: z.literal("kicked") }).strict(),
  z.object({ type: z.literal("error"), code: ErrorCode, message: z.string() }).strict(),
  z.object({ type: z.literal("pong"), t: z.number(), serverNow: z.number() }).strict(),
]);
export type ServerMsg = z.infer<typeof ServerMsg>;

/** Parse one client frame. `null` = not JSON / not an object; `{ok:false}` = known shape violated. */
export type Parsed = { ok: true; msg: ClientMsg } | { ok: false; unknownType: boolean };
export function parseClientFrame(data: string | ArrayBuffer): Parsed {
  if (typeof data !== "string" || data.length > 4096) return { ok: false, unknownType: false };
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { ok: false, unknownType: false };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, unknownType: false };
  const type = (raw as { type?: unknown }).type;
  // spec §6: unknown types are ignored (forward compatibility), not a strike
  if (typeof type === "string" && !CLIENT_TYPES.has(type as ClientMsg["type"])) return { ok: false, unknownType: true };
  const r = ClientMsg.safeParse(raw);
  return r.success ? { ok: true, msg: r.data } : { ok: false, unknownType: false };
}
