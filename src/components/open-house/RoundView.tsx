"use client";

import { useState } from "react";
import { PhotoCarousel } from "@/components/PhotoCarousel";
import { PriceSlider } from "@/components/PriceSlider";
import { RoundPill, Stat } from "@/components/GameChips";
import { YearSoldPill } from "@/components/YearSoldPill";
import { Icon } from "@/components/Icons";
import { MapPreviewCard } from "@/components/daily/map/MapPreviewCard";
import { DailyMapsProvider } from "@/components/daily/map/DailyMapsProvider";
import { formatPrice } from "@/lib/game";
import type { PublicPlayer } from "@/lib/open-house/protocol";
import { parsePrice } from "@/lib/open-house/client/format";
import type { MirrorRound } from "@/lib/open-house/client/mirror";
import { activeIn, formatClock, secondsLeft } from "@/lib/open-house/client/view-model";
import { Avatar, OpenHouseHeader } from "./parts";
import { useNow } from "./useNow";

type GuessTab = "slider" | "type";

interface Props {
  round: MirrorRound;
  players: PublicPlayer[];
  you: string | null;
  offset: number;
  isHost: boolean;
  /** A guess sent and not yet confirmed. */
  pending: boolean;
  onLock: (value: number) => void;
  onRevealNow: () => void;
  onExit: () => void;
}

/**
 * Round n (spec §3): the house, a server-clocked countdown, the guess control, "Lock it in"
 * (final), and who has locked (never what they guessed). Same layout as /play.
 */
export function RoundView({ round, players, you, offset, isHost, pending, onLock, onRevealNow, onExit }: Props) {
  const listing = round.listing;
  const now = useNow(250, round.endsAt !== null);
  const left = secondsLeft(round.endsAt, offset, now);
  const timeUp = left === 0;

  const active = activeIn(players, round.n);
  const lockedSet = new Set(round.lockedIds);
  const iPlay = active.some((p) => p.id === you);
  const locked = round.myGuess !== null;
  const lockedCount = active.filter((p) => lockedSet.has(p.id)).length;

  const [guess, setGuess] = useState(500_000);
  const [touched, setTouched] = useState(false);
  const [tab, setTab] = useState<GuessTab>("slider");
  const [typed, setTyped] = useState("");
  const value = tab === "type" ? (parsePrice(typed) ?? null) : touched ? guess : null;
  const canLock = iPlay && !locked && !pending && !timeUp && value !== null;

  return (
    <DailyMapsProvider>
      <div className="min-h-[100dvh] flex flex-col bg-paper">
        <OpenHouseHeader onExit={onExit}>
          <RoundPill current={round.n} total={round.total} />
        </OpenHouseHeader>

        <main className="flex-1 flex flex-col md:grid md:grid-cols-[1.55fr_1fr]">
          <div className="relative p-4 md:p-7 h-[48vh] md:h-auto">
            <div className="h-full rounded-5 overflow-hidden">
              <PhotoCarousel photos={listing.photos} />
            </div>
            {left !== null && <TimerPill sec={left} />}
          </div>

          <div className="flex flex-col pt-4 md:pt-7 pr-4 md:pr-8 pb-4 md:pb-7 border-t md:border-t-0 md:border-l border-rule">
            <div className="flex-1 px-4 md:pl-7 md:pr-0">
              <div className="flex items-center justify-between gap-3 mb-2">
                <div className="text-sm text-ink-mute">Listed in {listing.city}</div>
                <YearSoldPill year={listing.yearSold} />
              </div>
              <h2 className="h3 mb-4">
                {listing.neighborhood ? `${listing.neighborhood}, ` : ""}
                {listing.city}, {listing.state}
              </h2>
              <div className="flex flex-wrap gap-x-6 sm:gap-x-5 gap-y-2.5 mb-5">
                <Stat icon={Icon.Bed} label="beds" value={listing.beds === 0 ? "Studio" : listing.beds} />
                <Stat icon={Icon.Bath} label="baths" value={listing.baths} />
                {listing.sqft && <Stat icon={Icon.Sqft} label="sqft" value={listing.sqft.toLocaleString()} />}
                {listing.yearBuilt && <Stat icon={Icon.Year} label="built" value={listing.yearBuilt} />}
                {listing.lotSqft && <Stat icon={Icon.Lot} label="lot sqft" value={listing.lotSqft.toLocaleString()} />}
              </div>

              <hr className="hairline mt-2 mb-6 md:mt-0 md:mb-5" />

              {!iPlay ? (
                <p className="body text-ink-mute m-0 mb-4" data-testid="late-join">
                  You joined mid-game, so you play from the next house. Have a look around.
                </p>
              ) : locked ? (
                <div data-testid="locked-guess">
                  <div className="text-sm text-ink-mute mb-2">You locked in</div>
                  <div className="display tnum text-display-l leading-none text-ink mb-3">{formatPrice(round.myGuess!)}</div>
                  <p className="body text-ink-mute m-0">Everyone&apos;s guess is revealed together.</p>
                </div>
              ) : (
                <>
                  <div className="text-sm text-ink-mute mb-2">Your guess</div>
                  <div className={`display tnum mb-4 text-display-l leading-none transition-colors duration-200 ${value !== null ? "text-ink" : "text-ink-quiet"}`}>
                    {value !== null ? formatPrice(value) : "$———"}
                  </div>
                  <div className="flex gap-1 mb-2" role="tablist" aria-label="Guess input">
                    {(["slider", "type"] as GuessTab[]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        role="tab"
                        aria-selected={tab === t}
                        onClick={() => setTab(t)}
                        className={`rounded-pill px-3.5 py-1.5 text-sm font-semibold cursor-pointer transition-colors duration-200 ${
                          tab === t ? "bg-ink text-paper" : "bg-ink-06 text-ink-mute"
                        }`}
                      >
                        {t === "slider" ? "Slider" : "Type a number"}
                      </button>
                    ))}
                  </div>
                  {tab === "slider" ? (
                    <PriceSlider
                      value={guess}
                      onChange={(v) => {
                        setGuess(v);
                        setTouched(true);
                      }}
                      locked={pending || timeUp}
                    />
                  ) : (
                    <input
                      type="text"
                      inputMode="numeric"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && canLock && value !== null) onLock(value);
                      }}
                      placeholder="Enter price (e.g. 1250000)"
                      aria-label="Enter your price guess"
                      data-testid="guess-input"
                      className="tnum w-full px-4 py-3.5 rounded-2 border-[1.5px] border-rule bg-paper text-md font-semibold outline-none mt-2 mb-2"
                    />
                  )}
                </>
              )}

              {listing.map && (
                <div className="mt-[18px]">
                  <MapPreviewCard
                    listingId={listing.roundToken}
                    city={listing.city}
                    state={listing.state}
                    neighborhood={listing.neighborhood}
                    map={listing.map}
                    revealed={false}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col gap-3 mt-6 px-4 md:pl-7 md:pr-0">
              <LockStrip active={active} lockedSet={lockedSet} you={you} lockedCount={lockedCount} />
              {iPlay && !locked && (
                <button
                  type="button"
                  onClick={() => value !== null && onLock(value)}
                  disabled={!canLock}
                  className="btn btn-primary text-md justify-between"
                  data-testid="lock-in"
                >
                  <span>{pending ? "Locking in…" : timeUp ? "Time's up" : "Lock it in"}</span>
                  <span aria-hidden="true">→</span>
                </button>
              )}
              {isHost && round.endsAt === null && (
                <button type="button" onClick={onRevealNow} className="btn btn-secondary text-sm" data-testid="reveal-now">
                  Reveal now
                </button>
              )}
            </div>
          </div>
        </main>
      </div>
    </DailyMapsProvider>
  );
}

