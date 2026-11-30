"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { motion, AnimatePresence, useMotionValue, animate } from "framer-motion";
import { PhotoCarousel } from "@/components/PhotoCarousel";
import { PriceSlider } from "@/components/PriceSlider";
import { RevealOverlay } from "@/components/RevealOverlay";
import { Wordmark } from "@/components/Wordmark";
import { RoundPill, StreakFlame, ComboFlame, Stat, FactsRow } from "@/components/GameChips";
import { ForSaleSign } from "@/components/brand/ForSaleSign";
import { FlapBoard, boardPrice } from "@/components/brand/FlapBoard";
import { RevealRiders } from "@/components/RevealRiders";
import { useMediaQuery } from "@/components/brand/useMediaQuery";
import { useHeroFlapSize } from "@/components/brand/useHeroFlapSize";
import {
  planReveal,
  useRevealClock,
  boardAt,
  bullseyeBulbs,
  digitCount,
} from "@/components/brand/revealTimeline";
import { YearSoldPill } from "@/components/YearSoldPill";
import { Icon } from "@/components/Icons";
import { MapPreviewCard } from "@/components/daily/map/MapPreviewCard";
import { DailyMapsProvider } from "@/components/daily/map/DailyMapsProvider";
import {
  formatPrice,
  comboMultiplier,
  nextCombo,
  type ListingPublic,
  type RoundResult,
  type SavedHome,
} from "@/lib/game";
import { popFromCache } from "@/lib/prefetch";
import { useSavedHomes } from "@/lib/saved-homes-client";
import { events } from "@/lib/analytics";
import { classifyScoreFailure, PLAY_UNPLAYABLE_MESSAGE } from "@/lib/score-response";

const TOTAL_ROUNDS = 5;

type GuessTab = "slider" | "type";

interface Props {
  /** Server-rendered first listing — present on a fresh /play visit, null if
   *  the server-side fetch failed. When present, round 1 renders immediately
   *  with no network round-trip. */
  initialListing: ListingPublic | null;
}

