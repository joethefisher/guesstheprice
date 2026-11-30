"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { NumberTicker } from "@/components/NumberTicker";
import { TierBadge } from "@/components/GameChips";
import type { PublicPlayer, RevealMsg, RoundListing } from "@/lib/open-house/protocol";
import { REVEAL_MS } from "@/lib/open-house/protocol";
import { closestHeadline, labelSpan, labelWidthPx, priceAxis, resultRows, revealStage, type ResultRow } from "@/lib/open-house/client/view-model";
import { fmtShort } from "@/lib/open-house/client/format";
import { Avatar, DeadlineBar } from "./parts";
import { PillTab } from "./RoundView";
import { Scoreboard } from "./Scoreboard";
import { useNow } from "./useNow";

interface Props {
  reveal: RevealMsg;
  listing: RoundListing | null;
  total: number;
  players: PublicPlayer[];
  you: string | null;
  offset: number;
  isHost: boolean;
  onNext: () => void;
}

/**
 * Reveal n (spec §3): the list price and address, every player's guess on one price axis with
 * the actual price, each player's score and tier, the round's closest guess, then the updated
 * standings. A 10 s auto-advance bar; the host can skip. Everything here comes from the server's
 * `reveal` message: the client computes no score.
 *
 * A modal dialog: focus moves into it when it opens, and the page behind it is `inert` (the
 * caller wraps it in <Inert>), so neither Tab nor a screen reader reaches the round underneath.
 */
