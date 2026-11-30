/** Pure display helpers for the Open House views (unit-tested; no React). */
import { GUESS_MAX, GUESS_MIN, TIMER_MAX_S, TIMER_MIN_S, type Settings } from "@/lib/open-house/protocol";

/** "$740K", "$1.25M", "$12.4M". */
export function fmtShort(v: number): string {
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return `$${m >= 10 ? m.toFixed(1).replace(/\.0$/, "") : m.toFixed(2).replace(/0$/, "").replace(/\.0$/, "")}M`;
  }
  return `$${Math.round(v / 1_000)}K`;
}

/** A typed price ("$1,250,000") as an integer guess, or null when it isn't one the server accepts. */
export function parsePrice(s: string): number | null {
  const n = Math.round(parseFloat(s.replace(/[^0-9.]/g, "")));
  return Number.isFinite(n) && n >= GUESS_MIN && n <= GUESS_MAX ? n : null;
}

/** Timer steps: 5 s up to a minute, then 15 s (every value stays a multiple of 5, spec §4). */
export function stepTimer(sec: number, dir: 1 | -1): number {
  const step = sec > 60 || (sec === 60 && dir === 1) ? 15 : 5;
  const next = sec + dir * step;
  return Math.min(TIMER_MAX_S, Math.max(TIMER_MIN_S, Math.round(next / 5) * 5));
}

export function settingsSummary(s: Settings): string {
  const timer = s.timerSec === null ? "no timer" : `${s.timerSec} s to guess`;
  return `${s.rounds} ${s.rounds === 1 ? "house" : "houses"} · ${timer} · emotes ${s.emotes ? "on" : "off"}`;
}
