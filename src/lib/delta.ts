/**
 * Display-only "how far off" line for a guess, e.g. "11% under", "34% over",
 * "2.3x over", "11x over", "Spot on".
 *
 * Computed from the guess and the actual price, never from the scoring
 * errorPct: scoring clamps that at 100% (src/lib/scoring.ts), which is right
 * for points and wrong as a printed fact. Below 100% the line is a
 * percentage; from 100% over it is a multiple of the price.
 */
export function guessDelta(guess: number, actual: number): string {
  if (!(actual > 0) || !Number.isFinite(guess)) return "";
  const diff = guess - actual;
  const ratio = Math.abs(diff) / actual;
  const pct = Math.round(ratio * 100);
  if (pct === 0) return "Spot on";
  if (diff < 0) return `${pct}% under`;
  if (pct < 100) return `${pct}% over`;
  return `${formatMultiple(guess / actual)} over`;
}

/** 2.3 -> "2.3x", 2.0 -> "2x", 11.27 -> "11x". One decimal below 10x. */
export function formatMultiple(m: number): string {
  const oneDecimal = Math.round(m * 10) / 10;
  if (oneDecimal < 10) {
    return `${Number.isInteger(oneDecimal) ? oneDecimal.toFixed(0) : oneDecimal.toFixed(1)}x`;
  }
  return `${Math.round(m)}x`;
}
