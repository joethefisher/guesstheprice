"use client";

import Link from "next/link";
import { Confetti } from "@/components/Confetti";
import type { FinalMsg, PublicPlayer } from "@/lib/open-house/protocol";
import { finalHeadline, finalSummary, type StandingRow } from "@/lib/open-house/client/view-model";
import { Avatar, OpenHouseHeader } from "./parts";
import { fmtShort } from "@/lib/open-house/client/format";

interface Props {
  final: FinalMsg;
  players: PublicPlayer[];
  you: string | null;
  isHost: boolean;
  hostName: string | null;
  signedIn: boolean;
  onRematch: () => void;
  onLeave: () => void;
}

/**
 * Final standings (spec §3): the winner, a podium for the top 3, everyone else, a house-by-house
 * breakdown, "Play again" for the host and "Leave" for everyone.
 */
export function FinalView({ final, players, you, isHost, hostName, signedIn, onRematch, onLeave }: Props) {
  const sum = finalSummary(final, players, you);
  const iWon = sum.winners.some((w) => w.isMe) && (sum.winners[0]?.total ?? 0) > 0;
  const headline = finalHeadline(sum.winners);

  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <Confetti fire={iWon} />
      <OpenHouseHeader onExit={onLeave} />
      <main className="flex-1 w-full max-w-wide mx-auto px-4 md:px-7 pt-8 md:pt-12 pb-32 md:pb-14">
        <section className="text-center" data-testid="final">
          <div className="text-sm text-ink-mute mb-2">Final standings · {final.rounds.length} {final.rounds.length === 1 ? "house" : "houses"}</div>
          <h1 className="h1 md:text-display-l" data-testid="final-winner">
            {headline}
          </h1>
          {sum.winners[0] && sum.winners[0].total > 0 && <div className="tnum text-md text-ink-mute mt-3">{sum.winners[0].total} points</div>}
        </section>

        <Podium rows={sum.podium} />

        {sum.rest.length > 0 && (
          <ol className="m-0 p-0 list-none divide-y divide-rule border-y border-rule max-w-narrow mx-auto mt-6" start={4}>
            {sum.rest.map((r) => (
              <li key={r.playerId} className="flex items-center gap-3 py-3" data-testid="standing-row" data-name={r.name}>
                <span className="display tnum text-xl w-[2ch] text-right">{r.rank}</span>
                <Avatar name={r.name} me={r.isMe} size={32} />
                <span className="flex-1 font-semibold truncate">
                  {r.name}
                  {r.isMe && <span className="font-normal text-ink-mute"> (you)</span>}
                </span>
                <span className="tnum font-bold text-md">{r.total}</span>
              </li>
            ))}
          </ol>
        )}

        <section className="mt-12 md:mt-16 max-w-default mx-auto" aria-labelledby="oh-breakdown">
          <h2 id="oh-breakdown" className="h3 !mb-4">
            House by house
          </h2>
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0">
            <table className="w-full border-collapse text-left min-w-[480px]" data-testid="breakdown">
              <thead>
                <tr className="border-b border-rule">
                  <th className="py-2 pr-3 font-normal text-sm text-ink-mute">Player</th>
                  {sum.rounds.map((r) => (
                    <th key={r.n} className="py-2 px-2 font-normal align-bottom">
                      <div className="flex flex-col items-center gap-1.5">
                        {r.photoUrl ? (
                          <div className="w-14 h-10 rounded-[8px] bg-cream bg-cover bg-center" style={{ backgroundImage: `url(${r.photoUrl})` }} aria-hidden="true" />
                        ) : (
                          <div className="w-14 h-10 rounded-[8px] bg-cream" aria-hidden="true" />
                        )}
                        <span className="tnum text-xs text-ink-mute whitespace-nowrap">{fmtShort(r.actualPrice)}</span>
                      </div>
                    </th>
                  ))}
                  <th className="py-2 pl-3 font-normal text-sm text-ink-mute text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {sum.grid.map(({ row, scores }) => (
                  <tr key={row.playerId} className="border-b border-rule">
                    <td className="py-3 pr-3 font-semibold text-base whitespace-nowrap">
                      {row.name}
                      {row.isMe && <span className="font-normal text-ink-mute"> (you)</span>}
                    </td>
                    {sum.rounds.map((r, i) => {
                      const sc = scores[i];
                      return (
                        <td key={r.n} className={`py-3 px-2 text-center tnum text-base ${sc === null ? "text-ink-quiet" : "text-ink"}`}>
                          {sc === null ? <span title="Joined later">–</span> : sc}
                        </td>
                      );
                    })}
                    <td className="py-3 pl-3 text-right tnum font-bold text-md">{row.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-ink-mute mt-4 mb-0">
            {signedIn ? (
              "Saved to your profile."
            ) : (
              <>
                Playing as a guest.{" "}
                <Link href="/auth/signup" className="text-ink underline underline-offset-4">
                  Create an account
                </Link>{" "}
                to keep your scores next time.
              </>
            )}
          </p>
        </section>

        <div className="fixed md:static inset-x-0 bottom-0 z-20 bg-paper md:bg-transparent border-t border-rule md:border-0 px-4 md:px-0 pt-3 md:pt-10 pb-safe-plus [--pad:12px] md:pb-0 flex flex-col md:flex-row md:justify-center gap-2 md:gap-3">
          {isHost ? (
            <button type="button" className="btn btn-primary text-md md:min-w-[240px]" onClick={onRematch} data-testid="rematch">
              Play again
            </button>
          ) : (
            <p className="body text-ink-mute text-center m-0 py-2 md:py-4" data-testid="waiting-rematch">
              {hostName ? `${hostName} can start another game.` : "The host can start another game."}
            </p>
          )}
          <button type="button" className="btn btn-secondary text-md md:min-w-[160px]" onClick={onLeave} data-testid="leave">
            Leave
          </button>
        </div>
      </main>
    </div>
  );
}

function Podium({ rows }: { rows: StandingRow[] }) {
  if (rows.length === 0) return null;
  // Desktop order: 2nd, 1st, 3rd; the winner's column is raised.
  const order = rows.length >= 2 ? [rows[1], rows[0], rows[2]].filter(Boolean) : rows;
  return (
    <ol className="m-0 p-0 list-none mt-10 md:mt-14 grid gap-3 md:gap-6 md:grid-cols-3 md:items-end max-w-[820px] mx-auto" data-testid="podium">
      {order.map((r) => {
        const first = r.rank === 1;
        return (
          <li
            key={r.playerId}
            className={`flex md:flex-col items-center md:justify-end gap-4 md:gap-3 rounded-6 px-5 md:py-8 ${first ? "bg-cream py-4 md:pb-12 order-first md:order-none" : "py-2"}`}
            data-testid="podium-place"
            data-name={r.name}
            data-rank={r.rank}
          >
            <span className={`display tnum ${first ? "text-3xl text-accent" : "text-2xl text-ink"}`}>{r.rank}</span>
            <Avatar name={r.name} me={r.isMe} size={first ? 56 : 44} onCream={first} />
            <div className="flex-1 md:flex-none md:text-center min-w-0">
              <div className={`font-semibold truncate ${first ? "text-lg" : "text-md"}`}>
                {r.name}
                {r.isMe && <span className="font-normal text-ink-mute"> (you)</span>}
              </div>
            </div>
            <div className={`tnum font-bold ${first ? "text-xl" : "text-md"}`}>{r.total}</div>
          </li>
        );
      })}
    </ol>
  );
}
