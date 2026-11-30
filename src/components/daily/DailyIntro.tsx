"use client";

import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Logo } from "@/components/brand/Logo";
import { ForSaleSign } from "@/components/brand/ForSaleSign";
import { FlapBoard } from "@/components/brand/FlapBoard";
import { StringLights, type BulbState } from "@/components/brand/Bulbs";
import { DarkIconButton, NextDailyCountdown } from "./DailyShared";
import { Icon } from "@/components/Icons";
import { loadStorage } from "@/lib/daily/service";
import { useMediaQuery } from "@/components/brand/useMediaQuery";
import { useHeroFlapSize } from "@/components/brand/useHeroFlapSize";

interface Props {
  dailyNumber: number;
  dateET: string;
  currentStreak: number;
  streakBroken: boolean;
  onBegin: () => void;
  onExit: () => void;
}

function formatDateLabel(dateET: string): string {
  if (!dateET) return "";
  const d = new Date(dateET + "T12:00:00Z");
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

/** Last 14 days for the string lights: lit if played, unlit if missed. */
export function useLast14(): boolean[] {
  const [days, setDays] = useState<boolean[]>(() => Array(14).fill(false));
  useEffect(() => {
    try {
      const h = loadStorage().history ?? [];
      const last = h.slice(-14).map((v) => v != null);
      setDays([...Array(Math.max(0, 14 - last.length)).fill(false), ...last]);
    } catch { /* storage unavailable */ }
  }, []);
  return days;
}

/**
 * Daily intro (B3 Night): the one dark room. String lights across the top
 * (one bulb per day of your last 14), the logo, "One house. One guess.", the
 * FOR SALE sign on its post in the night lawn with its bulbs on, the cream
 * OPEN TODAY'S HOUSE button and a flap clock counting to the next house.
 */
export function DailyIntro({
  dailyNumber,
  dateET,
  currentStreak,
  streakBroken,
  onBegin,
  onExit,
}: Props) {
  const days = useLast14();
  const reduced = useReducedMotion();
  const desktop = useMediaQuery("(min-width: 1024px)");
  const flapSize = useHeroFlapSize();
  // One clockwise chase when the daily page loads, then the bulbs stay on.
  const [bulbs, setBulbs] = useState<BulbState>(reduced ? "on" : "chase");
  useEffect(() => {
    if (reduced) return;
    const id = window.setTimeout(() => setBulbs("on"), 1200);
    return () => window.clearTimeout(id);
  }, [reduced]);

  return (
    <div className="night relative flex h-full w-full flex-col overflow-y-auto" style={{ background: "var(--night)", color: "var(--night-ink)" }}>
      <div className="mx-auto flex w-full max-w-[1080px] flex-1 flex-col px-4 md:px-10">
        {/* String lights */}
        <div className="pt-3">
          <StringLights days={days} chase={!reduced} />
        </div>

        {/* Header */}
        <header className="mt-2 flex items-start justify-between gap-2">
          <Logo width={112} priority />
          <div className="flex items-center gap-3">
            {currentStreak > 0 && (
              <span className="flex items-center gap-1.5 rounded-[3px] px-2 py-1" style={{ background: "var(--night-surface)" }}>
                <Icon.Flame size={13} />
                <span className="num text-[17px] leading-5">{currentStreak}</span>
                <span className="text-xs font-semibold text-night-muted">day streak</span>
              </span>
            )}
            <DarkIconButton onClick={onExit} />
          </div>
        </header>

        {/* Phones: words at the top, the sign bottom-aligned so its post
            always meets the lawn. Desktop: words and sign share one centre
            line, and the sign stands on a tall post that runs down to the
            lawn (clipped at the lawn line). */}
        <div className="mt-4 flex flex-1 flex-col justify-between gap-6 lg:grid lg:grid-cols-[1fr_1fr] lg:items-center lg:gap-14 lg:overflow-hidden lg:pb-16">
          {/* Words */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
            className="text-center lg:text-left"
          >
            <h1 className="m-0 text-[34px] font-extrabold leading-[38px] tracking-[-0.01em] text-night-ink lg:text-[56px] lg:leading-[60px]">
              One house.<br />One guess.
            </h1>
            <p className="mx-auto mb-0 mt-3 max-w-[34ch] text-[16px] font-medium leading-6 text-night-muted lg:mx-0">
              Daily <span className="num text-[19px] text-night-ink">{dailyNumber}</span>
              {dateET ? `, ${formatDateLabel(dateET)}` : ""}. Everyone gets the same house.
            </p>
            {streakBroken && (
              <p className="mx-auto mb-0 mt-2 max-w-[34ch] text-sm font-semibold text-night-muted lg:mx-0">
                Streak reset. You missed a day.
              </p>
            )}

            <div className="mt-6 hidden lg:block">
              <button className="btn btn-night-primary px-8" onClick={onBegin}>
                Open today&apos;s house
              </button>
              <Countdown className="mt-6" />
            </div>
          </motion.div>

          {/* The sign, lights on */}
          <div className="flex flex-col items-center">
            <ForSaleSign
              night
              mount="post"
              postHeight={desktop ? 0 : 40}
              postFill={desktop}
              large={desktop}
              flapSize={flapSize}
              bulbs={bulbs}
              bulbStepMs={30}
              className="w-full max-w-[360px] lg:max-w-[480px]"
              board={<FlapBoard text="$???,???" size={flapSize} label="Today's price, hidden" />}
            />
          </div>
        </div>
      </div>

      {/* Night lawn, full width; the post stands in it */}
      <div className="-mt-3 h-[36px] w-full flex-none lg:h-[56px]" style={{ background: "var(--night-lawn)" }} aria-hidden="true" />

      <div className="mx-auto w-full max-w-[1080px] px-4 md:px-10">
        <div className="flex flex-col items-center gap-5 py-6 lg:hidden">
          <button className="btn btn-night-primary w-full max-w-[360px]" onClick={onBegin}>
            Open today&apos;s house
          </button>
          <Countdown />
        </div>
      </div>
    </div>
  );
}

function Countdown({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center justify-center gap-3 lg:justify-start ${className}`}>
      <span className="text-sm font-semibold text-night-muted">Next house in</span>
      <NextDailyCountdown flap flapSize="md" />
    </div>
  );
}
