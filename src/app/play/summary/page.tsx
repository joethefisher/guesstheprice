"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Wordmark } from "@/components/Wordmark";
import { Icon } from "@/components/Icons";
import {
  formatPrice,
  formatDelta,
  tierEmoji,
  type RoundResult,
} from "@/lib/game";
import { events } from "@/lib/analytics";
import { ForSaleSign, HangingRider } from "@/components/brand/ForSaleSign";
import { FlapBoard, boardPrice } from "@/components/brand/FlapBoard";
import { HouseMark } from "@/components/brand/Logo";
import { TIER_RIDER } from "@/components/GameChips";
import { guessDelta } from "@/lib/delta";
import { shareTone, SHARE_COLOR_DAY } from "@/lib/share-grid";

function SummaryContent() {
  const router = useRouter();
  const [history, setHistory] = useState<RoundResult[]>([]);
  const [streak, setStreak] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const raw = localStorage.getItem("pricetag_last_game");
    if (!raw) { router.push("/"); return; }
    try {
      const parsed = JSON.parse(raw);
      setHistory(parsed.history ?? []);
      setStreak(parsed.streak ?? 0);
    } catch {
      router.push("/");
    }
  }, [router]);

  const totalScore = useMemo(
    () => history.reduce((sum, r) => sum + r.score, 0),
    [history]
  );

  const avgAccuracy = useMemo(() => {
    if (!history.length) return 0;
    const avg = history.reduce((s, r) => s + Math.max(0, (1 - r.errorPct) * 100), 0) / history.length;
    return Math.round(avg);
  }, [history]);

  const bestRound = useMemo(
    () => history.reduce<RoundResult | null>((best, r) => (!best || r.score > best.score ? r : best), null),
    [history]
  );

  const worstRound = useMemo(
    () => history.reduce<RoundResult | null>((worst, r) => (!worst || r.score < worst.score ? r : worst), null),
    [history]
  );

  const emojiGrid = useMemo(
    () => history.map((r) => tierEmoji(r.tier)).join(""),
    [history]
  );

  const shareText = useMemo(
    () =>
      `Guess the Price\n${emojiGrid}\n${avgAccuracy}% accurate · ${streak}-game streak\nguesstheprice.ai`,
    [emojiGrid, avgAccuracy, streak]
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shareText);
      setCopied(true);
      events.resultShared();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback for HTTP or permission denied
      try {
        const ta = document.createElement("textarea");
        ta.value = shareText;
        ta.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
        setCopied(true);
        events.resultShared();
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // Both methods failed — nothing to do
      }
    }
  }

  if (!history.length) return null;

  const shareRound = bestRound ?? history[history.length - 1];

  return (
    <div className="min-h-screen bg-sky pb-16">
      {/* Header */}
      <header className="mx-auto flex max-w-[1080px] items-center justify-between px-4 pt-4 md:px-10 md:pt-6">
        <Wordmark size={22} />
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-muted">
            {new Date().toLocaleDateString("en-US", { month: "long", day: "numeric" })}
          </span>
          <button className="btn-icon" aria-label="Close" onClick={() => router.push("/")}>
            <Icon.X size={18} />
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-[1080px] px-4 pt-6 md:px-10 md:pt-10">
        <div className="grid items-start gap-8 lg:grid-cols-[1fr_400px] lg:gap-12">
          {/* Left: score + stats + rounds */}
          <div className="min-w-0">
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
              <div className="text-sm font-semibold text-muted">{history.length} house{history.length !== 1 ? "s" : ""} scored</div>
              <h1 className="m-0 mt-1 flex flex-wrap items-baseline gap-x-3 text-[30px] font-extrabold leading-[34px] text-ink md:text-[44px] md:leading-[48px]">
                You scored
                <span className="num text-[64px] leading-[64px] md:text-[88px] md:leading-[88px]">{totalScore}</span>
              </h1>
            </motion.div>

            <div className="card mt-5 grid grid-cols-2 divide-x divide-rule">
              <div className="px-4 py-3">
                <div className="num text-[28px] leading-8 text-ink">{avgAccuracy}%</div>
                <div className="text-xs font-semibold text-muted">Average accuracy</div>
              </div>
              {bestRound && (
                <div className="min-w-0 px-4 py-3">
                  <div className="truncate text-[16px] font-extrabold leading-8 text-ink">{bestRound.listing.city}, {bestRound.listing.state}</div>
                  <div className="text-xs font-semibold text-muted">Best market, <span className="num text-[14px]">{formatDelta(bestRound.errorDollars)}</span> off</div>
                </div>
              )}
            </div>

            {/* Round cards */}
            <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
              {history.map((r, i) => {
                const isBest = r === bestRound;
                const isWorst = r === worstRound;
                const accuracy = Math.max(0, Math.round((1 - r.errorPct) * 100));
                const photo = r.listing.photos[0]?.url;
                return (
                  <div key={i} className="flyer relative">
                    {photo && (
                      <div className="h-20 bg-cover bg-center" style={{ backgroundImage: `url(${photo})`, borderRadius: 5 }} />
                    )}
                    <div className="px-1 pb-0.5 pt-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-muted">House {i + 1}</span>
                        <span className="h-3 w-3 rounded-[2px]" style={{ background: SHARE_COLOR_DAY[shareTone(r.tier)] }} aria-label={TIER_RIDER[r.tier]?.label} />
                      </div>
                      <div className="num text-[22px] leading-6 text-ink">{accuracy}%</div>
                      <div className="truncate text-xs font-medium text-muted">{r.listing.neighborhood ?? r.listing.city}</div>
                      <div className="num mt-0.5 text-[13px] text-muted">
                        {formatPrice(r.guess)} <span aria-hidden="true">→</span> <span className="text-ink">{formatPrice(r.actualPrice)}</span>
                      </div>
                    </div>
                    {(isBest || isWorst) && (
                      <div className={`absolute left-2 top-2 rounded-[3px] px-1.5 text-[11px] font-bold leading-[18px] text-white ${isBest ? "bg-hit" : "bg-miss"}`}>
                        {isBest ? "Best" : "Worst"}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Worst guess */}
            {worstRound && (
              <div className="card mt-6 flex items-center gap-4 px-4 py-4">
                {worstRound.listing.photos[0] && (
                  <div className="h-[64px] w-[64px] flex-shrink-0 rounded-[5px] bg-cover bg-center" style={{ backgroundImage: `url(${worstRound.listing.photos[0].url})` }} />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-muted">Worst guess</div>
                  <div className="text-[16px] font-extrabold leading-6 text-ink">
                    <span className="num text-[19px]">{formatPrice(worstRound.guess)}</span> for a <span className="num text-[19px]">{formatPrice(worstRound.actualPrice)}</span> home.
                  </div>
                  <div className="num text-[15px] text-miss">
                    {formatDelta(worstRound.errorDollars)} · {guessDelta(worstRound.guess, worstRound.actualPrice)}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <button onClick={() => router.push("/play")} className="btn btn-primary sm:flex-1">
                Play 5 more
              </button>
              <button onClick={() => router.push("/leaderboard")} className="btn btn-secondary sm:flex-1">
                Leaderboard
              </button>
              <button onClick={() => router.push("/")} className="btn btn-ghost">
                Back to home
              </button>
            </div>
          </div>

          {/* Right: the share card (4:5) */}
          <div className="flex flex-col gap-3">
            <ShareCard round={shareRound} history={history} />
            <div className="card px-4 py-3">
              {/* The copied text uses emoji squares; on screen the row is
                  drawn with the card's own squares so the two agree. */}
              <ShareSquares history={history} className="mb-2" size={20} />
              <div className="mb-3 text-sm font-semibold text-muted">
                <span className="num text-[16px]">{avgAccuracy}%</span> accurate · <span className="num text-[16px]">{streak}</span>-game streak
              </div>
              <button onClick={handleCopy} className="btn btn-ink w-full gap-2">
                <Icon.Share size={16} />
                {copied ? "Copied" : "Copy result"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * B3 share card, 4:5: sky with a lawn band, the flyer with the house, the
 * sign with SOLD slapped across it and the real price in the flaps, one
 * white rider ("You $412,000 · 11% under"), five round squares (yellow
 * bullseye, green close, slate way off), footer logo + guesstheprice.ai.
 */
function ShareCard({ round, history }: { round: RoundResult; history: RoundResult[] }) {
  const photo = round.listing.photos[0]?.url;
  return (
    <div className="relative overflow-hidden rounded-[10px] bg-sky shadow-noon" style={{ aspectRatio: "4 / 5", boxShadow: "inset 0 0 0 1px var(--rule), var(--shadow-noon)" }}>
      <div className="absolute inset-x-0 bottom-0 h-[16%]" style={{ background: "var(--lawn)" }} aria-hidden="true" />
      <div className="relative flex h-full flex-col items-center px-[6%] pt-[5%]">
        <div className="flyer w-[78%]">
          {photo && <div className="w-full bg-cover bg-center" style={{ aspectRatio: "16 / 10", backgroundImage: `url(${photo})`, borderRadius: 5 }} />}
          <div className="truncate px-1 pt-1 text-[12px] font-extrabold text-ink">{round.listing.city}, {round.listing.state}</div>
        </div>
        <ForSaleSign
          compact
          sold="on"
          flapSize="md"
          className="mt-2 w-[82%]"
          board={<FlapBoard text={boardPrice(round.actualPrice)} size="md" label={`Listed at ${formatPrice(round.actualPrice)}`} />}
          riders={
            <HangingRider>
              <span className="whitespace-nowrap text-[12px] font-semibold text-muted">
                You <span className="num text-[16px] text-ink">{formatPrice(round.guess)}</span> · <span className="num text-[16px]" style={{ color: (TIER_RIDER[round.tier]?.tone ?? "miss") === "miss" ? "var(--miss)" : "var(--hit)" }}>{guessDelta(round.guess, round.actualPrice)}</span>
              </span>
            </HangingRider>
          }
        />
        <ShareSquares history={history} className="mt-2" size={16} />
        <div className="absolute inset-x-0 bottom-[3%] flex items-center justify-center gap-2">
          <HouseMark size={26} />
          <span className="text-[13px] font-semibold text-ink">guesstheprice.ai</span>
        </div>
      </div>
    </div>
  );
}

/** Round squares in the share-grid colours: yellow bullseye, green close,
 *  slate miss. Used on the card and under it. */
function ShareSquares({ history, size, className = "" }: { history: RoundResult[]; size: number; className?: string }) {
  return (
    <div className={`flex gap-1.5 ${className}`} role="img" aria-label={`Round results: ${history.map((r) => TIER_RIDER[r.tier]?.label ?? "Way off").join(", ")}`}>
      {history.map((r, i) => (
        <span
          key={i}
          className="block flex-none rounded-[3px]"
          style={{ width: size, height: size, background: SHARE_COLOR_DAY[shareTone(r.tier)] }}
        />
      ))}
    </div>
  );
}

export default function SummaryPage() {
  return <SummaryContent />;
}
