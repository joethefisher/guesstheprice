"use client";

import { useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Wordmark } from "@/components/Wordmark";
import { PriceSlider } from "@/components/PriceSlider";
import { PhotoCarousel } from "@/components/PhotoCarousel";
import { Stat, FactsRow } from "@/components/GameChips";
import { ForSaleSign } from "@/components/brand/ForSaleSign";
import { FlapBoard, boardPrice } from "@/components/brand/FlapBoard";
import { useMediaQuery } from "@/components/brand/useMediaQuery";
import { useHeroFlapSize } from "@/components/brand/useHeroFlapSize";
import { events } from "@/lib/analytics";
import { YearSoldPill } from "@/components/YearSoldPill";
import { Icon } from "@/components/Icons";
import { DailyBadge } from "./DailyShared";
import { MapPreviewCard } from "./map/MapPreviewCard";
import { useSavedHomes } from "@/lib/saved-homes-client";
import type { ListingPublic } from "@/lib/game";
import { classifyScoreFailure, DAILY_UNAVAILABLE_MESSAGE } from "@/lib/score-response";

interface Props {
  listing: ListingPublic;
  dailyNumber: number;
  dateET: string;
  currentStreak: number;
  onSubmit: (
    guess: number,
    scoreResponse: {
      actualPrice: number;
      score: number;
      errorPct: number;
      streetAddress: string;
      exact?: { lat: number; lng: number } | null;
    }
  ) => void;
  onExit: () => void;
}

