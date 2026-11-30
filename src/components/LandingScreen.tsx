"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { motion } from "framer-motion";
import { Logo } from "./brand/Logo";
import { useHomeDemo, HomeSign, type DemoHouse } from "./brand/HomeSignDemo";
import { TodayButton } from "./brand/TodayButton";
import { useMediaQuery } from "./brand/useMediaQuery";
import { UserMenu } from "./UserMenu";
import { loadStorage, getTodayET, getDailyNumber } from "@/lib/daily/service";
import type { RecentStats } from "@/app/page";

const FALLBACK_HERO_URL =
  "https://images.unsplash.com/photo-1613977257363-707ba9348227?w=2400&q=85";

const SPARK_W = 120;
const SPARK_H = 28;

/**
 * Project an array of 7 daily accuracies (0..1, null for empty days) to an
 * SVG polyline points string spanning a 120×28 viewBox. Empty days hold the
 * previous point's value so the line doesn't dive to zero on a quiet day.
 */
function buildSparkline(series: RecentStats["last7Days"]): { line: string; tail: string } | null {
  const valid = series.some((d) => d.accuracy != null);
  if (!valid) return null;
  let last = 0.5;
  const xs = series.map((_, i) => (i / (series.length - 1)) * SPARK_W);
  const ys = series.map((d) => {
    if (d.accuracy != null) last = d.accuracy;
    return SPARK_H - last * SPARK_H;
  });
  const line = xs.map((x, i) => `${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
  const tail = xs.slice(-3).map((x, i) => `${x.toFixed(1)},${ys[ys.length - 3 + i].toFixed(1)}`).join(" ");
  return { line, tail };
}

interface HeroLocation {
  neighborhood: string | null;
  city: string;
  state: string;
}

interface TopScorer {
  username: string;
  score: number;
}

interface Props {
  heroPhotoUrl: string | null;
  heroLocation: HeroLocation | null;
  topScorer: TopScorer | null;
  recentStats: RecentStats;
  /** Recent daily houses for the demo reveal (may be empty). */
  revealDemo?: DemoHouse[];
  /** Today's daily number, shown on the TODAY'S HOUSE button. */
  dailyNumber?: number | null;
  onPlay: () => void;
  onDaily: () => void;
  onLeaderboard: () => void;
  onSaved: () => void;
}

/**
 * Home (B3): the sidewalk. Logo, headline, the two doors (PLAY 5 HOUSES and
 * the night-coloured TODAY'S HOUSE), and a flyer with the sign on its full
 * white post standing in a lawn band. The sign performs the reveal.
 */
export function LandingScreen({ heroPhotoUrl, heroLocation, topScorer, recentStats, revealDemo = [], dailyNumber: serverDailyNumber = null, onPlay, onDaily, onLeaderboard, onSaved }: Props) {
  const demo = useHomeDemo(revealDemo);
  const desktop = useMediaQuery("(min-width: 1024px)");
  const photoUrl = demo.house?.photoUrl ?? heroPhotoUrl ?? FALLBACK_HERO_URL;
  const place = demo.house ?? heroLocation;
  const locationLabel = place
    ? [place.neighborhood, place.city, place.state].filter(Boolean).join(", ")
    : "Malibu, CA";
  // The flyer strip carries "City, ST" only; the neighbourhood is in the alt.
  const townLabel = place ? `${place.city}, ${place.state}` : "Malibu, CA";

  const accuracyPct = recentStats.recentAccuracy != null
    ? Math.round(recentStats.recentAccuracy * 100)
    : null;
  const spark = buildSparkline(recentStats.last7Days);

  // Streak on the TODAY'S HOUSE button once today's daily is played.
  const [streak, setStreak] = useState<number | null>(null);
  // The server sends today's number (ISR, so it can lag midnight by a
  // minute); the client corrects it on mount.
  const [dailyNumber, setDailyNumber] = useState<number | null>(serverDailyNumber);
  useEffect(() => {
    setDailyNumber(getDailyNumber());
    try {
      const s = loadStorage();
      if (s.lastPlayedDateET === getTodayET()) setStreak(s.currentStreak);
    } catch { /* storage unavailable */ }
  }, []);

  return (
    <div className="relative w-full bg-sky">
      {/* Top nav */}
      <header className="relative z-20 mx-auto flex max-w-[1240px] items-center justify-between px-4 pt-4 md:px-10 md:pt-6">
        <Link href="/" aria-label="Guess the Price home" className="block">
          <Logo width={96} priority className="md:hidden" />
          <Logo width={188} priority className="hidden md:block" />
        </Link>
        <nav className="flex items-center gap-1 md:gap-2">
          <button className="btn btn-ghost text-sm" onClick={onDaily}>
            Daily
          </button>
          <button className="hidden md:inline-flex btn btn-ghost text-sm" onClick={onLeaderboard}>
            Leaderboard
          </button>
          <button className="hidden md:inline-flex btn btn-ghost text-sm" onClick={onSaved}>
            Saved
          </button>
          <UserMenu />
        </nav>
      </header>

      <section className="relative mx-auto grid max-w-[1240px] gap-6 px-4 pt-4 md:px-10 md:pt-6 lg:grid-cols-[0.9fr_1.1fr] lg:gap-14">
        {/* Left: headline + doors */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
          className="flex flex-col lg:pt-10"
        >
          <h1 className="m-0 text-[30px] font-extrabold leading-[34px] tracking-[-0.01em] text-ink lg:max-w-[14ch] lg:text-[56px] lg:leading-[60px]">
            Think you know what houses cost?
          </h1>
          <p className="mb-0 mt-3 max-w-[36ch] text-[16px] font-medium leading-6 text-muted lg:mt-5 lg:text-[18px] lg:leading-7">
            Real homes. Real prices. How close can you get?
          </p>
          {/* One row on every width. Below sm the buttons size to their
              words (15px, 12px padding) so both fit a 360px screen. */}
          <div className="mt-5 flex gap-2 sm:gap-4 lg:mt-8">
            <button onClick={onPlay} className="btn btn-primary flex-auto max-sm:px-3 max-sm:text-[15px] max-[374px]:text-[14px] lg:flex-none lg:px-8">
              Play 5 houses
            </button>
            <TodayButton onClick={onDaily} streak={streak} dailyNumber={dailyNumber} className="flex-auto max-sm:gap-2 max-sm:px-3 max-sm:text-[15px] max-[374px]:text-[14px] lg:flex-none lg:px-8" />
          </div>

          {/* Board: today around the world (desktop shows it here; phones below the lawn) */}
          <StatsBoard
            className="mt-10 hidden lg:block"
            accuracyPct={accuracyPct}
            spark={spark}
            recentCount={recentStats.recentCount}
            topScorer={topScorer}
            onLeaderboard={onLeaderboard}
          />
        </motion.div>

        {/* Right: the flyer and the sign on its post */}
        <div className="relative flex flex-col">
          <div className="flyer relative z-0">
            <div className="relative w-full overflow-hidden" style={{ aspectRatio: "3 / 2", borderRadius: 5, background: "#C9D8E4" }}>
              <Image
                key={photoUrl}
                src={photoUrl}
                alt={`A house in ${locationLabel}`}
                fill
                priority
                // Vercel's image CDN serves a per-width WebP from the edge.
                sizes="(min-width: 1024px) 680px, 100vw"
                quality={80}
                className="object-cover object-center"
              />
            </div>
            <div className="flex h-[36px] items-center justify-between px-[6px] pt-[6px]">
              <span className="truncate text-[15px] font-extrabold text-ink">{townLabel}</span>
              <span className="hidden flex-none text-xs font-semibold text-muted sm:inline">{demo.house ? "Recent daily" : "Listed now"}</span>
            </div>
          </div>
          <div className="relative z-10 mt-3 flex justify-center lg:justify-start lg:pl-6">
            <HomeSign demo={demo} postHeight={36} large={desktop} className="w-full max-w-[380px] lg:max-w-[500px]" />
          </div>
        </div>
      </section>

      {/* Lawn band */}
      <div className="relative z-0 -mt-4 h-[44px] w-full" style={{ background: "var(--lawn)" }} aria-hidden="true" />

      <div className="mx-auto max-w-[1240px] px-4 pb-4 pt-6 md:px-10 lg:hidden">
        <StatsBoard
          accuracyPct={accuracyPct}
          spark={spark}
          recentCount={recentStats.recentCount}
          topScorer={topScorer}
          onLeaderboard={onLeaderboard}
        />
      </div>
    </div>
  );
}

function StatsBoard({
  accuracyPct,
  spark,
  recentCount,
  topScorer,
  onLeaderboard,
  className = "",
}: {
  accuracyPct: number | null;
  spark: { line: string; tail: string } | null;
  recentCount: number;
  topScorer: TopScorer | null;
  onLeaderboard: () => void;
  className?: string;
}) {
  return (
    <div className={`card divide-y divide-rule ${className}`}>
      <div className="flex items-center justify-between gap-4 px-4 py-3">
        <div>
          <div className="text-[15px] font-bold text-ink">Last 24 hours</div>
          <div className="text-xs font-semibold text-muted">Average accuracy, all players</div>
        </div>
        <div className="flex items-center gap-3">
          {spark && (
            <svg aria-hidden="true" width={SPARK_W * 0.7} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} fill="none">
              <polyline points={spark.line} stroke="var(--hairline)" strokeWidth="2" fill="none" strokeLinejoin="round" strokeLinecap="round" />
              <polyline points={spark.tail} stroke="var(--ink)" strokeWidth="2.5" fill="none" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
          )}
          <span className="num text-[26px] leading-7 text-ink">{accuracyPct != null ? `${accuracyPct}%` : "–"}</span>
        </div>
      </div>
      <button onClick={onLeaderboard} className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left hover:bg-sky/50">
        <div>
          <div className="text-[15px] font-bold text-ink">Top scorer</div>
          <div className="text-xs font-semibold text-muted">{topScorer ? `@${topScorer.username}` : recentCount === 0 ? "Be the first today" : "See the leaderboard"}</div>
        </div>
        {topScorer && <span className="num text-[26px] leading-7 text-ink">{topScorer.score.toLocaleString()}</span>}
      </button>
    </div>
  );
}
