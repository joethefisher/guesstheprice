/**
 * Market availability: playable count vs threshold → available (selectable),
 * coming soon (listed, disabled) or hidden. Spec: specs/market-modes.md §2,
 * with the 2026-11-29 owner update: a market is selectable at ≥ 500 playable
 * (the spec's 300 is superseded).
 *
 *   available    flag on, not forced off, playable ≥ minPlayable
 *   coming_soon  flag on, not forced off, teaseMin ≤ playable < minPlayable
 *   hidden       everything else (flag off, forced off, playable < teaseMin)
 *
 * Env (server-read; parse once, pass the result down):
 *   FEATURE_MARKET_MODES  "1" = on. Anything else = off (staff override is M3).
 *   MARKET_MIN_PLAYABLE   positive integer, default MARKET_MIN_PLAYABLE (500).
 *   MARKET_TEASE_MIN      non-negative integer, default MARKET_TEASE_MIN (100);
 *                         clamped to ≤ minPlayable.
 *
 * "Playable" means PLAYABLE_SQL (src/lib/listing-fetch.ts) and nothing else.
 * Pure: counts come in, statuses go out. Nothing calls this yet (M3).
 */
import type { MarketDef, MarketId } from "./registry";

/** Playable listings a market needs before it is selectable. */
export const MARKET_MIN_PLAYABLE = 500;
/** Below the minimum but at least this many: shown as "coming soon". */
export const MARKET_TEASE_MIN = 100;

export type MarketStatus = "available" | "coming_soon" | "hidden";

export interface AvailabilityConfig {
  enabled: boolean;
  minPlayable: number;
  teaseMin: number;
}

type Env = Record<string, string | undefined>;

function parseCount(raw: string | undefined, fallback: number, allowZero: boolean): number {
  if (raw == null) return fallback;
  const t = raw.trim();
  if (!/^\d{1,7}$/.test(t)) return fallback;
  const n = Number(t);
  if (n === 0 && !allowZero) return fallback;
  return n;
}

export function readAvailabilityConfig(env: Env = process.env): AvailabilityConfig {
  const minPlayable = parseCount(env.MARKET_MIN_PLAYABLE, MARKET_MIN_PLAYABLE, false);
  const teaseMin = Math.min(parseCount(env.MARKET_TEASE_MIN, MARKET_TEASE_MIN, true), minPlayable);
  return { enabled: env.FEATURE_MARKET_MODES?.trim() === "1", minPlayable, teaseMin };
}

export function marketStatus(
  def: Pick<MarketDef, "forced">,
  playable: number,
  cfg: AvailabilityConfig,
): MarketStatus {
  if (!cfg.enabled || def.forced === "off") return "hidden";
  if (!Number.isFinite(playable) || playable < 0) return "hidden";
  if (playable >= cfg.minPlayable) return "available";
  if (playable >= cfg.teaseMin) return "coming_soon";
  return "hidden";
}

/** Selectable = a player can start a game in it now. */
export function isSelectable(def: Pick<MarketDef, "forced">, playable: number, cfg: AvailabilityConfig): boolean {
  return marketStatus(def, playable, cfg) === "available";
}

export interface MarketAvailability {
  market: MarketDef;
  playable: number;
  status: MarketStatus;
}

/** Status for every market in `markets`; a market missing from `counts` has 0 playable. */
export function evaluateMarkets(
  markets: readonly MarketDef[],
  counts: ReadonlyMap<MarketId, number>,
  cfg: AvailabilityConfig,
): MarketAvailability[] {
  return markets.map((market) => {
    const playable = counts.get(market.id) ?? 0;
    return { market, playable, status: marketStatus(market, playable, cfg) };
  });
}