export default function PlayClient({ initialListing }: Props) {
  const router = useRouter();
  const { data: session } = useSession();
  const gameIdRef = useRef<string | null>(null);
  const sessionId = useRef(crypto.randomUUID());

  // Game state
  const [roundIdx, setRoundIdx] = useState(0);
  const [history, setHistory] = useState<RoundResult[]>([]);
  const [usedIds, setUsedIds] = useState<string[]>(initialListing ? [initialListing.id] : []);
  const [streak, setStreak] = useState(0);
  const [combo, setCombo] = useState(0);
  const { homes: savedHomes, add: addSavedHome, remove: removeSavedHome } = useSavedHomes();

  // Round state — round 1 starts pre-populated when the server provided one.
  const [listing, setListing] = useState<ListingPublic | null>(initialListing);
  const [loading, setLoading] = useState(!initialListing);
  const [listingError, setListingError] = useState(false);
  const [guess, setGuess] = useState(500_000);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [scoreError, setScoreError] = useState<string | null>(null);
  // Short notice shown after an unplayable (409) listing was swapped out.
  const [swapNotice, setSwapNotice] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RoundResult | null>(null);
  // The guess being scored. Set on tap so the controls drop away and the
  // "You" rider hangs before /api/score answers; the slap waits for it.
  const [pendingGuess, setPendingGuess] = useState<number | null>(null);
  const [guessTab, setGuessTab] = useState<GuessTab>("slider");
  const [typeInput, setTypeInput] = useState("");
  // Bumped per reveal so the beat clock restarts each round.
  const [revealRun, setRevealRun] = useState(0);
  const signRef = useRef<HTMLDivElement>(null);

  // Load persisted state from localStorage on mount. (Saved-homes is loaded
  // by the useSavedHomes hook above — auth-aware, server-backed when signed in.)
  useEffect(() => {
    try {
      const s = localStorage.getItem("pricetag_streak");
      if (s) { const n = parseInt(s, 10); if (!isNaN(n)) setStreak(n); }
    } catch { /* storage disabled or corrupted */ }
  }, []);

  // Create a Game row up-front for every play session — anonymous or signed-in.
  // Anonymous rounds power the landing "around the world" aggregate; signed-in
  // rounds additionally feed the leaderboard.
  useEffect(() => {
    if (gameIdRef.current) return;
    fetch("/api/games", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: sessionId.current }),
    })
      .then((r) => r.json())
      .then((d) => { if (d.id) gameIdRef.current = d.id; })
      .catch(() => { /* non-critical — aggregates just won't record this session */ });
  }, []);

  const fetchListing = useCallback(
    async (exclude: string[]) => {
      setLoading(true);
      setListingError(false);
      setReveal(null);
      setHasInteracted(false);
      setGuess(500_000);
      setTypeInput("");
      try {
        // Rounds 2+: try the prefetched cache first for instant load.
        // (Round 1 is server-rendered; we only land here when advancing.)
        const cached = exclude.length === 0 ? popFromCache() : null;
        const data: ListingPublic = cached ?? await (async () => {
          const qs = exclude.length ? `?exclude=${exclude.join(",")}` : "";
          const res = await fetch(`/api/listings${qs}`);
          if (!res.ok) throw new Error("no listing");
          return res.json();
        })();
        setListing(data);
        setUsedIds((prev) => [...prev, data.id]);
      } catch {
        setListingError(true);
      } finally {
        setLoading(false);
      }
    },
    []
  );

  // Fetch only if the server didn't pre-populate a first listing.
  useEffect(() => {
    if (initialListing) return;
    fetchListing([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fire game_started exactly once per mount — counts freeplay sessions.
  useEffect(() => {
    events.gameStarted();
  }, []);

  async function handleSubmit() {
    if (!listing || submitting || !hasInteracted) return;
    setSubmitting(true);
    setScoreError(null);
    setSwapNotice(null);
    let swapped = false;
    const finalGuess =
      guessTab === "type" ? parsePrice(typeInput) ?? guess : guess;
    setPendingGuess(finalGuess);
    try {
      const scoreBody: Record<string, unknown> = { listingId: listing.id, guess: finalGuess };
      if (gameIdRef.current) {
        scoreBody.gameId = gameIdRef.current;
        scoreBody.roundNumber = roundIdx + 1;
      }
      const res = await fetch("/api/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scoreBody),
      });
      if (!res.ok && classifyScoreFailure(res.status) === "unplayable") {
        // This listing can never be scored. Same round, different home;
        // usedIds already holds it so /api/listings excludes it.
        swapped = true;
        setSwapNotice(PLAY_UNPLAYABLE_MESSAGE);
        return;
      }
      if (!res.ok) throw new Error("score_api_error");
      const data = await res.json();
      if (data.score == null || !data.tier || data.actualPrice == null) {
        throw new Error("invalid_response");
      }
      const multiplier = comboMultiplier(combo);
      const pointsRaw = data.score;
      const finalScore = Math.round(pointsRaw * multiplier);
      const newCombo = nextCombo(combo, data.errorPct);
      const comboBrokenFrom = combo >= 3 && newCombo === 0 ? multiplier : null;
      setCombo(newCombo);
      const result: RoundResult = {
        listing,
        guess: finalGuess,
        score: finalScore,
        pointsRaw,
        multiplier,
        comboBrokenFrom,
        tier: data.tier,
        errorPct: data.errorPct,
        errorDollars: data.errorDollars,
        actualPrice: data.actualPrice,
        streetAddress: data.streetAddress,
        reaction: data.reaction,
        exact: data.exact ?? null,
      };
      setReveal(result);
      setRevealRun((n) => n + 1);
      setHistory((prev) => [...prev, result]);
      events.roundSubmitted({
        round_number: roundIdx + 1,
        accuracy: Math.round((1 - data.errorPct) * 100),
        tier: data.tier,
      });
    } catch {
      setScoreError("Couldn't score your guess. Please try again.");
    } finally {
      setSubmitting(false);
      setPendingGuess(null);
      // In finally: the 409 branch returns early from the try.
      if (swapped) fetchListing(usedIds);
    }
  }

  function handleNext() {
    const nextRound = roundIdx + 1;
    if (nextRound >= TOTAL_ROUNDS) {
      const newStreak = streak + 1;
      setStreak(newStreak);
      safeSetItem("pricetag_streak", String(newStreak));
      // Trim photos to 1 per listing — URL blows up with 5 rounds × 20 photos each
      const summaryHistory = history.map((r) => ({
        ...r,
        listing: { ...r.listing, photos: r.listing.photos.slice(0, 1) },
      }));
      const finalScore = history.reduce((s, r) => s + r.score, 0);
      safeSetItem(
        "pricetag_last_game",
        JSON.stringify({ history: summaryHistory, streak: newStreak })
      );
      // Complete game record for leaderboard
      if (gameIdRef.current) {
        fetch(`/api/games/${gameIdRef.current}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ totalScore: finalScore }),
        }).catch(() => { /* non-critical */ });
      }
      const avgAccuracy = Math.round(
        history.reduce((s, r) => s + (1 - r.errorPct) * 100, 0) / history.length,
      );
      events.gameCompleted({ total_score: finalScore, avg_accuracy: avgAccuracy });
      router.push("/play/summary");
      return;
    }
    setRoundIdx(nextRound);
    setSwapNotice(null);
    fetchListing(usedIds);
  }

  function handleHeaderSave() {
    if (!listing) return;
    // Toggle: clicking on an already-saved listing removes it.
    if (isAlreadySaved) {
      removeSavedHome(listing.id);
      return;
    }
    const accuracy =
      reveal ? Math.max(0, Math.round((1 - reveal.errorPct) * 100)) : null;
    addSavedHome({
      listingId: listing.id,
      neighborhood: listing.neighborhood,
      city: listing.city,
      state: listing.state,
      photoUrl: listing.photos[0]?.url ?? "",
      guess: reveal?.guess ?? null,
      actualPrice: reveal?.actualPrice ?? null,
      tier: reveal?.tier ?? null,
      accuracy,
      savedAt: Date.now(),
    });
    events.homeSaved({ source: "play" });
  }

  // When the round reveals, upgrade any pre-reveal save with the score data
  // so the saved page renders the guess/accuracy/tier without a second click.
  // The hook's `add` is idempotent on listingId — re-adding replaces the entry,
  // and the server upsert preserves score data for signed-in users.
  useEffect(() => {
    if (!reveal || !listing) return;
    const existing = savedHomes.find((s) => s.listingId === listing.id);
    if (!existing || existing.actualPrice !== null) return;
    const accuracy = Math.max(0, Math.round((1 - reveal.errorPct) * 100));
    addSavedHome({
      ...existing,
      guess: reveal.guess,
      actualPrice: reveal.actualPrice,
      tier: reveal.tier,
      accuracy,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, listing]);

  function handleSkip() {
    if (roundIdx + 1 >= TOTAL_ROUNDS) {
      router.push("/");
      return;
    }
    setRoundIdx((i) => i + 1);
    setSwapNotice(null);
    fetchListing(usedIds);
  }

  const displayGuess =
    guessTab === "type" ? parsePrice(typeInput) ?? guess : guess;
  const isAlreadySaved = listing
    ? savedHomes.some((s) => s.listingId === listing.id)
    : false;

  // ── B3 sign: the board shows your guess; on reveal SOLD slaps across it
  // and the real price flips in, leading digit last.
  const guessText = hasInteracted ? boardPrice(displayGuess) : "$???,???";
  const targetText = reveal ? boardPrice(reveal.actualPrice) : guessText;
  const plan = reveal ? planReveal(digitCount(targetText), roundIdx > 0) : null;
  const { t, skip, reduced } = useRevealClock(!!reveal, plan, revealRun);
  const board = reveal && plan && t >= 0 ? boardAt(t, plan, boardPrice(reveal.guess), targetText) : { text: guessText, spin: [] };
  const isBullseye = reveal?.tier === "expert";
  const wayOff = reveal ? reveal.tier === "off" || reveal.tier === "yikes" : false;
  const bulbs = reveal && plan ? bullseyeBulbs(t, plan, isBullseye) : null;
  const revealing = !!reveal && !!plan && t >= 0 && t < plan.end;
  const desktop = useMediaQuery("(min-width: 1024px)");
  const flapSize = useHeroFlapSize();

  // Sway: the sign swings on its hooks while you drag, up to 1.5deg,
  // proportional to drag speed, settling in 300ms when you stop.
  const sway = useMotionValue(0);
  const lastGuess = useRef<{ v: number; at: number } | null>(null);
  const swayTimer = useRef<number | null>(null);
  useEffect(() => {
    if (reduced || reveal || !hasInteracted) return;
    const now = performance.now();
    const prev = lastGuess.current;
    lastGuess.current = { v: guess, at: now };
    if (!prev) return;
    const dt = Math.max(16, now - prev.at);
    const dLog = Math.log(guess) - Math.log(prev.v);
    const angle = Math.max(-1.5, Math.min(1.5, (dLog / dt) * 400));
    animate(sway, -angle, { duration: 0.08, ease: "linear" });
    if (swayTimer.current) window.clearTimeout(swayTimer.current);
    swayTimer.current = window.setTimeout(() => {
      animate(sway, 0, { duration: 0.3, ease: [0.34, 1.56, 0.64, 1] });
    }, 90);
  }, [guess, reduced, reveal, hasInteracted, sway]);

  // Bring the sign into view when the reveal starts (mobile: it sits under
  // the photo, the button you just pressed is below it).
  useEffect(() => {
    if (!reveal || !signRef.current) return;
    const r = signRef.current.getBoundingClientRect();
    if (typeof window !== "undefined" && (r.top < 56 || r.bottom > window.innerHeight * 0.75)) {
      signRef.current.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
    }
  }, [reveal, reduced]);

  if (loading) return <DailyMapsProvider><PlaySkeleton /></DailyMapsProvider>;
  if (listingError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-sky px-6 text-center">
        <h2 className="h2 text-ink">
          Couldn&apos;t load a listing.
        </h2>
        <p className="body text-muted m-0">
          Check your connection and try again.
        </p>
        <button
          className="btn btn-primary"
          onClick={() => fetchListing(usedIds)}
        >
          Try another home
        </button>
        <button
          className="btn btn-secondary"
          onClick={() => router.push("/")}
        >
          Back to home
        </button>
      </div>
    );
  }
  if (!listing) return null;

  const totalScore = history.reduce((s, r) => s + r.score, 0);

  return (
    <DailyMapsProvider>
    <div className="min-h-screen flex flex-col bg-sky">
      {/* Header: "$" house at left, round counter, saved heart, exit. */}
      <header className="flex items-center justify-between gap-2 px-3 md:px-8 py-2.5 md:py-3 shrink-0">
        <div className="flex items-center gap-3 md:gap-5 min-w-0">
          <Wordmark variant="mark" />
          <RoundPill current={roundIdx + 1} total={TOTAL_ROUNDS} />
          <span className="lg:hidden">
            <YearSoldPill year={listing.yearSold} compact />
          </span>
          <div className="hidden sm:flex items-center gap-2">
            <ComboFlame key={combo} combo={combo} />
            {streak > 0 && <StreakFlame count={streak} />}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-none">
          {history.length > 0 && (
            <div className="hidden sm:flex items-baseline gap-1 mr-2 text-ink">
              <span className="num text-[22px] leading-6">{totalScore}</span>
              <span className="text-xs font-semibold text-muted">pts</span>
            </div>
          )}
          <button
            className="btn-icon cursor-pointer"
            aria-label={isAlreadySaved ? "Remove saved home" : "Save home"}
            onClick={handleHeaderSave}
          >
            <Icon.Heart size={18} filled={isAlreadySaved} />
          </button>
          <button
            className="btn-icon"
            aria-label="Exit game"
            onClick={() => router.push("/")}
          >
            <Icon.X size={18} />
          </button>
        </div>
      </header>

      {/* Game layout: stacked on phones; at lg+ the photo takes the left 60%
          and the sign, facts and slider stack on the right, so the sign
          stays beside the photo. */}
      <main
        className="flex-1 flex flex-col lg:grid lg:grid-cols-[60fr_40fr] lg:gap-8 px-3 md:px-8 pb-8 lg:items-start"
        onClick={revealing ? skip : undefined}
      >
        <div className="lg:sticky lg:top-4">
          <PhotoCarousel photos={listing.photos} caption={`${listing.city}, ${listing.state}`} />
        </div>

        <div className="flex flex-col mt-4 lg:mt-0 min-w-0">
          {/* Title row: desktop only. On phones the title is read by screen
              readers and "Sold 2025" sits in the header, so the sign, the
              slider and the button fit one screen. */}
          <div className="mb-3 flex items-center justify-between gap-3 max-lg:sr-only">
            <h1 className="text-[17px] leading-6 font-extrabold text-ink m-0 min-w-0 truncate lg:text-title">
              {listing.homeType ? formatHomeType(listing.homeType) : "Home"} in {listing.city}
            </h1>
            <span className="max-lg:hidden">
              <YearSoldPill year={listing.yearSold} />
            </span>
          </div>
          <FactsRow className="card py-2.5">
            <Stat icon={Icon.Bed} label="beds" value={listing.beds === 0 ? "Studio" : listing.beds} />
            <Stat icon={Icon.Bath} label="baths" value={listing.baths} />
            {listing.sqft ? <Stat icon={Icon.Sqft} label="sqft" value={listing.sqft.toLocaleString()} /> : null}
            {listing.lotSqft ? <Stat icon={Icon.Lot} label="lot" value={listing.lotSqft.toLocaleString()} /> : null}
            {listing.yearBuilt ? <Stat icon={Icon.Year} label="built" value={listing.yearBuilt} /> : null}
          </FactsRow>

          {/* The sign */}
          <div ref={signRef} className="mt-5 flex justify-center">
            <ForSaleSign
              testId="for-sale-sign"
              className="w-full max-w-[400px] lg:max-w-[520px]"
              large={desktop}
              flapSize={flapSize}
              sway={sway}
              sold={reveal ? (reduced ? "on" : "slap") : "none"}
              soldDelay={plan ? plan.slapStart / 1000 : 0}
              soldAngle={wayOff ? -11 : -9}
              joltKey={reveal && !reduced ? revealRun : 0}
              joltDelay={plan ? plan.slapLand / 1000 : 0}
              kickKey={reveal && plan && t >= plan.lead && t !== Number.POSITIVE_INFINITY ? revealRun : 0}
              bulbs={bulbs}
              bulbStepMs={bulbs === "chase" ? 150 : 20}
              board={
                <FlapBoard
                  text={board.text}
                  spin={board.spin}
                  size={flapSize}
                  testId="price-board"
                  label={reveal ? `Listed at ${formatPrice(reveal.actualPrice)}` : hasInteracted ? `Your guess ${formatPrice(displayGuess)}` : "No guess yet"}
                />
              }
              riders={
                reveal && plan ? (
                  <RevealRiders result={reveal} t={t} plan={plan} />
                ) : pendingGuess != null ? (
                  <RevealRiders result={{ guess: pendingGuess }} t={reduced ? Number.POSITIVE_INFINITY : 0} plan={null} />
                ) : null
              }
            />
          </div>

          <AnimatePresence mode="wait" initial={false}>
            {!reveal && pendingGuess == null ? (
              <motion.div
                key="controls"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 24 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className="flex flex-col"
              >
                {/* One small toggle above the slider: type a number instead */}
                <div className="mt-2 flex h-7 items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setGuessTab(guessTab === "slider" ? "type" : "slider")}
                    aria-pressed={guessTab === "type"}
                    className="h-7 rounded-[6px] px-2 text-[13px] font-bold text-ink underline decoration-hairline underline-offset-4 hover:decoration-ink cursor-pointer"
                  >
                    {guessTab === "slider" ? "Type it" : "Use the slider"}
                  </button>
                </div>

                <div>
                  {guessTab === "slider" ? (
                    <PriceSlider
                      value={guess}
                      onChange={(v) => {
                        setGuess(v);
                        setHasInteracted(true);
                      }}
                      locked={submitting}
                    />
                  ) : (
                    <input
                      type="text"
                      inputMode="numeric"
                      value={typeInput}
                      onChange={(e) => {
                        setTypeInput(e.target.value);
                        if (parsePrice(e.target.value)) setHasInteracted(true);
                      }}
                      placeholder="Enter price (e.g. 1250000)"
                      aria-label="Enter your price guess"
                      autoFocus
                      className="num w-full h-[52px] px-4 rounded-[10px] bg-surface text-[22px] text-ink outline-none shadow-[0_3px_0_var(--noon)] placeholder:font-words placeholder:text-[15px] placeholder:font-medium placeholder:text-muted focus:shadow-[inset_0_0_0_2px_var(--ink)]"
                    />
                  )}
                </div>
              </motion.div>
            ) : !reveal ? null : (
              <motion.div
                key="reveal"
                initial={false}
                animate={{ opacity: 1 }}
                className="flex flex-col"
              >
                <RevealOverlay
                  key={`reveal-${revealRun}`}
                  result={reveal}
                  listing={listing}
                  roundNumber={roundIdx + 1}
                  totalRounds={TOTAL_ROUNDS}
                  onNext={handleNext}
                  onSave={(home) => { addSavedHome(home); events.homeSaved({ source: "reveal" }); }}
                  alreadySaved={isAlreadySaved}
                  visible={!!plan && t >= plan.nextIn}
                />
              </motion.div>
            )}
          </AnimatePresence>

          {/* Action row. Below lg it is pinned to the bottom of the screen
              (flat sky fill, safe-area padding, no blur) so LOCK IT IN is
              always on screen; at lg it sits under the slider. */}
          <AnimatePresence initial={false}>
            {!reveal && pendingGuess == null && (
              <motion.div
                key="actions"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 24 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
                className="action-dock sticky bottom-0 z-20 -mx-3 flex flex-col gap-3 bg-sky px-3 pt-3 md:-mx-8 md:px-8 lg:static lg:mx-0 lg:mt-1 lg:px-0 lg:pt-3"
              >
                {swapNotice && (
                  <div className="text-sm text-muted font-semibold" role="status">
                    {swapNotice}
                  </div>
                )}
                {scoreError && (
                  <div className="text-sm text-ink font-semibold">
                    {scoreError}
                  </div>
                )}
                <div className="flex gap-3">
                  <button
                    onClick={handleSubmit}
                    disabled={!hasInteracted || submitting || (guessTab === "type" && !parsePrice(typeInput))}
                    className="btn btn-primary flex-1 justify-center"
                  >
                    <span>{submitting ? "Scoring…" : "Lock it in"}</span>
                  </button>
                  <button
                    onClick={handleSkip}
                    className="btn btn-secondary px-5"
                  >
                    Skip
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Neighborhood map preview */}
          {listing.map && !reveal && (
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
      </main>
    </div>
    </DailyMapsProvider>
  );
}

function formatHomeType(t: string): string {
  const s = t.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function safeSetItem(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* quota exceeded or storage disabled */ }
}

function parsePrice(s: string): number | null {
  const n = parseFloat(s.replace(/[^0-9.]/g, ""));
  return isNaN(n) || n <= 0 ? null : n;
}

function PlaySkeleton() {
  return (
    <div className="min-h-screen bg-sky px-3 md:px-8 pt-[66px] lg:grid lg:grid-cols-[60fr_40fr] lg:gap-8" aria-busy="true">
      <div className="flyer">
        <div className="w-full bg-[#D3E3EF]" style={{ aspectRatio: "4 / 3", borderRadius: 5 }} />
        <div className="h-[30px]" />
      </div>
      <div className="mt-4 lg:mt-0 flex flex-col items-center">
        <div className="h-[56px] w-full card" />
        <div className="mt-8 h-[130px] w-full max-w-[360px] rounded-sign" style={{ background: "var(--sign-red)", opacity: 0.25 }} />
      </div>
    </div>
  );
}
