import { tierFromErrorPct, type AccuracyTier } from "./scoring";

/**
 * One colour map for every share surface (B3): the share card squares, the
 * on-screen result row and the copied text export.
 *
 *   bullseye (expert)            yellow
 *   close (nailed, solid)        green
 *   miss (ballpark, off, yikes)  slate on the card, white square in text
 *
 * Red never means a miss, so there is no red or orange square anywhere.
 */
export type ShareTone = "bullseye" | "close" | "miss";

export function shareTone(tier: AccuracyTier | string): ShareTone {
  if (tier === "expert") return "bullseye";
  if (tier === "nailed" || tier === "solid") return "close";
  return "miss";
}

/** Text export squares. There is no slate emoji, so a miss is white. */
export const SHARE_EMOJI: Record<ShareTone, string> = {
  bullseye: "🟨",
  close: "🟩",
  miss: "⬜",
};

/** Day-theme square colours (CSS custom properties from globals.css). */
export const SHARE_COLOR_DAY: Record<ShareTone, string> = {
  bullseye: "var(--sold)",
  close: "var(--hit)",
  miss: "var(--miss)",
};

/** Night-theme square colours (the daily). */
export const SHARE_COLOR_NIGHT: Record<ShareTone, string> = {
  bullseye: "var(--sold)",
  close: "var(--night-hit)",
  miss: "var(--night-miss)",
};

export function tierShareEmoji(tier: AccuracyTier | string): string {
  return SHARE_EMOJI[shareTone(tier)];
}

/**
 * The daily stores accuracy as an integer percentage (0..100). Map it back
 * to a tier with the same thresholds the game uses. (100 - a) / 100 keeps
 * the band edges exact: 98 is a bullseye, 85 is close, 84 is a miss.
 */
export function tierFromAccuracy(accuracy: number): AccuracyTier {
  return tierFromErrorPct(Math.max(0, 100 - accuracy) / 100);
}

export function accuracyShareTone(accuracy: number): ShareTone {
  return shareTone(tierFromAccuracy(accuracy));
}

export function accuracyShareEmoji(accuracy: number): string {
  return SHARE_EMOJI[accuracyShareTone(accuracy)];
}