export function RevealView({ reveal, listing, total, players, you, offset, isHost, onNext }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  const now = useNow(200);
  const auto = revealStage(reveal, offset, now);
  const [picked, setPicked] = useState<"round" | "standings" | null>(null);
  const stage = picked ?? auto;
  const remaining = Math.max(0, reveal.nextAt - (now + offset));
  const last = reveal.n >= total;
  const rows = resultRows(reveal, players, you);
  const winners = rows.filter((r) => r.winner);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-55" style={{ backdropFilter: "blur(14px) saturate(140%)" }}>
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`oh-reveal-${reveal.n}`}
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.36, ease: [0.32, 0.72, 0, 1] }}
        className="grain relative overflow-hidden bg-paper rounded-7 w-full max-w-default mx-3 md:mx-6 shadow-modal max-h-[92dvh] flex flex-col focus:outline-none"
        data-testid="reveal"
        data-stage={stage}
      >
        <div className="flex items-center justify-between gap-3 px-5 md:px-10 pt-3.5 md:pt-6">
          <h2 id={`oh-reveal-${reveal.n}`} className="text-sm font-normal text-ink-mute tnum m-0">
            House {reveal.n} of {total}<span className="sr-only">: the reveal</span>
          </h2>
          <div className="flex gap-1" role="tablist" aria-label="Reveal">
            {(["round", "standings"] as const).map((s) => (
              <PillTab key={s} selected={stage === s} onClick={() => setPicked(s)}>
                {s === "round" ? "This house" : "Standings"}
              </PillTab>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 md:px-10 pt-5 md:pt-6 pb-4">
          {stage === "round" ? (
            <RoundResultBody reveal={reveal} listing={listing} rows={rows} players={players} you={you} winners={winners} />
          ) : (
            <>
              <h2 className="h2 !mb-5">{last ? "Final house done" : `Standings after house ${reveal.n}`}</h2>
              <Scoreboard standings={reveal.standings} players={players} you={you} />
            </>
          )}
        </div>

        <div className="px-5 md:px-10 pt-3 pb-5 md:pb-8 border-t border-rule">
          <DeadlineBar frac={1 - remaining / REVEAL_MS} label="Time until the next house" />
          <div className="flex items-center justify-between gap-3 mt-3">
            <span className="text-sm text-ink-mute tnum" data-testid="next-in">
              {last ? "Final standings" : "Next house"} in {Math.ceil(remaining / 1000)} s
            </span>
            {isHost && (
              <button type="button" className="btn btn-primary text-base !py-3" onClick={onNext} data-testid="next">
                {last ? "See final standings" : "Next house"} <span aria-hidden="true">→</span>
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

function RoundResultBody({
  reveal,
  listing,
  rows,
  players,
  you,
  winners,
}: {
  reveal: RevealMsg;
  listing: RoundListing | null;
  rows: ResultRow[];
  players: PublicPlayer[];
  you: string | null;
  winners: ResultRow[];
}) {
  return (
    <>
      <div className="text-sm text-ink-mute mb-1">List price</div>
      <div className="text-display-l leading-none text-accent" data-testid="actual-price" data-value={reveal.actualPrice}>
        <NumberTicker value={reveal.actualPrice} duration={900} className="display" />
      </div>
      <div className="mt-3">
        <div className="font-semibold text-base">{reveal.streetAddress}</div>
        {listing && (
          <div className="text-sm text-ink-mute">
            {listing.neighborhood ? `${listing.neighborhood}, ` : ""}
            {listing.city}, {listing.state}
          </div>
        )}
      </div>

      <PriceAxis reveal={reveal} players={players} you={you} />

      <h3 className="h3 !mt-2 !mb-3" data-testid="round-winner">
        {closestHeadline(winners)}
      </h3>
      <ul className="m-0 p-0 list-none divide-y divide-rule border-y border-rule" data-testid="round-results">
        {rows.map((r) => (
          <li key={r.playerId} className="flex items-center gap-3 py-3" data-testid="result-row" data-name={r.name}>
            <Avatar name={r.name} me={r.isMe} size={32} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-base truncate">
                {r.name}
                {r.isMe && <span className="font-normal text-ink-mute"> (you)</span>}
              </div>
              <div className="text-sm text-ink-mute tnum">
                {r.guess === null ? "No guess" : `Guessed ${fmtShort(r.guess)}${r.errorPct !== null ? ` · off by ${Math.round(r.errorPct * 100)}%` : ""}`}
              </div>
            </div>
            {r.tier && (
              <span className="hidden sm:block">
                <TierBadge tier={r.tier} />
              </span>
            )}
            <span className={`tnum font-bold text-md w-[3.5ch] text-right ${r.score > 0 ? "text-ink" : "text-ink-quiet"}`} data-testid="result-score">
              +{r.score}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Every guess and the list price on one log-scale axis (spec §3). */
export function PriceAxis({ reveal, players, you }: { reveal: RevealMsg; players: PublicPlayer[]; you: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(200, el.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const axis = priceAxis(reveal, players, you, width, fmtShort);
  const LANE = 24;
  const FIRST = 16;
  const flagW = labelWidthPx("", fmtShort(reveal.actualPrice));
  const [flagLeft] = labelSpan(axis.actualPos * width, flagW, width);
  return (
    <div ref={ref} className="relative mt-8 mb-7 select-none" data-testid="price-axis" aria-label="Where everyone's guess landed">
      <div className="relative h-7">
        <div className="absolute bottom-1.5 tnum text-sm font-bold text-accent whitespace-nowrap" style={{ left: flagLeft, width: flagW, textAlign: "center" }}>
          {fmtShort(reveal.actualPrice)}
        </div>
      </div>
      <div className="relative h-[14px] rounded-pill bg-cream" style={{ boxShadow: "inset 0 1px 2px rgba(0,0,0,0.08)" }}>
        <div className="absolute -top-2.5 -bottom-2.5 w-[3px] rounded-pill bg-accent z-[4]" style={{ left: `${axis.actualPos * 100}%`, transform: "translateX(-50%)" }} />
        {axis.marks.map((m, i) => (
          <motion.span
            key={m.playerId}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.25 + i * 0.08, duration: 0.3 }}
            className="absolute top-1/2 rounded-pill ring-2 ring-paper"
            style={{ left: `calc(${m.pos * 100}% - 13px)`, marginTop: -13, zIndex: m.isMe ? 3 : 2 }}
          >
            <Avatar name={m.name === "You" ? (players.find((p) => p.id === you)?.name ?? "You") : m.name} me={m.isMe} size={26} />
          </motion.span>
        ))}
      </div>
      <div className="relative" style={{ height: FIRST + axis.lanes * LANE }}>
        {axis.marks.map((m) => {
          const w = labelWidthPx(m.name, fmtShort(m.value));
          const [left] = labelSpan(m.pos * width, w, width);
          const top = FIRST - 4 + m.lane * LANE;
          return (
            <div key={m.playerId}>
              {m.lane > 0 && <div className="absolute w-px bg-ink-12" style={{ left: m.pos * width, top: 6, height: top - 4 }} />}
              <div className="absolute whitespace-nowrap text-center" style={{ left, top, width: w }} data-testid="axis-label">
                <span className={`text-sm font-semibold ${m.isMe ? "text-ink" : "text-ink-soft"}`}>{m.name}</span>{" "}
                <span className="text-sm text-ink-mute tnum">{fmtShort(m.value)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
