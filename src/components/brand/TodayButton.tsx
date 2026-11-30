"use client";

import { Bulb } from "./Bulbs";
import { Icon } from "../Icons";

const BULBS = 10;

/**
 * "TODAY'S HOUSE": the night-coloured door into the daily. Night fill,
 * cream text, a row of small lit bulbs along its whole top edge, and the
 * daily number in Archivo on the right ("204"). Once today's daily is
 * played the streak count replaces the number.
 */
export function TodayButton({
  onClick,
  streak,
  dailyNumber,
  className = "",
}: {
  onClick: () => void;
  streak?: number | null;
  dailyNumber?: number | null;
  className?: string;
}) {
  const played = streak != null && streak > 0;
  return (
    <button
      onClick={onClick}
      className={`btn relative ${className}`}
      style={{ background: "var(--night)", color: "var(--night-ink)", boxShadow: "var(--shadow-noon)" }}
    >
      <span className="pointer-events-none absolute inset-x-[12px] top-0 flex -translate-y-1/2 justify-between" aria-hidden="true">
        {Array.from({ length: BULBS }, (_, i) => (
          <Bulb key={i} lit size={10} />
        ))}
      </span>
      <span>Today&apos;s house</span>
      {played ? (
        <span className="num inline-flex items-center gap-1 rounded-[3px] px-[6px] text-[17px] leading-6" style={{ background: "var(--night-surface)" }} aria-label={`${streak} day streak`}>
          <Icon.Flame size={12} />
          {streak}
        </span>
      ) : dailyNumber != null ? (
        <span className="num inline-flex items-center rounded-[3px] px-[6px] text-[17px] leading-6" style={{ background: "var(--night-surface)" }} aria-label={`Daily ${dailyNumber}`}>
          {dailyNumber}
        </span>
      ) : null}
    </button>
  );
}
