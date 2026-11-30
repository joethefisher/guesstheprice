"use client";

import { useState, useCallback } from "react";
import { motion } from "framer-motion";
import { buildShareText, buildShareUrl } from "@/lib/daily/service";
import { accuracyShareTone, SHARE_COLOR_NIGHT } from "@/lib/share-grid";
import type { DailyResult, DailyStorage, SharePayload } from "@/lib/daily/service";
import type { ListingPublic } from "@/lib/game";

interface Props {
  result: DailyResult;
  storage: DailyStorage;
  dailyNumber: number;
  listing: ListingPublic;
  onClose: () => void;
}

function formatPrice(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${n}`;
}

// Share squares, same map as every share surface: yellow bullseye, green
// close, slate miss (src/lib/share-grid.ts).
function accuracyColor(v: number): string {
  return SHARE_COLOR_NIGHT[accuracyShareTone(v)];
}

export function DailyShare({ result, storage, dailyNumber, listing, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const sharePayload: SharePayload = {
    n: dailyNumber,
    a: result.accuracy,
    s: storage.currentStreak,
    h: storage.history.slice(-7),
    c: result.city,
    t: result.state,
    d: storage.lastPlayedDateET ?? "",
  };

  const shareUrl = typeof window !== "undefined" ? buildShareUrl(sharePayload) : "";

  const shareText = buildShareText(
    dailyNumber,
    result.accuracy,
    result.bucket,
    storage.currentStreak,
    storage.history,
    shareUrl
  );

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement("textarea");
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    }
  }

  const handleCopy = useCallback(async () => {
    await copyToClipboard(shareText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [shareText]);

  const handleCopyLink = useCallback(async () => {
    await copyToClipboard(shareUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }, [shareUrl]);

  // Last 7 days of history for emoji grid
  const recent = storage.history.slice(-7);
  const photoUrl = listing.photos?.[0]?.url ?? result.photoUrl ?? null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2 }}
      onClick={onClose}
      className="absolute inset-0 z-40 grid place-items-center"
      style={{
        background: "rgba(20,23,28,0.85)",
      }}
    >
      <motion.div
        initial={{ scale: 0.94, opacity: 0, y: 12 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.94, opacity: 0, y: 12 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="w-[calc(100vw-24px)] max-w-[480px] rounded-[10px] overflow-hidden"
        style={{ background: "var(--night-surface)" }}
      >
        {/* Photo strip */}
        {photoUrl && (
          <div
            className="h-40 relative bg-cover bg-center"
            style={{ backgroundImage: `url(${photoUrl})` }}
          >

            {/* Accuracy badge: a rider on the photo's lower edge strip */}
            <div className="absolute bottom-0 left-0 flex items-end gap-1 rounded-tr-[6px] px-3 pt-1" style={{ background: "var(--night-surface)" }}>
              <div
                className="display tnum text-display-l leading-none tracking-[-0.03em]"
                style={{
                  color: "var(--night-ink)",
                }}
              >
                {result.accuracy}
              </div>
              <div className="text-lg text-paper-60 pb-2">%</div>
            </div>
            {/* Daily number */}
            <div
              className="absolute top-4 right-[18px] px-3 py-[5px] rounded-[3px] text-xs font-bold tracking-[0.1em] text-night-ink"
              style={{
                background: "var(--night-surface)",
                
              }}
            >
              Daily {dailyNumber}
            </div>
          </div>
        )}

        <div className="px-6 pt-5 pb-6">
          {/* Address */}
          <div className="mb-4">
            <div className="display text-md text-night-ink">
              {result.streetAddress}
            </div>
            <div className="text-sm text-paper-60 mt-0.5">
              {result.city}, {result.state}
            </div>
          </div>

          {/* Guess vs actual */}
          <div className="grid grid-cols-2 gap-2 mb-4">
            {[
              { l: "Your guess", v: formatPrice(result.guess) },
              { l: "List price", v: formatPrice(result.actual), accent: true },
            ].map((s, i) => (
              <div
                key={i}
                className="px-3 py-2.5 rounded-[10px] bg-paper-08"
                
              >
                <div className="eyebrow text-xs text-paper-40 mb-1">
                  {s.l}
                </div>
                <div className={`display tnum text-lg ${s.accent ? "text-night-ink" : "text-night-ink"}`}>
                  {s.v}
                </div>
              </div>
            ))}
          </div>

          {/* 7-day emoji grid */}
          <div
            className="mb-4 py-3 px-3.5 rounded-2 bg-paper-08"
            
          >
            <div className="eyebrow text-xs text-paper-40 mb-2.5">
              Last 7 days
            </div>
            <div className="flex gap-1 items-center">
              {recent.map((v, i) => {
                const isToday = i === recent.length - 1;
                const bg = v == null ? "rgba(247,244,238,0.08)" : accuracyColor(v);
                return (
                  <div
                    key={i}
                    className="flex-1 h-7 rounded-[5px] grid place-items-center text-sm transition-all duration-200"
                    style={{
                      background: bg,
                      boxShadow: isToday ? "0 0 0 2px var(--bulb-lit)" : "none",
                    }}
                    title={v != null ? `${v}%` : "Missed"}
                  >
                    {v == null ? "·" : ""}
                  </div>
                );
              })}
            </div>
            {storage.currentStreak > 0 && (
              <div className="mt-2 text-xs text-paper-40 text-right">
                {storage.currentStreak} day streak
              </div>
            )}
          </div>

          {/* Share text preview */}
          <div
            className="mb-4 py-2.5 px-3 rounded-[10px] bg-[rgba(247,244,238,0.04)] num text-sm leading-[1.7] text-paper-60 whitespace-pre-wrap [overflow-wrap:anywhere]"
            
          >
            {shareText}
          </div>

          {/* CTAs */}
          <div className="flex gap-2">
            <button
              className="btn btn-primary flex-1 p-[13px] text-sm rounded-2 transition-colors duration-200"
              onClick={handleCopy}
              style={{ background: copied ? "var(--night-hit)" : "var(--night-ink)", color: "var(--night)" }}
            >
              {copied ? "Copied ✓" : "Copy result"}
            </button>
            <button
              onClick={handleCopyLink}
              className="flex-1 p-[13px] text-sm rounded-2 border-none cursor-pointer font-semibold transition-colors duration-200"
              style={{
                background: "var(--night)",
                color: copiedLink ? "var(--night-hit)" : "var(--night-ink)",
                
              }}
            >
              {copiedLink ? "Link copied ✓" : "Copy link"}
            </button>
            <button
              onClick={onClose}
              className="grid w-12 place-items-center rounded-2 border-none cursor-pointer"
              style={{ background: "var(--night)", color: "var(--night-ink)" }}
              aria-label="Close"
            >
              <svg aria-hidden="true" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 5l14 14M19 5L5 19" /></svg>
            </button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}
