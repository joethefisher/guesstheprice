"use client";

import { Bulb } from "./Bulbs";

/**
 * "TODAY'S HOUSE": the night-coloured door into the daily. Night fill,
 * cream text, three small lit bulbs along its top edge. Shows the streak
 * count in Archivo once the daily has been played.
 */
export function TodayButton({ onClick, streak, className = "" }: { onClick: () => void; streak?: number | null; className?: string }) {
  return (
    <button
      onClick={onClick}
      className={`btn relative ${className}`}
      style={{ background: "var(--night)", color: "var(--night-ink)", boxShadow: "var(--shadow-noon)" }}
    >
      <span className="pointer-events-none absolute left-1/2 top-0 flex -translate-x-1/2 -translate-y-1/2 gap-[10px]" aria-hidden="true">
        <Bulb lit size={13} />
        <Bulb lit size={13} />
        <Bulb lit size={13} />
      </span>
      <span>Today&apos;s house</span>
      {streak != null && streak > 0 && (
        <span className="num ml-1 inline-flex items-center rounded-[3px] px-[6px] text-[17px] leading-6" style={{ background: "var(--night-surface)" }} aria-label={`${streak} day streak`}>
          {streak}
        </span>
      )}
    </button>
  );
}
