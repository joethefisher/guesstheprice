"use client";

import { useEffect, useState } from "react";
import { getTodayET, formatCountdown } from "@/lib/daily/service";
import { FlapBoard, type FlapSize } from "@/components/brand/FlapBoard";
import { Bulb } from "@/components/brand/Bulbs";

// ─── DailyBadge ───────────────────────────────────────────────────────────────

interface DailyBadgeProps {
  dailyNumber: number;
  size?: "sm" | "md" | "lg";
  subtle?: boolean;
}

export function DailyBadge({ dailyNumber, size = "md", subtle = false }: DailyBadgeProps) {
  const big = size === "lg";
  const small = size === "sm";
  return (
    <div
      className="inline-flex flex-shrink-0 items-baseline gap-1.5 rounded-[3px]"
      style={{
        padding: big ? "5px 10px" : small ? "2px 7px" : "3px 8px",
        background: subtle ? "transparent" : "var(--night-surface)",
        color: "var(--night-ink)",
      }}
    >
      <span className="font-bold" style={{ fontSize: big ? 14 : small ? 11 : 12 }}>Daily</span>
      <span className="num" style={{ fontSize: big ? 20 : small ? 14 : 17, lineHeight: 1.1 }}>{dailyNumber}</span>
    </div>
  );
}

// ─── NextDailyCountdown ───────────────────────────────────────────────────────

interface NextDailyCountdownProps {
  size?: number;
  color?: string;
  /** Render as a small split-flap clock (B3), flipping once a second. */
  flap?: boolean;
  flapSize?: FlapSize;
}

export function NextDailyCountdown({
  size = 28,
  color = "var(--ink)",
  flap = false,
  flapSize = "md",
}: NextDailyCountdownProps) {
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    function compute() {
      const now = new Date();
      const todayET = getTodayET();
      // Get next midnight ET by parsing today's ET date + 1 day
      const todayDate = new Date(todayET + "T00:00:00Z");
      const tomorrowDate = new Date(todayDate.getTime() + 86_400_000);

      // Compute the actual UTC time of tomorrow's ET midnight
      // We use the real ET offset by comparing local time to ET
      const etNow = new Date(
        now.toLocaleString("en-US", { timeZone: "America/New_York" })
      );
      const etMidnight = new Date(etNow);
      etMidnight.setHours(24, 0, 0, 0);

      // Offset between local system time and ET
      const etOffsetMs = now.getTime() - etNow.getTime();
      const nextMidnightUTC = etMidnight.getTime() + etOffsetMs;

      const diff = Math.max(0, Math.floor((nextMidnightUTC - now.getTime()) / 1000));
      setSecondsLeft(diff);
    }

    compute();
    const id = setInterval(compute, 1000);
    return () => clearInterval(id);
  }, []);

  const { h, m, s } = formatCountdown(secondsLeft);
  const colonSize = size * 0.7;

  if (flap) {
    return <FlapBoard text={`${h}:${m}:${s}`} size={flapSize} label={`${h} hours ${m} minutes ${s} seconds`} />;
  }

  return (
    <span className="countdown" style={{ fontSize: size, color }}>
      <span>{h}</span>
      <span className="opacity-40" style={{ fontSize: colonSize }}>:</span>
      <span>{m}</span>
      <span className="opacity-40" style={{ fontSize: colonSize }}>:</span>
      <span>{s}</span>
    </span>
  );
}

// ─── Stage background primitives ─────────────────────────────────────────────
// B3: the daily is the one dark room. A flat, matte night surface: no
// gradient, no vignette, no spotlight cones, no grain.

export function StageBackground({ soft = false }: { soft?: boolean }) {
  void soft;
  return <div className="stage-bg" />;
}

/** Retired (B3 has no spotlights). Kept so call sites compile. */
export function SpotlightCones() {
  return null;
}

/** Retired (B3 is flat colour). Kept so call sites compile. */
export function GrainOverlay({ opacity = 0.3 }: { opacity?: number }) {
  void opacity;
  return null;
}

// ─── Bulbs row ────────────────────────────────────────────────────────────────

/** A row of drawn marquee bulbs. `lit[i]` false draws an unlit bulb. */
export function BulbRow({ count = 14, lit }: { count?: number; lit?: boolean[] }) {
  return (
    <div className="flex items-center gap-[12px]" aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <Bulb key={i} lit={lit ? !!lit[i] : true} size={12} />
      ))}
    </div>
  );
}

// ─── Night secondary button ───────────────────────────────────────────────────

export function GhostButton({
  children,
  onClick,
  style,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  style?: React.CSSProperties;
}) {
  return (
    <button
      className="btn"
      onClick={onClick}
      style={{ background: "var(--night-surface)", color: "var(--night-ink)", ...style }}
    >
      {children}
    </button>
  );
}

// ─── Night close/icon button ──────────────────────────────────────────────────

export function DarkIconButton({ onClick, label = "Close" }: { onClick?: () => void; label?: string }) {
  return (
    <button
      className="grid place-items-center transition-transform duration-[80ms] active:translate-y-[2px]"
      onClick={onClick}
      aria-label={label}
      style={{
        width: 44,
        height: 44,
        padding: 0,
        borderRadius: 10,
        background: "var(--night-surface)",
        color: "var(--night-ink)",
      }}
    >
      <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M5 5l14 14M19 5L5 19" />
      </svg>
    </button>
  );
}