function TimerPill({ sec }: { sec: number }) {
  const urgent = sec <= 10;
  return (
    <div
      className={`absolute top-7 right-7 md:top-10 md:right-10 z-10 tnum inline-flex items-center gap-2 rounded-pill px-3.5 py-2 text-md font-bold shadow-icon-sm ${
        urgent ? "bg-accent text-white" : "bg-paper-95 text-ink"
      }`}
      role="timer"
      aria-label={`${sec} seconds left`}
      data-testid="round-timer"
    >
      <Icon.Year size={16} />
      {formatClock(sec)}
    </div>
  );
}

function LockStrip({ active, lockedSet, you, lockedCount }: { active: PublicPlayer[]; lockedSet: Set<string>; you: string | null; lockedCount: number }) {
  return (
    <div className="flex items-center gap-3 min-h-[36px]" data-testid="lock-strip" aria-live="polite">
      <div className="flex gap-1">
        {active.map((p) => {
          const done = lockedSet.has(p.id);
          return (
            <span key={p.id} className="relative" title={`${p.name}${done ? ", locked in" : ""}`}>
              <span className={`block rounded-pill ring-2 ${done ? "ring-moss" : "ring-transparent"}`}>
                <Avatar name={p.name} me={p.id === you} dim={!p.connected} size={28} />
              </span>
              {done && (
                <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-pill bg-moss grid place-items-center ring-2 ring-paper">
                  <svg aria-hidden="true" width={8} height={8} viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 13l4 4L19 7" />
                  </svg>
                </span>
              )}
            </span>
          );
        })}
      </div>
      <span className="text-sm text-ink-mute tnum" data-testid="lock-count">
        {lockedCount} of {active.length} locked in
      </span>
    </div>
  );
}
