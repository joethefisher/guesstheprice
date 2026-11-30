"use client";

import { useEffect, useState } from "react";
import type { ErrorCode } from "@/lib/open-house/protocol";

/** What a player sees for a refused action. Codes not listed here stay silent. */
export const ERROR_COPY: Partial<Record<ErrorCode, string>> = {
  not_enough_players: "You need at least 2 players to start.",
  deal_failed: "Couldn't deal the houses. Try starting again.",
  too_late: "Time was up before your guess arrived.",
  slow_down: "Too many changes at once. Give it a second.",
  teams_unavailable: "Teams aren't available yet.",
  not_host: "Only the host can do that.",
  no_such_player: "That player isn't here any more.",
};

export function ErrorToast({ error }: { error: { code: ErrorCode; message: string; seq: number } | null }) {
  const [shown, setShown] = useState<{ text: string; seq: number } | null>(null);
  useEffect(() => {
    if (!error) return;
    const text = ERROR_COPY[error.code];
    if (!text) return;
    setShown({ text, seq: error.seq });
    const t = setTimeout(() => setShown((s) => (s?.seq === error.seq ? null : s)), 4_000);
    return () => clearTimeout(t);
  }, [error]);
  if (!shown) return null;
  return (
    <div className="fixed left-1/2 -translate-x-1/2 bottom-24 md:bottom-8 z-[80] rounded-pill bg-ink text-paper text-sm font-semibold px-5 py-3 shadow-modal max-w-[92vw] text-center" role="status" data-testid="toast">
      {shown.text}
    </div>
  );
}
