"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import type { BulbState } from "./Bulbs";

/**
 * B3 reveal beats (direction-b3.md, "Reveal, in beats").
 *
 * First round, 2.7s:
 *   0     LOCK IT IN pressed, controls drop away, your rider drops
 *   200   SOLD rider slaps (120ms), lands at 320 with a jolt; every cell spins
 *   600   cells settle right to left, one every 1000/(digits-1) ms
 *   ..    hold: the leading digit spins alone
 *   2200  leading digit lands, sign kicks, "11% under" flips into your rider
 *   2440  tier rider drops
 *   2700  NEXT HOUSE slides up
 * Rounds 2 to 5 use the 1.7s variant: settle every 120ms, hold 350ms.
 * Reduced motion: the final state, instantly.
 */
export interface RevealPlan {
  slapStart: number;
  slapLand: number;
  /** settle time for non-leading digit k, counted from the right (k=0 is the ones digit) */
  settle: number[];
  lead: number;
  resultFlip: number;
  tierDrop: number;
  nextIn: number;
  bulbFlashEnd: number;
  bulbChaseEnd: number;
  end: number;
}

export function planReveal(digits: number, repeat: boolean): RevealPlan {
  const slapStart = repeat ? 120 : 200;
  const slapLand = slapStart + 120;
  const settleStart = repeat ? 420 : 600;
  const others = Math.max(0, digits - 1);
  // First round: the non-leading digits land across 600..1400ms, i.e. one
  // every 1000/(digits-1) ms for a six-digit price. Repeat rounds: every 120ms.
  const interval = repeat ? 120 : others > 1 ? 800 / (others - 1) : 0;
  const settle = Array.from({ length: others }, (_, k) => Math.round(settleStart + k * interval));
  const lastSettle = settle.length ? settle[settle.length - 1] : settleStart;
  const lead = repeat ? lastSettle + 120 + 350 : 2200;
  const resultFlip = lead;
  const tierDrop = lead + 240;
  const nextIn = lead + (repeat ? 380 : 500);
  return {
    slapStart,
    slapLand,
    settle,
    lead,
    resultFlip,
    tierDrop,
    nextIn,
    bulbFlashEnd: lead + 620,
    bulbChaseEnd: lead + 1820,
    end: Math.max(nextIn + 160, lead + 1820),
  };
}

/**
 * Drives the reveal clock. Returns the elapsed beat time `t` (ms), which only
 * changes at beat boundaries (no per-frame re-render), plus `skip()` to jump
 * to the end state. `t` is -1 while inactive.
 */
export function useRevealClock(active: boolean, plan: RevealPlan | null, runKey: unknown) {
  const reduced = useReducedMotion() ?? false;
  const [t, setT] = useState(-1);
  const timers = useRef<number[]>([]);

  const clear = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  };

  useEffect(() => {
    clear();
    if (!active || !plan) {
      setT(-1);
      return;
    }
    if (reduced) {
      setT(Number.POSITIVE_INFINITY);
      return;
    }
    setT(0);
    const beats = new Set<number>([
      plan.slapStart,
      plan.slapLand,
      ...plan.settle,
      plan.lead,
      plan.tierDrop,
      plan.nextIn,
      plan.bulbFlashEnd,
      plan.bulbChaseEnd,
      plan.end,
    ]);
    Array.from(beats)
      .sort((a, b) => a - b)
      .forEach((b) => {
        timers.current.push(window.setTimeout(() => setT(b), b));
      });
    return clear;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, runKey, reduced]);

  const skip = useCallback(() => {
    clear();
    setT(Number.POSITIVE_INFINITY);
  }, []);

  return { t, skip, reduced, done: plan ? t >= plan.end : false, skipped: t === Number.POSITIVE_INFINITY };
}

/** Board text + per-cell spin flags at time t. */
export function boardAt(t: number, plan: RevealPlan, guessText: string, targetText: string): { text: string; spin: boolean[] } {
  if (t < plan.slapLand) return { text: guessText, spin: [] };
  const chars = Array.from(targetText);
  const digitIdx = chars.map((c, i) => (/\d/.test(c) ? i : -1)).filter((i) => i >= 0);
  const leadIdx = digitIdx[0];
  const spin = chars.map(() => false);
  // non-leading digits from the right
  const others = digitIdx.slice(1).reverse();
  others.forEach((ci, k) => {
    spin[ci] = t < (plan.settle[k] ?? plan.lead);
  });
  if (leadIdx != null) spin[leadIdx] = t < plan.lead;
  return { text: targetText, spin };
}

/** Bulb ring state for a bullseye at time t (null = no bulbs). */
export function bullseyeBulbs(t: number, plan: RevealPlan, isBullseye: boolean): BulbState | null {
  if (!isBullseye || t < plan.lead) return null;
  if (t === Number.POSITIVE_INFINITY) return "on";
  if (t < plan.bulbFlashEnd) return "flash";
  if (t < plan.bulbChaseEnd) return "chase";
  return "on";
}

export function digitCount(text: string): number {
  return Array.from(text).filter((c) => /\d/.test(c)).length;
}
