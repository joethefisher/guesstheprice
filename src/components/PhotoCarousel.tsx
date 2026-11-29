"use client";

import { useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { Icon } from "./Icons";

const SWIPE_THRESHOLD_PX = 40;

interface Photo {
  url: string;
  caption?: string | null;
  thumbnailUrl?: string | null;
}

interface Props {
  photos: Photo[];
  overlayCount?: number;
  bandColor?: string;
  onIndexChange?: (idx: number) => void;
  /** Left side of the flyer's bottom strip, e.g. "Atlanta, GA". */
  caption?: ReactNode;
  /** Photo box aspect ratio. B3 fixes it at 4:3. */
  aspect?: string;
  className?: string;
}

/**
 * The window flyer (B3): the photo sits in a white card (6px mat, radius 10
 * outside / 5 inside, noon shadow) at a fixed 4:3. Nothing is ever laid over
 * the photo. The 36px bottom strip carries the town on the left and the photo
 * count plus prev/next on the right. Swiping slides the next photo in from the
 * right (220ms, transform only).
 */
export function PhotoCarousel({ photos, overlayCount, bandColor = "#C9D8E4", onIndexChange, caption, aspect = "4 / 3", className = "" }: Props) {
  const [[idx, dir], setState] = useState<[number, number]>([0, 0]);
  const total = photos.length;
  const reduced = useReducedMotion();

  const go = useCallback(
    (d: number) => {
      setState(([i]) => {
        const next = (i + d + total) % total;
        onIndexChange?.(next);
        return [next, d];
      });
    },
    [total, onIndexChange]
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [go]);

  // Swipe tracking: commit at ±SWIPE_THRESHOLD_PX horizontal delta. A larger
  // vertical delta is a page scroll, so the carousel doesn't steal it.
  const touchRef = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0];
    touchRef.current = { x: t.clientX, y: t.clientY };
  }, []);
  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      const start = touchRef.current;
      if (!start) return;
      touchRef.current = null;
      const t = e.changedTouches[0];
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) < SWIPE_THRESHOLD_PX) return;
      if (Math.abs(dy) > Math.abs(dx)) return;
      go(dx < 0 ? 1 : -1);
    },
    [go]
  );

  const shownTotal = overlayCount ?? total;

  return (
    <div className={`flyer ${className}`}>
      <div
        className="relative w-full overflow-hidden select-none"
        style={{ aspectRatio: aspect, background: bandColor, borderRadius: 5, touchAction: "pan-y" }}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {photos.length ? (
          <AnimatePresence initial={false} custom={dir}>
            <motion.div
              key={idx}
              custom={dir}
              initial={reduced || dir === 0 ? { opacity: 0 } : { x: dir > 0 ? "100%" : "-100%" }}
              animate={{ x: 0, opacity: 1 }}
              exit={reduced ? { opacity: 0 } : { x: dir > 0 ? "-100%" : "100%" }}
              transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
              className="absolute inset-0 bg-cover bg-center"
              style={{ backgroundImage: `url(${photos[idx].url})` }}
              role="img"
              aria-label={photos[idx].caption ?? `Listing photo ${idx + 1} of ${shownTotal}`}
            />
          </AnimatePresence>
        ) : (
          <div className="absolute inset-0 grid place-items-center text-muted text-sm font-semibold">No photos</div>
        )}
      </div>

      {/* Bottom strip */}
      <div className="flex h-[36px] items-center justify-between gap-2 pl-[6px] pr-0 pt-[6px]">
        <div className="min-w-0 truncate text-[15px] font-extrabold leading-5 text-ink">{caption}</div>
        {photos.length > 0 && (
          <div className="flex flex-none items-center gap-1">
            <button
              onClick={() => go(-1)}
              aria-label="Previous photo"
              className="grid h-[30px] w-[30px] place-items-center rounded-[6px] text-ink hover:bg-sky"
            >
              <Icon.Arrow dir="left" size={18} />
            </button>
            <span className="num min-w-[44px] text-center text-[17px] leading-5 text-ink" aria-live="polite">
              {idx + 1} / {shownTotal}
            </span>
            <button
              onClick={() => go(1)}
              aria-label="Next photo"
              className="grid h-[30px] w-[30px] place-items-center rounded-[6px] text-ink hover:bg-sky"
            >
              <Icon.Arrow size={18} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
