"use client";

import type { PublicPlayer, Standing } from "@/lib/open-house/protocol";
import { standingRows } from "@/lib/open-house/client/view-model";
import { Avatar } from "./parts";

/** Standings (spec §3): rank, player, the last round's points, total. Ties share a rank. */
export function Scoreboard({ standings, players, you }: { standings: Standing[]; players: PublicPlayer[]; you: string | null }) {
  const rows = standingRows(standings, players, you);
  return (
    <ol className="m-0 p-0 list-none divide-y divide-rule border-y border-rule" data-testid="scoreboard">
      {rows.map((r) => (
        <li key={r.playerId} className={`flex items-center gap-3 py-3 ${r.left ? "opacity-55" : ""}`} data-testid="standing-row" data-name={r.name} data-total={r.total}>
          <span className={`display tnum text-xl w-[2ch] text-right ${r.rank === 1 ? "text-accent" : "text-ink"}`}>{r.rank}</span>
          <Avatar name={r.name} me={r.isMe} size={32} dim={!r.connected && !r.left} />
          <span className="min-w-0 flex-1 font-semibold text-base truncate">
            {r.name}
            {r.isMe && <span className="font-normal text-ink-mute"> (you)</span>}
            {r.left && <span className="font-normal text-ink-mute"> (left)</span>}
          </span>
          {r.lastRound !== null && <span className="tnum text-sm text-ink-mute">+{r.lastRound}</span>}
          <span className="tnum font-bold text-md w-[5ch] text-right">{r.total}</span>
        </li>
      ))}
    </ol>
  );
}
