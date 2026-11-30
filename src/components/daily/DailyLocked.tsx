"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Logo } from "@/components/brand/Logo";
import { ForSaleSign, HangingRider } from "@/components/brand/ForSaleSign";
import { FlapBoard, boardPrice } from "@/components/brand/FlapBoard";
import { StringLights } from "@/components/brand/Bulbs";
import { guessDelta } from "@/lib/delta";
import { Icon } from "@/components/Icons";
import { useLast14 } from "./DailyIntro";
import { useMediaQuery } from "@/components/brand/useMediaQuery";
import {
  NextDailyCountdown,
  DarkIconButton,
  GhostButton,
} from "./DailyShared";
import { MapExpandedModal } from "./map/MapExpandedModal";
import { NotifyMeControl } from "./NotifyMeControl";
import type { DailyResult, DailyStorage } from "@/lib/daily/service";
import type { ListingPublic } from "@/lib/game";

interface Props {
  result: DailyResult | null;
  storage: DailyStorage;
  dailyNumber: number;
  listing: ListingPublic | null;
  onPractice: () => void;
  onStats: () => void;
  onExit: () => void;
}

const fadeUpVariant = {
  hidden: { opacity: 0, y: 16 },
  show: (i: number) => ({
    opacity: 1, y: 0,
    transition: { duration: 0.45, delay: i * 0.1, ease: [0.22, 1, 0.36, 1] },
  }),
};

export function DailyLocked({
  result,
  storage,
  dailyNumber,
  listing,
  onPractice,
  onStats,
  onExit,
}: Props) {
  // Prefer the live listing's R2-mirrored URL; fall back to stored source URL
  const photoUrl = listing?.photos?.[0]?.url || result?.photoUrl || null;
  const [mapOpen, setMapOpen] = useState(false);
  const canShowMap = !!(listing?.map && result);

  const days = useLast14();
  const flapSize = useMediaQuery("(max-width: 374px)") ? "lg" : "xl";

  return (
    <div className="night relative h-full w-full overflow-y-auto" style={{ background: "var(--night)", color: "var(--night-ink)" }}>
      <div className="mx-auto flex min-h-full max-w-[1080px] flex-col px-4 pb-8 md:px-10">
        <div className="pt-3">
          <StringLights days={days} />
        </div>
        <header className="mt-2 flex items-start justify-between gap-2">
          <Logo width={112} />
          <DarkIconButton onClick={onExit} />
        </header>

        <div className="mt-4 grid items-start gap-8 lg:grid-cols-2 lg:gap-14">
          {/* Message */}
          <motion.div custom={0} variants={fadeUpVariant} initial="hidden" animate="show">
            <div className="mb-3 inline-flex items-center gap-2 rounded-[3px] px-2.5 py-1 text-sm font-bold" style={{ background: "var(--night-surface)", color: "var(--night-hit)" }}>
              <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12l4 4 10-10" />
              </svg>
              Done for today
            </div>
            <h1 className="m-0 text-[34px] font-extrabold leading-[38px] text-night-ink lg:text-[56px] lg:leading-[60px]">
              See you tomorrow.
            </h1>
            <p className="mb-6 mt-3 max-w-[40ch] text-[16px] font-medium leading-6 text-night-muted">
              You played today&apos;s house. The next one drops at midnight Eastern, the same moment for everyone.
            </p>

            <div className="mb-5 flex flex-col gap-4 rounded-[10px] p-4 sm:flex-row sm:items-center sm:justify-between" style={{ background: "var(--night-surface)" }}>
              <div>
                <div className="mb-2 text-sm font-semibold text-night-muted">Next house in</div>
                <NextDailyCountdown flap flapSize="md" />
              </div>
              <NotifyMeControl source="daily-locked" />
            </div>

            <div className="flex flex-col gap-3 sm:flex-row">
              <button className="btn btn-night-primary w-full sm:w-auto" onClick={onPractice}>
                Play practice rounds
              </button>
              <GhostButton onClick={onStats}>See your stats</GhostButton>
            </div>
          </motion.div>

          {/* Today's sign: SOLD, the real price, your rider */}
          <motion.div custom={1} variants={fadeUpVariant} initial="hidden" animate="show" className="flex flex-col items-center">
            {photoUrl && (
              <div className="flyer w-full max-w-[460px]" style={{ boxShadow: "none" }}>
                <div className="relative w-full overflow-hidden" style={{ aspectRatio: "3 / 2", borderRadius: 5 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photoUrl} alt="" className="absolute inset-0 h-full w-full object-cover object-center" />
                </div>
                <div className="flex h-[36px] items-center justify-between gap-2 px-[6px] pt-[6px] text-ink">
                  <span className="truncate text-[15px] font-extrabold">{result ? result.streetAddress : listing?.city}</span>
                  <span className="num flex-none text-[17px] text-muted">Daily {dailyNumber}</span>
                </div>
              </div>
            )}
            {result ? (
              <ForSaleSign
                night
                bulbs="on"
                sold="on"
                flapSize={flapSize}
                className="mt-4 w-full max-w-[400px]"
                board={<FlapBoard text={boardPrice(result.actual)} size={flapSize} label={`Listed at ${boardPrice(result.actual)}`} />}
                riders={
                  <HangingRider tone="night">
                    <div className="flex items-baseline justify-center gap-2">
                      <span className="text-xs font-semibold text-night-muted">You</span>
                      <span className="num text-[22px] leading-7">{boardPrice(result.guess)}</span>
                    </div>
                    <div className="num text-[19px] leading-[22px]" style={{ color: result.accuracy >= 85 ? "var(--night-hit)" : "var(--night-miss)" }}>
                      {guessDelta(result.guess, result.actual)} · {result.accuracy}%
                    </div>
                  </HangingRider>
                }
              />
            ) : (
              <div className="mt-4 rounded-[10px] p-4 text-sm text-night-muted" style={{ background: "var(--night-surface)" }}>
                Result details unavailable
              </div>
            )}

            {storage.currentStreak > 0 && (
              <div className="mt-5 flex items-center gap-2 rounded-[3px] px-3 py-1.5 text-sm font-bold" style={{ background: "var(--night-surface)" }}>
                <Icon.Flame size={14} />
                <span className="num text-[18px]">{storage.currentStreak}</span> day streak
                {storage.bestStreak > storage.currentStreak && (
                  <span className="font-semibold text-night-muted">· best <span className="num text-[16px]">{storage.bestStreak}</span></span>
                )}
              </div>
            )}

            {canShowMap && (
              <button
                onClick={() => setMapOpen(true)}
                className="btn mt-4 w-full max-w-[400px] justify-between"
                style={{ background: "var(--night-surface)", color: "var(--night-ink)" }}
              >
                <span className="flex items-center gap-2">
                  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                    <circle cx="12" cy="10" r="3" />
                  </svg>
                  Map of today&apos;s house
                </span>
                <span aria-hidden="true">↗</span>
              </button>
            )}
          </motion.div>
        </div>
      </div>

      {/* Map modal — revealed mode */}
      {mapOpen && canShowMap && listing && result && listing.map && (
        <MapExpandedModal
          listingId={listing.id}
          city={listing.city}
          state={listing.state}
          neighborhood={listing.neighborhood}
          map={listing.map}
          revealed
          exact={result.exact ?? null}
          streetAddress={result.streetAddress}
          onClose={() => setMapOpen(false)}
        />
      )}
    </div>
  );
}
