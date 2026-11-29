"use client";

import { motion, useAnimationControls, type MotionValue } from "framer-motion";
import { useEffect, type ReactNode } from "react";
import { BulbRing, type BulbState } from "./Bulbs";

/**
 * The FOR SALE sign (B3). A rectangle, radius 6, sign-red fill, 3px rail
 * edge, 2px cream inner border inset 6px. "FOR SALE" on the top line; below
 * it, where a real sign has its blank strip, the flap window holding the
 * price. Hangs from a white crossarm by two hooks. All motion is transform
 * (rotate around the hook line) or opacity.
 */

export type SoldMode = "none" | "slap" | "fade" | "on";

interface Props {
  /** The flap board (or any content) for the window. */
  board: ReactNode;
  /** SOLD rider: none, slap in (animated), fade in (reduced motion) or already on. */
  sold?: SoldMode;
  /** Delay before the slap starts, seconds. */
  soldDelay?: number;
  /** Final rider angle: -9, or -11 for a way-off guess. */
  soldAngle?: number;
  /** "arm": only the crossarm shows (game screen). "post": full post in the lawn. */
  mount?: "arm" | "post";
  /** Height of the post below the sign when mount="post", px. */
  postHeight?: number;
  /** Bulbs around the edge. */
  bulbs?: BulbState | null;
  bulbStepMs?: number;
  /** Sway angle while dragging (motion value, degrees). */
  sway?: MotionValue<number>;
  /** Increment to jolt the sign (the slap impact). */
  joltKey?: number;
  /** Increment to kick the sign (leading digit lands). */
  kickKey?: number;
  /** Seconds to wait before the jolt (lines up with the slap landing). */
  joltDelay?: number;
  /** Riders that hang under the sign. */
  riders?: ReactNode;
  /** Night surface: no noon shadows. */
  night?: boolean;
  /** Scale the whole sign down for small placements (share card, home). */
  compact?: boolean;
  /** Larger lettering for desktop placements. */
  large?: boolean;
  className?: string;
  testId?: string;
}

export function ForSaleSign({
  board,
  sold = "none",
  soldDelay = 0,
  soldAngle = -9,
  mount = "arm",
  postHeight = 56,
  bulbs = null,
  bulbStepMs = 30,
  sway,
  joltKey = 0,
  kickKey = 0,
  joltDelay = 0,
  riders,
  night = false,
  compact = false,
  large = false,
  className = "",
  testId,
}: Props) {
  const swing = useAnimationControls();

  useEffect(() => {
    if (!joltKey) return;
    swing.start({
      rotate: [0, 3, -2, 1, 0],
      transition: { duration: 0.48, delay: joltDelay, ease: "easeOut", times: [0, 0.2, 0.5, 0.75, 1] },
    });
  }, [joltKey, joltDelay, swing]);

  useEffect(() => {
    if (!kickKey) return;
    swing.start({ rotate: [0, 1.5, 0], transition: { duration: 0.2, ease: "easeOut" } });
  }, [kickKey, swing]);

  const shadow = night ? "none" : "var(--shadow-noon)";
  const pad = compact ? 10 : large ? 18 : 14;
  const forSaleSize = compact ? 20 : large ? 36 : 28;

  return (
    <div className={`relative flex flex-col items-center ${className}`} data-testid={testId}>
      {/* Crossarm (and the post when planted) */}
      <div className="relative w-full" style={{ height: 10 }}>
        <div
          className="absolute top-0 h-[8px] rounded-[2px]"
          style={{ left: mount === "post" ? 0 : "6%", right: "6%", background: "var(--surface)", boxShadow: night ? "none" : "0 2px 0 var(--noon)" }}
        />
      </div>

      {/* Sway wrapper (drag) > swing wrapper (jolt/kick) > sign */}
      <motion.div style={{ rotate: sway, transformOrigin: "50% 0%" }} className="relative">
        <motion.div animate={swing} style={{ transformOrigin: "50% 0%" }} className="relative flex flex-col items-center">
          {/* Hooks */}
          <div className="flex w-full justify-between px-[18px]" aria-hidden="true">
            <Hook night={night} />
            <Hook night={night} />
          </div>

          {/* The sign */}
          <div
            className="relative"
            style={{
              background: "var(--sign-red)",
              borderRadius: "var(--r-sign)",
              boxShadow: `inset 0 0 0 3px var(--sign-rail), ${shadow}`,
              padding: 6,
            }}
          >
            {/* grommets */}
            <span className="absolute left-[16px] top-[5px] h-[6px] w-[6px] rounded-full" style={{ background: "var(--sign-rail)" }} aria-hidden="true" />
            <span className="absolute right-[16px] top-[5px] h-[6px] w-[6px] rounded-full" style={{ background: "var(--sign-rail)" }} aria-hidden="true" />

            <div
              className="relative flex flex-col items-center"
              style={{ boxShadow: "inset 0 0 0 2px var(--sign-cream)", borderRadius: 3, padding: `${pad - 4}px ${pad}px ${pad}px` }}
            >
              <div
                className="relative select-none"
                style={{
                  color: "var(--sign-cream)",
                  fontWeight: 800,
                  fontSize: forSaleSize,
                  lineHeight: `${forSaleSize + 4}px`,
                  letterSpacing: "0.02em",
                  textTransform: "uppercase",
                  marginBottom: compact ? 6 : 8,
                }}
              >
                For sale
              </div>

              {/* Flap window */}
              <div
                className="relative flex items-center justify-center"
                style={{ background: "var(--flap-recess)", borderRadius: 4, padding: compact ? 4 : 6, minWidth: compact ? 150 : 200 }}
              >
                {board}
              </div>
            </div>

            {/* SOLD rider across the FOR SALE line, overhanging the left edge */}
            {sold !== "none" && (
              <SoldRider mode={sold} delay={soldDelay} angle={soldAngle} compact={compact} large={large} />
            )}

            {bulbs && <BulbRing state={bulbs} stepMs={bulbStepMs} size={compact ? 9 : 11} across={compact ? 10 : 12} down={compact ? 2 : 3} />}
          </div>

          {/* Riders hang under the sign */}
          {riders && <div className="flex w-full flex-col items-center">{riders}</div>}
        </motion.div>
      </motion.div>

      {mount === "post" && (
        <div
          aria-hidden="true"
          className="absolute"
          style={{ left: 0, top: 0, width: 10, bottom: 0, background: "var(--surface)", borderRadius: "2px 2px 0 0", boxShadow: night ? "none" : "2px 0 0 var(--noon)" }}
        />
      )}
      {mount === "post" && <div style={{ height: postHeight }} aria-hidden="true" />}
    </div>
  );
}

