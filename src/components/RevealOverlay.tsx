"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Icon } from "./Icons";
import { MapExpandedModal } from "./daily/map/MapExpandedModal";
import { formatDelta, type RoundResult, type SavedHome } from "@/lib/game";

interface Props {
  result: RoundResult;
  listing: RoundResult["listing"];
  roundNumber: number;
  totalRounds: number;
  onNext: () => void;
  onSave: (home: SavedHome) => void;
  alreadySaved: boolean;
  /** B3 beat 7: the panel ("NEXT HOUSE") slides up once the tier rider is
   *  on. Defaults to true so the panel can be used standalone. */
  visible?: boolean;
}

/**
 * Round result panel (B3). The reveal itself happens on the FOR SALE sign
 * (SOLD rider + flaps + riders, in PlayClient); this panel takes the place of
 * the slider and button underneath it with the reaction, the numbers, the
 * address and NEXT HOUSE.
 */
export function RevealOverlay({ result, listing, roundNumber, totalRounds, onNext, onSave, alreadySaved, visible = true }: Props) {
  const [saved, setSaved] = useState(alreadySaved);
  const accuracy = Math.max(0, Math.round((1 - result.errorPct) * 100));
  const [mapOpen, setMapOpen] = useState(false);

  function handleSave() {
    if (saved) return;
    setSaved(true);
    onSave({
      listingId: listing.id,
      neighborhood: listing.neighborhood,
      city: listing.city,
      state: listing.state,
      photoUrl: listing.photos[0]?.url ?? "",
      guess: result.guess,
      actualPrice: result.actualPrice,
      tier: result.tier,
      accuracy,
      savedAt: Date.now(),
    });
  }

  return (
    <motion.section
      aria-label="Round result"
      aria-hidden={!visible}
      initial={false}
      animate={visible ? { opacity: 1, y: 0 } : { opacity: 0, y: 16 }}
      transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
      className="mt-5 flex flex-col"
      style={{ pointerEvents: visible ? "auto" : "none" }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* CTAs first on phone so NEXT HOUSE sits right under the riders */}
      <div className="flex gap-3">
        <button onClick={onNext} className="btn btn-primary flex-1" tabIndex={visible ? 0 : -1}>
          {roundNumber < totalRounds ? "Next house" : "See results"}
        </button>
        <button
          onClick={handleSave}
          className="btn btn-secondary gap-2 px-4"
          aria-label="Save this home"
          tabIndex={visible ? 0 : -1}
        >
          <Icon.Heart filled={saved} size={18} />
          {saved ? "Saved" : "Save"}
        </button>
      </div>

      <div className="card mt-5 p-4 md:p-5">
        {/* Reaction copy */}
        <h2 className="m-0 text-[20px] font-extrabold leading-[26px] text-ink">{result.reaction}</h2>

        {/* Metrics */}
        <div className="mt-4 grid grid-cols-3 divide-x divide-hairline/60">
          <Metric label="Off by" value={formatDelta(result.errorDollars)} />
          <Metric label="Accuracy" value={`${accuracy}%`} />
          <Metric
            label="Points"
            value={`+${result.score}`}
            sub={result.multiplier != null && result.multiplier > 1 ? `${result.pointsRaw} × ${result.multiplier.toFixed(1)}` : undefined}
          />
        </div>

        {result.comboBrokenFrom != null && (
          <div className="mt-3 text-sm font-semibold text-muted">
            Combo broken at ×{result.comboBrokenFrom.toFixed(1)}
          </div>
        )}
      </div>

      {/* Address: click to open the map */}
      <button
        type="button"
        onClick={() => listing.map && setMapOpen(true)}
        disabled={!listing.map}
        tabIndex={visible ? 0 : -1}
        className={`card mt-4 flex w-full items-center justify-between gap-3 px-4 py-3 text-left ${listing.map ? "cursor-pointer" : "cursor-default"}`}
      >
        <div className="min-w-0 flex-1">
          <div className="eyebrow mb-0.5">Address</div>
          <div className="truncate text-[16px] font-extrabold leading-6 text-ink">{result.streetAddress}</div>
          <div className="truncate text-sm font-medium text-muted">
            {listing.neighborhood ? `${listing.neighborhood}, ` : ""}{listing.city}, {listing.state}
          </div>
        </div>
        {listing.map && (
          <div className="flex flex-shrink-0 items-center gap-1.5 rounded-[6px] bg-sky px-3 py-2 text-[13px] font-extrabold uppercase text-ink">
            <svg aria-hidden="true" width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            Map
          </div>
        )}
      </button>

      {mapOpen && listing.map && (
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
    </motion.section>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col items-center px-1 text-center">
      <span className="num text-[22px] leading-7 text-ink">{value}</span>
      {sub && <span className="num text-[13px] leading-4 text-muted">{sub}</span>}
      <span className="mt-0.5 text-xs font-semibold text-muted">{label}</span>
    </div>
  );
}
