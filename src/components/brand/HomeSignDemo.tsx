"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { ForSaleSign } from "./ForSaleSign";
import { FlapBoard, boardPrice, type FlapSize } from "./FlapBoard";
import { useMediaQuery } from "./useMediaQuery";
import { planReveal, useRevealClock, boardAt, digitCount } from "./revealTimeline";

export interface DemoHouse {
  photoUrl: string;
  city: string;
  state: string;
  neighborhood: string | null;
  price: number;
}

const UNKNOWN = "$???,???";

/**
 * The home page performs the reveal: the sign reads FOR SALE "$???,???";
 * after 1.2s SOLD slaps on and the real price flips in, leading digit last.
 * It holds for 4s, peels off and repeats with the next house, three houses
 * in total, then rests. `onHouse` tells the flyer which house to show.
 */
export function useHomeDemo(houses: DemoHouse[]) {
  const reduced = useReducedMotion() ?? false;
  const [i, setI] = useState(0);
  const [sold, setSold] = useState(false);
  const [run, setRun] = useState(0);
  const house = houses[i] ?? null;
  const target = house ? boardPrice(house.price) : UNKNOWN;
  const plan = house ? planReveal(digitCount(target), false) : null;
  const clock = useRevealClock(sold, plan, run);

  // FOR SALE for 1.2s, then the slap.
  useEffect(() => {
    if (!house) return;
    if (reduced) {
      setSold(true);
      return;
    }
    if (sold) return;
    const id = window.setTimeout(() => {
      setSold(true);
      setRun((r) => r + 1);
    }, 1200);
    return () => window.clearTimeout(id);
  }, [house, sold, reduced]);

  // Hold 4s after the reveal ends, then peel and move to the next house.
  useEffect(() => {
    if (!sold || !plan || reduced) return;
    if (!clock.done) return;
    if (i >= Math.min(houses.length, 3) - 1) return; // rest on the last one
    const id = window.setTimeout(() => {
      setSold(false);
      setI((n) => n + 1);
    }, 4000);
    return () => window.clearTimeout(id);
  }, [sold, plan, clock.done, i, houses.length, reduced]);

  const board = sold && plan && clock.t >= 0 ? boardAt(clock.t, plan, UNKNOWN, target) : { text: UNKNOWN, spin: [] as boolean[] };
  return { house, sold, run, plan, reduced, board, t: clock.t, target };
}

interface SignProps {
  demo: ReturnType<typeof useHomeDemo>;
  compact?: boolean;
  large?: boolean;
  postHeight?: number;
  night?: boolean;
  className?: string;
}

export function HomeSign({ demo, compact = false, large = false, postHeight = 40, night = false, className = "" }: SignProps) {
  const { sold, plan, reduced, board, run, house } = demo;
  const narrow = useMediaQuery("(max-width: 374px)");
  const flapSize: FlapSize = compact ? "md" : large ? "xxl" : narrow ? "lg" : "xl";
  return (
    <ForSaleSign
      key={house?.photoUrl ?? "none"}
      testId="home-sign"
      className={className}
      mount="post"
      postHeight={postHeight}
      compact={compact}
      large={large}
      flapSize={flapSize}
      night={night}
      sold={sold ? (reduced ? "on" : "slap") : "none"}
      soldDelay={plan && sold ? plan.slapStart / 1000 : 0}
      joltKey={sold && !reduced ? run : 0}
      joltDelay={plan ? plan.slapLand / 1000 : 0}
      board={
        <FlapBoard
          text={board.text}
          spin={board.spin}
          size={flapSize}
          label={sold && house ? `Sold sign, listed at ${demo.target}` : "For sale, price hidden"}
        />
      }
    />
  );
}