function Hook({ night }: { night: boolean }) {
  return (
    <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true" style={{ display: "block" }}>
      <path d="M5 0 V8 a3 3 0 1 1 -3 3" fill="none" stroke={night ? "var(--night-muted)" : "var(--muted)"} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

interface SoldProps {
  mode: SoldMode;
  delay?: number;
  angle?: number;
  compact?: boolean;
  large?: boolean;
}

export function SoldRider({ mode, delay = 0, angle = -9, compact = false, large = false }: SoldProps) {
  const size = compact ? 24 : large ? 44 : 34;
  const initial =
    mode === "slap"
      ? { scale: 1.5, rotate: -16, opacity: 0 }
      : mode === "fade"
        ? { scale: 1, rotate: angle, opacity: 0 }
        : false;
  const transition =
    mode === "slap"
      ? { delay, duration: 0.12, ease: [0.7, 0, 1, 1] as [number, number, number, number], opacity: { delay, duration: 0.04 } }
      : { delay, duration: 0.12 };
  return (
    <motion.div
      data-testid="sold-rider"
      initial={initial}
      animate={{ scale: 1, rotate: angle, opacity: 1 }}
      transition={transition}
      className="absolute z-10 select-none"
      style={{
        left: -10,
        top: compact ? 6 : 8,
        background: "var(--sold)",
        borderRadius: "var(--r-rider)",
        boxShadow: "inset 0 0 0 2px var(--on-sold), var(--shadow-rider)",
        color: "var(--on-sold)",
        fontWeight: 900,
        fontSize: size,
        lineHeight: `${size}px`,
        padding: compact ? "3px 12px" : "4px 18px",
        letterSpacing: "0.04em",
        textTransform: "uppercase",
        transformOrigin: "50% 50%",
      }}
    >
      Sold
    </motion.div>
  );
}

interface RiderProps {
  children: ReactNode;
  tone?: "white" | "hit" | "miss" | "sold" | "night";
  /** Drop and swing in (seconds delay). null = static. */
  dropDelay?: number | null;
  className?: string;
  testId?: string;
}

/** A small panel that hangs under the sign on two hooks. */
export function HangingRider({ children, tone = "white", dropDelay = null, className = "", testId }: RiderProps) {
  const tones: Record<string, { bg: string; fg: string; inset?: string }> = {
    white: { bg: "var(--surface)", fg: "var(--ink)" },
    night: { bg: "var(--night-surface)", fg: "var(--night-ink)" },
    hit: { bg: "var(--hit)", fg: "#FFFFFF" },
    miss: { bg: "var(--miss)", fg: "#FFFFFF" },
    sold: { bg: "var(--sold)", fg: "var(--on-sold)", inset: "inset 0 0 0 2px var(--on-sold)" },
  };
  const t = tones[tone];
  const animated = dropDelay != null;
  return (
    <motion.div
      data-testid={testId}
      initial={animated ? { y: -18, opacity: 0, rotate: 0 } : false}
      animate={animated ? { y: 0, opacity: 1, rotate: [0, 4, -2, 0] } : undefined}
      transition={
        animated
          ? {
              y: { delay: dropDelay!, duration: 0.2, ease: [0.55, 0, 1, 0.45] },
              opacity: { delay: dropDelay!, duration: 0.08 },
              rotate: { delay: dropDelay! + 0.2, duration: 0.3, ease: "easeOut" },
            }
          : undefined
      }
      className={`flex flex-col items-center ${className}`}
      style={{ transformOrigin: "50% 0%" }}
    >
      <div className="flex w-[70%] max-w-[180px] justify-between" aria-hidden="true">
        <span className="block h-[10px] w-[2px]" style={{ background: "var(--muted)" }} />
        <span className="block h-[10px] w-[2px]" style={{ background: "var(--muted)" }} />
      </div>
      <div
        className="text-center"
        style={{
          background: t.bg,
          color: t.fg,
          borderRadius: "var(--r-rider)",
          boxShadow: [t.inset, "var(--shadow-rider)"].filter(Boolean).join(", "),
          padding: "6px 14px",
          minWidth: 160,
        }}
      >
        {children}
      </div>
    </motion.div>
  );
}
