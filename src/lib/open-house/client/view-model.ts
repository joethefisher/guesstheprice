/**
 * Pure state → view mapping for the Open House screens (spec §3, §10). The views are
 * props-only; everything they derive (which screen, who may do what, the reveal's price axis,
 * standings rows) comes from here so it's unit-tested without React.
 */
import type { FinalMsg, PublicPlayer, RevealMsg, RoundResult, Standing } from "@/lib/open-house/protocol";
import { MAX_PLAYERS } from "@/lib/open-house/protocol";
import type { ConnStatus, EndReason } from "@/lib/open-house/client/connection";
import type { Mirror } from "@/lib/open-house/client/mirror";

export type Screen =
  | { kind: "joining" }
  | { kind: "lobby" }
  | { kind: "countdown" }
  | { kind: "round" }
  | { kind: "reveal" }
  | { kind: "final" }
  | { kind: "ended"; reason: EndReason };

/** Which screen to draw. The phase comes from the server; the connection can end it. */
export function screenOf(state: Mirror, status: ConnStatus): Screen {
  if (status.kind === "ended") return { kind: "ended", reason: status.reason };
  switch (state.phase) {
    case null:
      return { kind: "joining" };
    case "lobby":
      return { kind: "lobby" };
    case "countdown":
      return { kind: "countdown" };
    case "round":
      return state.round ? { kind: "round" } : { kind: "joining" };
    case "reveal":
      return state.reveal ? { kind: "reveal" } : { kind: "joining" };
    case "final":
      return state.final ? { kind: "final" } : { kind: "joining" };
  }
}

/** The socket dropped after it had been open: show the reconnecting overlay. */
export function isReconnecting(status: ConnStatus, everOpen: boolean): boolean {
  return everOpen && (status.kind === "connecting" || status.kind === "waiting");
}

/** Players still in the open house (left players stay only in standings). */
export function roster(players: PublicPlayer[]): PublicPlayer[] {
  return players.filter((p) => !p.left);
}

export function connectedCount(players: PublicPlayer[]): number {
  return roster(players).filter((p) => p.connected).length;
}

export const MIN_PLAYERS_TO_START = 2;

export function lobbyInfo(state: Mirror): { count: number; max: number; canStart: boolean; startHint: string | null } {
  const count = roster(state.players).length;
  const connected = connectedCount(state.players);
  const canStart = connected >= MIN_PLAYERS_TO_START;
  return {
    count,
    max: MAX_PLAYERS,
    canStart,
    startHint: canStart ? null : "Waiting for at least one more player",
  };
}

/** Players who play round `n` (joined by then, still here). */
export function activeIn(players: PublicPlayer[], n: number): PublicPlayer[] {
  return roster(players).filter((p) => p.joinedRound !== null && p.joinedRound <= n);
}

export function lockProgress(state: Mirror): { locked: number; total: number; waitingOn: PublicPlayer[]; iLocked: boolean; iPlay: boolean } {
  const r = state.round;
  if (!r) return { locked: 0, total: 0, waitingOn: [], iLocked: false, iPlay: false };
  const active = activeIn(state.players, r.n);
  const locked = new Set(r.lockedIds);
  return {
    locked: active.filter((p) => locked.has(p.id)).length,
    total: active.length,
    waitingOn: active.filter((p) => !locked.has(p.id) && p.connected),
    iLocked: !!state.you && (locked.has(state.you) || r.myGuess !== null),
    iPlay: active.some((p) => p.id === state.you),
  };
}

/** Whole seconds left on a server deadline, from the client clock + offset. Null = untimed. */
export function secondsLeft(endsAt: number | null, offset: number, now: number): number | null {
  if (endsAt === null) return null;
  return Math.max(0, Math.ceil((endsAt - (now + offset)) / 1000));
}

