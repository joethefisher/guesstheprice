"use client";

import { useEffect } from "react";
import { motion } from "framer-motion";
import { Icon } from "@/components/Icons";
import { Wordmark } from "@/components/Wordmark";
import { ForSaleSign } from "@/components/brand/ForSaleSign";
import { FlapBoard, boardPrice } from "@/components/brand/FlapBoard";
import type { BulbState } from "@/components/brand/Bulbs";
import { planReveal, useRevealClock, boardAt, digitCount } from "@/components/brand/revealTimeline";
import { useMediaQuery } from "@/components/brand/useMediaQuery";
import { useHeroFlapSize } from "@/components/brand/useHeroFlapSize";
import { RevealRiders } from "@/components/RevealRiders";
import { tierFromErrorPct } from "@/lib/scoring";
import { GhostButton, DarkIconButton } from "./DailyShared";
import { useSavedHomes } from "@/lib/saved-homes-client";
import { events } from "@/lib/analytics";
import type { DailyResult } from "@/lib/daily/service";
import type { ListingPublic, AccuracyTier } from "@/lib/game";

function tierFromAccuracy(accuracy: number): AccuracyTier {
  if (accuracy >= 95) return "expert";
  if (accuracy >= 90) return "nailed";
  if (accuracy >= 80) return "solid";
  if (accuracy >= 70) return "ballpark";
  if (accuracy >= 60) return "off";
  return "yikes";
}

interface Props {
  result: DailyResult;
  listing: ListingPublic;
  dailyNumber: number;
  newStreak: number;
  onShare: () => void;
  onContinue: () => void;
  onPractice: () => void;
  onExit: () => void;
}