function formatDateLabel(dateET: string): string {
  if (!dateET) return "";
  const d = new Date(dateET + "T12:00:00Z");
  return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

export function DailyPlay({
  listing,
  dailyNumber,
  dateET,
  currentStreak,
  onSubmit,
  onExit,
}: Props) {
  const [guess, setGuess] = useState(500_000);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Terminal: /api/score returned 409 (no listPrice). Retrying can't succeed.
  const [unavailable, setUnavailable] = useState(false);
  const [showForfeit, setShowForfeit] = useState(false);
  const desktop = useMediaQuery("(min-width: 1024px)");
  const flapSize = useHeroFlapSize();

  const { homes: savedHomes, add: addSavedHome, remove: removeSavedHome } = useSavedHomes();
  const isAlreadySaved = savedHomes.some((s) => s.listingId === listing.id);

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
      guess: null,
      actualPrice: null,
      tier: null,
      accuracy: null,
      savedAt: Date.now(),
    });
    events.homeSaved({ source: "daily" });
  }

  const handleSlider = useCallback((v: number) => {
    setGuess(v);
    setHasInteracted(true);
  }, []);

  const handleSubmit = useCallback(async () => {
    if (submitting || unavailable) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ listingId: listing.id, guess }),
      });
      if (!res.ok && classifyScoreFailure(res.status) === "unplayable") {
        setUnavailable(true);
        setError(DAILY_UNAVAILABLE_MESSAGE);
        setSubmitting(false);
        return;
      }
      if (!res.ok) throw new Error("score error");
      const data = await res.json();
      onSubmit(guess, data);
    } catch {
      setError("Something went wrong. Try again.");
      setSubmitting(false);
    }
  }, [listing.id, guess, submitting, unavailable, onSubmit]);

  const guessText = hasInteracted ? boardPrice(guess) : "$???,???";

  return (
    <div className="night relative w-full h-full overflow-y-auto" style={{ background: "var(--night)", color: "var(--night-ink)" }}>
      {/* Header */}
      <header className="flex items-center justify-between gap-2 px-3 md:px-8 py-2.5 md:py-3">
        <div className="flex items-center gap-2 md:gap-3 min-w-0">
          <Wordmark variant="mark" />
          <DailyBadge dailyNumber={dailyNumber} />
          <span className="lg:hidden">
            <YearSoldPill year={listing.yearSold} night compact />
          </span>
          <span className="hidden sm:inline text-sm font-semibold text-night-muted truncate">
            {formatDateLabel(dateET)}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-none">
          {currentStreak > 0 && (
            <span className="hidden sm:flex items-center gap-1.5 rounded-[3px] px-2 py-1" style={{ background: "var(--night-surface)" }}>
              <Icon.Flame size={13} />
              <span className="num text-[17px] leading-5">{currentStreak}</span>
              <span className="text-xs font-semibold text-night-muted">day streak</span>
            </span>
          )}
          <button
            className="grid h-11 w-11 place-items-center rounded-[10px] cursor-pointer"
            style={{ background: "var(--night-surface)", color: "var(--night-ink)" }}
            onClick={handleSaveToggle}
            aria-label={isAlreadySaved ? "Remove saved home" : "Save home"}
          >
            <Icon.Heart size={16} filled={isAlreadySaved} />
          </button>
          <button
            className="grid h-11 w-11 place-items-center rounded-[10px]"
            style={{ background: "var(--night-surface)", color: "var(--night-ink)" }}
            onClick={() => setShowForfeit(true)}
            aria-label="Exit"
          >
            <Icon.X size={16} />
          </button>
        </div>
      </header>

      <div className="flex flex-col lg:grid lg:grid-cols-[60fr_40fr] lg:gap-8 px-3 md:px-8 pb-8 lg:items-start">
        <div className="lg:sticky lg:top-4">
          <PhotoCarousel photos={listing.photos} caption={`${listing.city}, ${listing.state}`} />
        </div>

        <div className="flex flex-col mt-4 lg:mt-0 min-w-0">
          {/* Desktop only: on phones the intro has already said it, and
              "Sold 2025" sits in the header, so the sign, the slider and the
              button fit one screen. */}
          <div className="mb-3 flex items-center justify-between gap-3 max-lg:sr-only">
            <h1 className="m-0 text-[17px] leading-6 font-extrabold text-night-ink truncate">
              One guess. No do-overs.
            </h1>
            <span className="max-lg:hidden">
              <YearSoldPill year={listing.yearSold} night />
            </span>
          </div>
          <FactsRow night className="rounded-[10px] py-2.5" >
            {listing.beds ? <Stat night icon={Icon.Bed} label="beds" value={listing.beds} /> : null}
            {listing.baths ? <Stat night icon={Icon.Bath} label="baths" value={listing.baths} /> : null}
            {listing.sqft ? <Stat night icon={Icon.Sqft} label="sqft" value={listing.sqft.toLocaleString()} /> : null}
            {listing.yearBuilt ? <Stat night icon={Icon.Year} label="built" value={listing.yearBuilt} /> : null}
          </FactsRow>

          {/* The sign, lights on */}
          <div className="mt-5 flex justify-center">
            <ForSaleSign
              night
              bulbs="on"
              className="w-full max-w-[400px] lg:max-w-[520px]"
              large={desktop}
              flapSize={flapSize}
              board={<FlapBoard text={guessText} size={flapSize} label={hasInteracted ? `Your guess $${guess.toLocaleString()}` : "No guess yet"} />}
            />
          </div>

          {/* Slider */}
          <div className="mt-3 rounded-[10px] px-1 py-1 lg:mt-5 lg:py-2" style={{ background: "var(--night-surface)" }}>
            <PriceSlider value={guess} onChange={handleSlider} night />
          </div>

          {/* Action row: pinned to the bottom of the screen below lg (flat
              night fill, safe-area padding, no blur). */}
          <div
            className="action-dock sticky bottom-0 z-20 -mx-3 flex flex-col px-3 pt-3 md:-mx-8 md:px-8 lg:static lg:mx-0 lg:mt-1 lg:px-0"
            style={{ background: "var(--night)" }}
          >
            {error && (
              <div className="mb-2 text-sm font-semibold text-night-ink" role="alert">{error}</div>
            )}
            <button
              className="btn btn-night-primary w-full"
              onClick={handleSubmit}
              disabled={submitting || unavailable}
            >
              {unavailable ? "Unavailable today" : submitting ? "Locking in…" : "Lock in my final answer"}
            </button>
            <p className="mb-0 mt-1.5 text-center text-[12px] font-semibold leading-4 text-night-muted lg:mt-2 lg:text-left lg:text-sm lg:leading-5">
              Lock it in carefully. There&apos;s no second try until tomorrow.
            </p>
          </div>

          {listing.map && (
            <div className="mt-6">
              <MapPreviewCard
                listingId={listing.id}
                city={listing.city}
                state={listing.state}
                neighborhood={listing.neighborhood}
                map={listing.map}
                revealed={false}
              />
            </div>
          )}
        </div>
      </div>

      {/* Forfeit confirm modal */}
      <AnimatePresence>
        {showForfeit && (
          <ForfeitModal
            onCancel={() => setShowForfeit(false)}
            onConfirm={onExit}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function ForfeitModal({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-50 grid place-items-center"
      style={{ background: "rgba(20,23,28,0.82)" }}
    >
      <motion.div
        initial={{ scale: 0.94, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0.94, opacity: 0 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
        className="rounded-[10px] px-6 py-7 md:px-9 md:py-8 w-[calc(100vw-32px)] max-w-[440px] text-center"
        style={{ background: "var(--night-surface)", color: "var(--night-ink)" }}
      >
        <h2 className="h2 mb-3">
          Forfeit today&apos;s house?
        </h2>
        <p className="body text-night-muted mb-7">
          Your streak will reset to zero. You won&apos;t be able to play today&apos;s house again.
        </p>
        <div className="flex gap-2.5">
          <button
            className="btn btn-night-primary flex-1"
            onClick={onCancel}
          >
            Keep playing
          </button>
          <button
            className="btn flex-1"
            style={{ background: "var(--night)", color: "var(--night-ink)" }}
            onClick={onConfirm}
          >
            Yes, forfeit
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}
