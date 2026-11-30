"use client";

import { useEffect, useState } from "react";

/** Date.now(), re-rendered every `everyMs` while `active` (countdowns, deadline bars). */
export function useNow(everyMs = 250, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs, active]);
  return now;
}