function formatPrice(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

function formatDiff(diff: number): string {
  const sign = diff >= 0 ? "+" : "−";
  const abs = Math.abs(diff);
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${sign}$${Math.round(abs / 1_000)}K`;
  return `${sign}$${abs}`;
}

function reactionHeadline(guess: number, actual: number, accuracy: number): string {
  const diff = guess - actual;
  if (accuracy >= 95) return "Practically perfect.";
  if (diff > 0) return `You over-guessed by ${formatDiff(Math.abs(diff)).replace(/^\+/, "")}.`;
  return `You under-guessed by ${formatDiff(Math.abs(diff)).replace(/^\+/, "")}.`;
}

export function DailyReveal({
  result,
  listing,
  dailyNumber,
  newStreak,
  onShare,
  onContinue,
  onPractice,
  onExit,
}: Props) {
  const desktop = useMediaQuery("(min-width: 1024px)");
  const flapSize = useHeroFlapSize();
  const { homes: savedHomes, add: addSavedHome, remove: removeSavedHome } = useSavedHomes();
  const isAlreadySaved = savedHomes.some((s) => s.listingId === listing.id);

  // On mount: if this listing was saved pre-reveal (score fields null) upgrade
  // it with the now-known guess/accuracy/tier. The hook's `add` is idempotent
  // on listingId — re-adding replaces the entry; for signed-in users the
  // server upsert preserves the row id.
  useEffect(() => {
    const existing = savedHomes.find((s) => s.listingId === listing.id);
    if (!existing || existing.actualPrice !== null) return;
    addSavedHome({
      ...existing,
      guess: result.guess,
      actualPrice: result.actual,
      tier: tierFromAccuracy(result.accuracy),
      accuracy: result.accuracy,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing.id, result.guess, result.actual, result.accuracy, savedHomes.length]);

  function handleSaveToggle() {
    if (isAlreadySaved) {
      removeSavedHome(listing.id);
      return;
    }
    addSavedHome({
      listingId: listing.id,
      neighborhood: listing.neighborhood,
      city: listing.city,
      state: listing.state,
      photoUrl: listing.photos[0]?.url ?? "",
      guess: result.guess,
      actualPrice: result.actual,
      tier: tierFromAccuracy(result.accuracy),
      accuracy: result.accuracy,
      savedAt: Date.now(),
    });
    events.homeSaved({ source: "daily" });
  }

  // ── B3 night reveal: SOLD slaps across the lit sign; the bulbs go dark
  // and one lit bulb runs round the edge, speeding up as each digit lands;
  // all dark during the hold; every bulb on in one frame when the leading
  // digit lands. A bullseye adds two flashes and a chase.
  const targetText = boardPrice(result.actual);
  const plan = planReveal(digitCount(targetText), false);
  const { t, skip } = useRevealClock(true, plan, result.submittedAt);
  const board = t >= 0 ? boardAt(t, plan, boardPrice(result.guess), targetText) : { text: boardPrice(result.guess), spin: [] as boolean[] };
  const isBullseye = result.pctOff <= 0.02;
  const settled = plan.settle.filter((x) => t >= x).length;
  const runSteps = [110, 90, 70, 55, 40];
  let bulbs: BulbState = "on";
  let bulbStep = 30;
  if (t !== Number.POSITIVE_INFINITY && t >= 0) {
    if (t < plan.slapLand) bulbs = "on";
    else if (t < plan.settle[plan.settle.length - 1] + 1) { bulbs = "run"; bulbStep = runSteps[Math.min(settled, runSteps.length - 1)]; }
    else if (t < plan.lead) bulbs = "off";
    else if (isBullseye && t < plan.bulbFlashEnd) bulbs = "flash";
    else if (isBullseye && t < plan.bulbChaseEnd) { bulbs = "chase"; bulbStep = 150; }
    else bulbs = "on";
  }
  const tier = tierFromErrorPct(result.pctOff);
  const wayOff = tier === "off" || tier === "yikes";
  const showPanel = t >= plan.nextIn;

  return (
    <div className="night relative h-full w-full overflow-y-auto" style={{ background: "var(--night)", color: "var(--night-ink)" }} onClick={t < plan.end ? skip : undefined}>
      <div className="mx-auto flex min-h-full max-w-[1080px] flex-col px-4 pb-8 md:px-10">
        <header className="flex items-center justify-between gap-2 pt-3">
          <div className="flex items-center gap-2">
            <Wordmark variant="mark" />
            <span className="text-sm font-bold text-night-ink">The reveal</span>
            <span className="num text-[17px] text-night-muted">Daily {dailyNumber}</span>
          </div>
          <DarkIconButton onClick={onExit} label="Back to home" />
        </header>

        <div className="mt-4 grid items-start gap-6 lg:grid-cols-[1fr_1fr] lg:gap-12">
          <div className="flex flex-col items-center">
            <ForSaleSign
              night
              className="w-full max-w-[400px] lg:max-w-[520px]"
              large={desktop}
              flapSize={flapSize}
              bulbs={bulbs}
              bulbStepMs={bulbStep}
              sold={t === Number.POSITIVE_INFINITY ? "on" : "slap"}
              soldDelay={plan.slapStart / 1000}
              soldAngle={wayOff ? -11 : -9}
              joltKey={t === Number.POSITIVE_INFINITY ? 0 : 1}
              joltDelay={plan.slapLand / 1000}
              board={<FlapBoard text={board.text} spin={board.spin} size={flapSize} label={`Listed at ${formatPrice(result.actual)}`} />}
              riders={
                <RevealRiders
                  night
                  t={t}
                  plan={plan}
                  result={{ guess: result.guess, actualPrice: result.actual, tier }}
                />
              }
            />
          </div>

          <motion.div
            initial={false}
            animate={showPanel ? { opacity: 1, y: 0 } : { opacity: 0, y: 16 }}
            transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
            style={{ pointerEvents: showPanel ? "auto" : "none" }}
            onClick={(e) => e.stopPropagation()}
            className="flex flex-col"
          >
            <h2 className="m-0 text-[24px] font-extrabold leading-[30px] text-night-ink">
              {reactionHeadline(result.guess, result.actual, result.accuracy)}
            </h2>

            <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-[10px] sm:grid-cols-4" style={{ background: "var(--night-hairline)" }}>
              {[
                { label: "Accuracy", value: `${result.accuracy}%` },
                { label: "Score today", value: `+${result.accuracy}` },
                { label: "Day streak", value: String(newStreak) },
                { label: "Off by", value: formatDiff(result.guess - result.actual) },
              ].map((m) => (
                <div key={m.label} className="px-3 py-4 text-center" style={{ background: "var(--night-surface)" }}>
                  <div className="num text-[26px] leading-7 text-night-ink">{m.value}</div>
                  <div className="mt-1 text-xs font-semibold text-night-muted">{m.label}</div>
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              <button className="btn btn-night-primary flex-1" onClick={onShare}>
                <Icon.Share size={16} /> Share my result
              </button>
              <GhostButton onClick={onContinue} style={{ flex: 1 }}>
                See full stats
              </GhostButton>
            </div>
            <div className="mt-2 flex justify-center gap-2 sm:justify-start">
              <button
                onClick={handleSaveToggle}
                className="flex min-h-[44px] items-center gap-2 rounded-[10px] px-3 text-sm font-bold text-night-ink"
                aria-label={isAlreadySaved ? "Remove saved home" : "Save this home"}
              >
                <Icon.Heart size={14} filled={isAlreadySaved} />
                {isAlreadySaved ? "Saved" : "Save this home"}
              </button>
              <button onClick={onPractice} className="min-h-[44px] rounded-[10px] px-3 text-sm font-bold text-night-ink">
                Practice rounds →
              </button>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
