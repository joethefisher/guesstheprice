"use client";

import { useLayoutEffect, useRef } from "react";
import { Wordmark } from "@/components/Wordmark";
import { Icon } from "@/components/Icons";
import { initials } from "@/lib/open-house/client/view-model";

/** The game header: same bar as /play (wordmark left, context in the middle, exit right). */
export function OpenHouseHeader({ children, onExit, exitLabel = "Leave open house" }: { children?: React.ReactNode; onExit?: () => void; exitLabel?: string }) {
  return (
    <header className="flex items-center justify-between px-4 md:px-7 py-3 md:py-4 shrink-0 border-b border-rule gap-3">
      <div className="flex items-center gap-3 md:gap-4 min-w-0">
        <Wordmark size={18} />
        {children}
      </div>
      {onExit && (
        <button type="button" className="btn-icon flex-none" aria-label={exitLabel} onClick={onExit}>
          <Icon.X size={18} />
        </button>
      )}
    </header>
  );
}

/**
 * Content kept on screen but out of reach behind a modal: `inert` (no focus, no clicks, hidden
 * from assistive tech). Set on the DOM node because React 18 has no `inert` prop.
 */
export function Inert({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.setAttribute("inert", "");
  }, []);
  return (
    <div ref={ref} className="pointer-events-none" data-testid="inert-background">
      {children}
    </div>
  );
}

export function Avatar({ name, me = false, dim = false, size = 36, onCream = false }: { name: string; me?: boolean; dim?: boolean; size?: number; onCream?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-grid place-items-center rounded-pill font-semibold flex-none select-none ${me ? "bg-ink text-paper" : onCream ? "bg-paper text-ink" : "bg-cream text-ink"} ${
        dim ? "opacity-45" : ""
      }`}
      style={{ width: size, height: size, fontSize: size >= 36 ? 13 : 11 }}
    >
      {initials(name)}
    </span>
  );
}

export function Spinner({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className="animate-spin" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/** Thin progress bar for a server deadline (reveal auto-advance). `frac` 0..1 elapsed. */
export function DeadlineBar({ frac, label }: { frac: number; label: string }) {
  return (
    <div className="h-1 w-full rounded-pill bg-ink-08 overflow-hidden" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(frac * 100)}>
      <div className="h-full bg-ink rounded-pill" style={{ width: `${Math.min(100, Math.max(0, frac * 100))}%` }} />
    </div>
  );
}
