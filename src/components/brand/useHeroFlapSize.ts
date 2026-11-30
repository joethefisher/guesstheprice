"use client";

import { useMediaQuery } from "./useMediaQuery";
import type { FlapSize } from "./FlapBoard";

/**
 * Flap size for the hero sign: xxl on desktop, xl on phones, and the 26px
 * "lg" cell below 375px so the fixed-width sign fits a 360px screen.
 */
export function useHeroFlapSize(): FlapSize {
  const desktop = useMediaQuery("(min-width: 1024px)");
  const narrow = useMediaQuery("(max-width: 374px)");
  if (desktop) return "xxl";
  if (narrow) return "lg";
  return "xl";
}
