"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Wordmark } from "@/components/Wordmark";
import { Icon } from "@/components/Icons";
import { FlapBoard } from "@/components/brand/FlapBoard";
import { useSession } from "next-auth/react";
import type { LeaderboardResponse } from "@/app/api/leaderboard/route";

const TAB_LABELS = [
  { key: "scores", label: "High scores" },
  { key: "streaks", label: "Streaks" },
] as const;
type Tab = (typeof TAB_LABELS)[number]["key"];

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function LeaderboardPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const me = session?.user?.name ?? null;
  const [tab, setTab] = useState<Tab>("scores");
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/leaderboard")
      .then((r) => r.json())
      .then((d) => setData(d))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="min-h-screen bg-sky">
      <header className="mx-auto flex max-w-[1080px] items-center justify-between px-4 pt-4 md:px-10 md:pt-6">
        <Wordmark size={22} />
        <button className="btn-icon" aria-label="Close" onClick={() => router.push("/")}>
          <Icon.X size={18} />
        </button>
      </header>

      <div className="mx-auto max-w-default px-4 py-6 md:px-8 md:py-10">
        <motion.h1
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
          className="m-0 mb-5 text-[30px] font-extrabold leading-[34px] text-ink md:mb-7 md:text-[44px] md:leading-[48px]"
        >
          Who&apos;s the best price guesser?
        </motion.h1>

        {/* Tabs */}
        <div className="mb-5 inline-grid grid-cols-2 gap-1 rounded-[10px] bg-surface p-1 shadow-[0_3px_0_var(--noon)]" role="tablist" aria-label="Leaderboard">
          {TAB_LABELS.map(({ key, label }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`h-9 min-w-[120px] rounded-[7px] px-4 text-[13px] font-bold transition-colors duration-150 ${
                tab === key ? "bg-ink text-sign-cream" : "text-muted hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {loading && (
          <div className="card divide-y divide-rule">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="h-[60px]" style={{ opacity: 1 - i * 0.15 }} />
            ))}
          </div>
        )}

        {!loading && tab === "scores" && (data?.highScores?.length ?? 0) > 0 && (
          <Board
            rows={(data?.highScores ?? []).map((e) => ({
              rank: e.rank,
              username: e.username,
              sub: formatDate(e.completedAt),
              value: e.score.toLocaleString("en-US"),
            }))}
            me={me}
            valueLabel="Score"
          />
        )}
        {!loading && tab === "streaks" && (data?.streaks?.length ?? 0) > 0 && (
          <Board
            rows={(data?.streaks ?? []).map((e) => ({
              rank: e.rank,
              username: e.username,
              sub: `${e.played.toLocaleString()} days played`,
              value: String(e.bestStreak),
            }))}
            me={me}
            valueLabel="Best streak"
          />
        )}

        {!loading && tab === "scores" && (data?.highScores?.length ?? 0) === 0 && (
          <EmptyState message="No scores yet. Play a game to get on the board." />
        )}
        {!loading && tab === "streaks" && (data?.streaks?.length ?? 0) === 0 && (
          <EmptyState message="No streaks yet. Play the daily to build yours." />
        )}
      </div>
    </div>
  );
}

interface Row {
  rank: number;
  username: string;
  sub: string;
  value: string;
}

/**
 * The daylight board (B3, from B's departures table): a white card with
 * hairline rows. Top three ranks are small sign-red blocks with cream
 * numerals; everyone else plain ink. Score in md flap cells (20x32, 26px
 * digits; the spec's 14x22 cells were unreadable). Rows flip in
 * from the top at a 40ms stagger. Your row gets a 4px ink bar and a "You" tag.
 */
function Board({ rows, me, valueLabel }: { rows: Row[]; me: string | null; valueLabel: string }) {
  const width = Math.max(...rows.map((r) => r.value.length));
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between border-b border-rule px-4 py-2 text-xs font-semibold text-muted">
        <span>Player</span>
        <span>{valueLabel}</span>
      </div>
      <ol className="m-0 list-none divide-y divide-rule p-0" style={{ perspective: 600 }}>
        {rows.map((e, i) => {
          const isMe = !!me && e.username === me;
          return (
            <motion.li
              key={e.username}
              initial={{ rotateX: -90, opacity: 0 }}
              animate={{ rotateX: 0, opacity: 1 }}
              transition={{ duration: 0.2, delay: i * 0.04, ease: [0.2, 0.8, 0.2, 1] }}
              className="relative grid items-center gap-3 px-4 py-3"
              style={{ gridTemplateColumns: "36px 1fr auto", transformOrigin: "50% 0%" }}
            >
              {isMe && <span className="absolute bottom-0 left-0 top-0 w-[4px] bg-ink" aria-hidden="true" />}
              <RankBlock rank={e.rank} />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[15px] font-semibold text-ink">@{e.username}</span>
                  {isMe && <span className="rounded-[3px] bg-ink px-1.5 text-[11px] font-bold leading-[18px] text-sign-cream">You</span>}
                </div>
                <div className="text-xs font-medium text-muted">{e.sub}</div>
              </div>
              <FlapBoard text={e.value.padStart(width, " ")} size="md" label={`${valueLabel} ${e.value}`} />
            </motion.li>
          );
        })}
      </ol>
    </div>
  );
}

function RankBlock({ rank }: { rank: number }) {
  if (rank <= 3) {
    return (
      <span
        className="num grid h-[30px] w-[30px] place-items-center rounded-[3px] text-[19px] leading-none"
        style={{ background: "var(--sign-red)", color: "var(--sign-cream)", boxShadow: "inset 0 0 0 2px var(--sign-rail)" }}
        aria-label={`Rank ${rank}`}
      >
        {rank}
      </span>
    );
  }
  return (
    <span className="num w-[30px] text-center text-[19px] leading-none text-ink" aria-label={`Rank ${rank}`}>
      {rank}
    </span>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="card px-6 py-12 text-center text-base font-medium text-muted">
      {message}
    </div>
  );
}
