"use client";

import { Icon } from "./Icons";
import { comboMultiplier } from "@/lib/game";

/** Fact: value in Archivo, label beneath in Montserrat SemiBold. */
export function Stat({
  icon: IconComp,
  label,
  value,
  night = false,
}: {
  icon: React.ComponentType<{ size?: number }>;
  label: string;
  value: string | number;
  night?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-[2px] px-1 text-center">
      <span className="flex items-center gap-[5px]">
        <span className={night ? "text-night-muted" : "text-muted"} aria-hidden="true">
          <IconComp size={14} />
        </span>
        <span className={`num text-[20px] leading-6 ${night ? "text-night-ink" : "text-ink"}`}>{value}</span>
      </span>
      <span className={`text-xs font-semibold ${night ? "text-night-muted" : "text-muted"}`}>{label}</span>
    </div>
  );
}

/** The B3 facts row: columns with hairline dividers. */
export function FactsRow({ children, night = false, className = "" }: { children: React.ReactNode; night?: boolean; className?: string }) {
  return (
    <div
      className={`grid auto-cols-fr grid-flow-col divide-x ${night ? "divide-night-hairline" : "divide-hairline/60"} ${className}`}
    >
      {children}
    </div>
  );
}

export function StreakFlame({ count }: { count: number }) {
  return (
    <div className="inline-flex items-center gap-[6px] rounded-[6px] bg-surface px-[9px] py-[3px] text-ink shadow-[0_3px_0_var(--noon)]" aria-label={`${count} game streak`}>
      <span className="text-muted" aria-hidden="true">
        <Icon.Flame size={14} />
      </span>
      <span className="num text-[17px] leading-5">{count}</span>
    </div>
  );
}

/** Round counter "2 / 5" in Archivo. Reads as "Round 2 / 5". */
export function RoundPill({ current, total }: { current: number; total: number }) {
  return (
    <div className="inline-flex items-baseline gap-[6px] text-ink">
      <span className="text-xs font-semibold text-muted">Round</span>
      <span className="num text-[22px] leading-6">
        <span>{current}</span>
        <span className="text-muted"> / {total}</span>
      </span>
    </div>
  );
}

export function ComboFlame({ combo }: { combo: number }) {
  if (combo < 2) return null;
  const multiplier = comboMultiplier(combo);
  return (
    <div
      className="inline-flex items-center gap-[6px] rounded-[6px] bg-ink px-[9px] py-[3px] text-sign-cream"
      style={{ animation: "comboPulse 200ms ease-out 1" }}
      aria-label={`Combo multiplier ${multiplier.toFixed(1)}`}
    >
      <Icon.Flame size={14} />
      <span className="num text-[17px] leading-5">×{multiplier.toFixed(1)}</span>
    </div>
  );
}

/** Tier label + tone. Bullseye is yellow, close tiers green, misses slate. */
export const TIER_RIDER: Record<string, { label: string; tone: "sold" | "hit" | "miss" }> = {
  expert: { label: "Bullseye", tone: "sold" },
  nailed: { label: "Nailed it", tone: "hit" },
  solid: { label: "Close", tone: "hit" },
  ballpark: { label: "Ballpark", tone: "miss" },
  off: { label: "Way off", tone: "miss" },
  yikes: { label: "Way off", tone: "miss" },
};

export function TierBadge({ tier }: { tier: string }) {
  const c = TIER_RIDER[tier] ?? TIER_RIDER.off;
  const bg = c.tone === "sold" ? "bg-sign-sold text-sign-rail" : c.tone === "hit" ? "bg-hit text-white" : "bg-miss text-white";
  return (
    <div className={`inline-flex rounded-[3px] px-[10px] py-[3px] text-[13px] font-extrabold uppercase leading-5 tracking-[0.02em] ${bg}`}>
      {c.label}
    </div>
  );
}
