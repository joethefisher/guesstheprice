"use client";

import { motion } from "framer-motion";
import { HangingRider } from "./brand/ForSaleSign";
import { TIER_RIDER } from "./GameChips";
import { formatPrice } from "@/lib/game";
import { guessDelta } from "@/lib/delta";
import type { RevealPlan } from "./brand/revealTimeline";

interface Props {
  /** actualPrice and tier are absent while the guess is still being scored. */
  result: { guess: number; actualPrice?: number; tier?: string };
  /** Beat clock (ms), Infinity when skipped / reduced motion. */
  t: number;
  /** null while scoring: only the "You" rider hangs, nothing else moves. */
  plan: RevealPlan | null;
  night?: boolean;
}

/**
 * The riders that hang under the sign during a reveal: your guess (drops at
 * 0ms; the "11% under" line flips in when the leading digit lands), then the
 * tier rider (green close, slate way off, yellow bullseye).
 *
 * With no plan yet (the score is in flight) it renders the "You" rider
 * alone, so it can drop on tap; the same element carries on into the reveal.
 */
export function RevealRiders({ result, t, plan, night = false }: Props) {
  const instant = t === Number.POSITIVE_INFINITY;
  const tier = TIER_RIDER[result.tier ?? "off"] ?? TIER_RIDER.off;
  const close = tier.tone !== "miss";
  const scored = !!plan && result.actualPrice != null;
  const showDelta = scored && t >= plan.resultFlip;
  const showTier = scored && t >= plan.tierDrop;
  const deltaColor = night
    ? close ? "var(--night-hit)" : "var(--night-miss)"
    : close ? "var(--hit)" : "var(--miss)";

  return (
    <>
      <HangingRider tone={night ? "night" : "white"} dropDelay={instant ? null : 0} testId="guess-rider">
        <div className="flex items-baseline justify-center gap-2">
          <span className={`text-xs font-semibold ${night ? "text-night-muted" : "text-muted"}`}>You</span>
          <span className="num text-[22px] leading-7">{formatPrice(result.guess)}</span>
        </div>
        <div className="h-[22px] overflow-hidden" style={{ perspective: 200 }}>
          {showDelta && (
            <motion.div
              initial={instant ? false : { rotateX: -90, opacity: 0 }}
              animate={{ rotateX: 0, opacity: 1 }}
              transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
              className="num text-[19px] leading-[22px]"
              style={{ color: deltaColor, transformOrigin: "50% 0%" }}
            >
              {guessDelta(result.guess, result.actualPrice ?? 0)}
            </motion.div>
          )}
        </div>
      </HangingRider>
      {showTier && (
        <HangingRider tone={tier.tone} dropDelay={instant ? null : 0} testId="tier-rider">
          <span className="block text-[18px] font-black uppercase leading-6 tracking-[0.03em]">{tier.label}</span>
        </HangingRider>
      )}
    </>
  );
}