export function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${s}`;
}

export function nameOf(players: PublicPlayer[], id: string): string {
  return players.find((p) => p.id === id)?.name ?? "Player";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = [...parts[0]][0] ?? "?";
  const second = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? "") : "";
  return (first + second).toUpperCase();
}

// ------------------------------------------------------------------ reveal

export interface ResultRow {
  playerId: string;
  name: string;
  isMe: boolean;
  guess: number | null;
  score: number;
  tier: RoundResult["tier"];
  errorPct: number | null;
  /** Best score this round (ties share it). */
  winner: boolean;
}

/** This round's results, best first; no-guess players last. */
export function resultRows(reveal: RevealMsg, players: PublicPlayer[], you: string | null): ResultRow[] {
  const best = Math.max(0, ...reveal.results.map((r) => r.score));
  return reveal.results
    .map((r) => ({
      playerId: r.playerId,
      name: nameOf(players, r.playerId),
      isMe: r.playerId === you,
      guess: r.guess,
      score: r.score,
      tier: r.tier,
      errorPct: r.errorPct,
      winner: best > 0 && r.score === best,
    }))
    .sort((a, b) => b.score - a.score || (a.errorPct ?? Infinity) - (b.errorPct ?? Infinity) || a.name.localeCompare(b.name));
}

export interface AxisMark {
  playerId: string;
  name: string;
  isMe: boolean;
  value: number;
  /** 0..1 along the axis. */
  pos: number;
  /** Label lane (0 = nearest the track); marks that would overlap go to the next lane. */
  lane: number;
}

export interface Axis {
  min: number;
  max: number;
  actualPos: number;
  marks: AxisMark[];
  lanes: number;
}

/** Rough rendered width of an axis label ("Name $1.2M" at 13px): lanes are assigned with it. */
export function labelWidthPx(name: string, priceText: string): number {
  return Math.round(name.length * 7.6 + priceText.length * 7.2 + 10);
}

/**
 * The shared price axis: every guess and the actual price on one log scale, padded so the
 * extremes aren't on the edge. Labels are laid out for a track `trackPx` wide: a label that would
 * overlap the previous one in its lane (edge-clamped, 10 px apart) goes to the next lane.
 */
export function priceAxis(reveal: RevealMsg, players: PublicPlayer[], you: string | null, trackPx = 560, priceText: (v: number) => string = (v) => String(v)): Axis {
  const guesses = reveal.results.filter((r): r is RoundResult & { guess: number } => r.guess !== null && r.guess > 0);
  const values = [reveal.actualPrice, ...guesses.map((g) => g.guess)];
  let lo = Math.log(Math.min(...values));
  let hi = Math.log(Math.max(...values));
  // at least ±25 % around the actual price, and 8 % padding either side
  lo = Math.min(lo, Math.log(reveal.actualPrice / 1.25));
  hi = Math.max(hi, Math.log(reveal.actualPrice * 1.25));
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const pos = (v: number) => (Math.log(v) - lo) / (hi - lo);
  const marks: AxisMark[] = guesses
    .map((g) => ({ playerId: g.playerId, name: g.playerId === you ? "You" : nameOf(players, g.playerId), isMe: g.playerId === you, value: g.guess, pos: pos(g.guess), lane: 0 }))
    .sort((a, b) => a.pos - b.pos);
  const laneEnd: number[] = [];
  for (const m of marks) {
    const w = labelWidthPx(m.name, priceText(m.value));
    const [left, right] = labelSpan(m.pos * trackPx, w, trackPx);
    let lane = 0;
    while (laneEnd[lane] !== undefined && left < laneEnd[lane] + 10) lane++;
    m.lane = lane;
    laneEnd[lane] = right;
  }
  return { min: Math.exp(lo), max: Math.exp(hi), actualPos: pos(reveal.actualPrice), marks, lanes: Math.max(1, laneEnd.length) };
}

/** A label centred on `x`, kept inside the track: [left, right] in px. */
export function labelSpan(x: number, w: number, trackPx: number): [number, number] {
  const left = Math.min(Math.max(0, x - w / 2), Math.max(0, trackPx - w));
  return [left, left + w];
}

// ------------------------------------------------------------------ standings

export interface StandingRow {
  playerId: string;
  rank: number;
  name: string;
  isMe: boolean;
  total: number;
  /** Points from the round just revealed (null = not in that round). */
  lastRound: number | null;
  left: boolean;
  connected: boolean;
}

export function standingRows(standings: Standing[], players: PublicPlayer[], you: string | null): StandingRow[] {
  return [...standings]
    .sort((a, b) => a.rank - b.rank)
    .map((s) => {
      const p = players.find((x) => x.id === s.playerId);
      return {
        playerId: s.playerId,
        rank: s.rank,
        name: p?.name ?? "Player",
        isMe: s.playerId === you,
        total: s.total,
        lastRound: s.roundScores.length ? s.roundScores[s.roundScores.length - 1] : null,
        left: p?.left ?? true,
        connected: p?.connected ?? false,
      };
    });
}

export interface FinalSummary {
  podium: StandingRow[];
  rest: StandingRow[];
  rounds: FinalMsg["rounds"];
  /** Per player, per round score (null = joined late), in standings order. */
  grid: { row: StandingRow; scores: (number | null)[] }[];
  winners: StandingRow[];
}

export function finalSummary(final: FinalMsg, players: PublicPlayer[], you: string | null): FinalSummary {
  const rows = standingRows(final.standings, players, you);
  const byId = new Map(final.standings.map((s) => [s.playerId, s]));
  return {
    podium: rows.slice(0, 3),
    rest: rows.slice(3),
    rounds: final.rounds,
    grid: rows.map((row) => ({ row, scores: byId.get(row.playerId)?.roundScores ?? [] })),
    winners: rows.filter((r) => r.rank === 1),
  };
}

/** The reveal shows the round first, then the standings for the last few seconds. */
export const STANDINGS_LAST_MS = 4_500;

export function revealStage(reveal: RevealMsg, offset: number, now: number): "round" | "standings" {
  return reveal.nextAt - (now + offset) <= STANDINGS_LAST_MS ? "standings" : "round";
}

/** "Ana", "Ana and Bo", "Ana, Bo and Cy" (the viewer as "You"). */
export function listNames(rows: { name: string; isMe: boolean }[]): string {
  const names = [...rows].sort((a, b) => Number(b.isMe) - Number(a.isMe)).map((r) => (r.isMe ? "You" : r.name));
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The final screen's headline. Everyone on 0 shares rank 1, but nobody "won". */
export function finalHeadline(winners: StandingRow[]): string {
  if (winners.length === 0 || winners[0].total === 0) return "Nobody scored this time";
  if (winners.length === 1) return winners[0].isMe ? "You win" : `${winners[0].name} wins`;
  return `${listNames(winners)} share the win`;
}

/** The reveal's round headline: who was closest this house. */
export function closestHeadline(winners: ResultRow[]): string {
  if (winners.length === 0) return "Nobody scored this house";
  if (winners.length === 1) return winners[0].isMe ? "You were closest" : `${winners[0].name} was closest`;
  return `${listNames(winners)} tied for closest`;
}

export const END_COPY: Record<EndReason, { title: string; body: string }> = {
  kicked: { title: "You were removed", body: "The host removed you from this open house." },
  full: { title: "This open house is full", body: `It already has ${MAX_PLAYERS} players.` },
  gone: { title: "This open house has ended", body: "Invite codes last 24 hours, or until everyone has left." },
  replaced: { title: "Open in another tab", body: "You joined this open house from another tab or device." },
  break: { title: "Open House is paused", body: "We aren't starting new games right now. Try again a little later." },
  left: { title: "You left the open house", body: "Your scores so far stay on the scoreboard." },
  name_required: { title: "Pick a name", body: "Choose the name other players will see." },
  invalid_name: { title: "Pick another name", body: "Use 2 to 20 letters, numbers or spaces." },
  unavailable: { title: "Open House isn't available", body: "Something on our side is down. Try again a little later." },
};
