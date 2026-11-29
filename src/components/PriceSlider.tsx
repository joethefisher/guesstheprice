"use client";

import { useRef, useState, useCallback, useEffect } from "react";

const SLIDER_MIN = 50_000;
const SLIDER_MAX = 20_000_000;
// B3: ticks and Archivo labels at $100K, $250K, $500K, $1M and $5M (log scale).
const TICKS = [100_000, 250_000, 500_000, 1_000_000, 5_000_000];

function valueToPos(v: number) {
  const lmin = Math.log(SLIDER_MIN);
  const lmax = Math.log(SLIDER_MAX);
  return (Math.log(v) - lmin) / (lmax - lmin);
}

function posToValue(p: number) {
  const lmin = Math.log(SLIDER_MIN);
  const lmax = Math.log(SLIDER_MAX);
  return Math.exp(lmin + p * (lmax - lmin));
}

function snapValue(v: number) {
  if (v < 1_000_000) return Math.round(v / 5_000) * 5_000;
  if (v < 5_000_000) return Math.round(v / 25_000) * 25_000;
  return Math.round(v / 100_000) * 100_000;
}

function fmtShort(v: number) {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 1)}M`;
  return `$${(v / 1_000).toFixed(0)}K`;
}

interface Props {
  value: number;
  onChange: (v: number) => void;
  locked?: boolean;
  /** Night surface (the daily): cream rail and labels. */
  night?: boolean;
}

export function PriceSlider({ value, onChange, locked = false, night = false }: Props) {
  const rail = night ? "var(--night-ink)" : "var(--ink)";
  const trackRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);

  const pct = valueToPos(Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, value)));

  const updateFromX = useCallback(
    (clientX: number) => {
      if (!trackRef.current) return;
      const r = trackRef.current.getBoundingClientRect();
      const p = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      onChange(snapValue(posToValue(p)));
    },
    [onChange]
  );

  useEffect(() => {
    if (!drag) return;
    const m = (e: MouseEvent | TouchEvent) => {
      // On touch, preventDefault stops the page from scrolling vertically
      // under the finger while the user drags the slider. Must be a
      // non-passive listener for preventDefault to take effect, which is
      // why we attach it imperatively rather than via onTouchMove.
      if ("touches" in e) e.preventDefault();
      const clientX = "touches" in e ? e.touches[0].clientX : e.clientX;
      updateFromX(clientX);
    };
    const u = () => setDrag(false);
    window.addEventListener("mousemove", m);
    window.addEventListener("touchmove", m, { passive: false });
    window.addEventListener("mouseup", u);
    window.addEventListener("touchend", u);
    return () => {
      window.removeEventListener("mousemove", m);
      window.removeEventListener("touchmove", m);
      window.removeEventListener("mouseup", u);
      window.removeEventListener("touchend", u);
    };
  }, [drag, updateFromX]);

  return (
    <div
      data-testid="price-slider"
      style={{
        position: "relative",
        // Horizontal padding keeps the thumb at either extreme from clipping.
        padding: "4px 16px 0",
        opacity: locked ? 0.55 : 1,
        pointerEvents: locked ? "none" : "auto",
      }}
    >
      {/* Track: a 48px-tall touch area around the 6px ink rail. */}
      <div
        onMouseDown={(e) => { setDrag(true); updateFromX(e.clientX); }}
        onTouchStart={(e) => { setDrag(true); updateFromX(e.touches[0].clientX); }}
        style={{
          position: "relative",
          height: 48,
          display: "flex",
          alignItems: "center",
          cursor: locked ? "default" : "pointer",
          touchAction: "none",
        }}
      >
        <div
          ref={trackRef}
          data-track
          style={{
            position: "relative",
            width: "100%",
            height: 6,
            background: rail,
            borderRadius: 3,
          }}
        >
          {/* Tick marks */}
          {TICKS.map((t) => (
            <div
              key={t}
              style={{
                position: "absolute",
                left: `${valueToPos(t) * 100}%`,
                top: 8,
                height: 6,
                width: 2,
                background: rail,
                transform: "translateX(-50%)",
              }}
            />
          ))}

          {/* Thumb: 32px sign-red disc, cream ring, rail lower edge. */}
          <div
            style={{
              position: "absolute",
              left: `${pct * 100}%`,
              top: "50%",
              transform: "translate(-50%, -50%)",
              width: 32,
              height: 32,
              borderRadius: 999,
              background: "var(--sign-red)",
              boxShadow: night
                ? "inset 0 0 0 3px var(--sign-cream), inset 0 -5px 0 var(--sign-rail)"
                : "inset 0 0 0 3px var(--sign-cream), inset 0 -5px 0 var(--sign-rail), 0 3px 0 var(--noon)",
              transition: drag ? "none" : "left 120ms cubic-bezier(0.2,0,0,1)",
            }}
          />
        </div>
      </div>

      {/* Tick labels */}
      <div style={{ position: "relative", height: 18, marginTop: 2 }} aria-hidden="true">
        {TICKS.map((t) => (
          <div
            key={t}
            className="num"
            style={{
              position: "absolute",
              left: `${valueToPos(t) * 100}%`,
              transform: "translateX(-50%)",
              fontSize: 14,
              lineHeight: "18px",
              color: night ? "var(--night-muted)" : "var(--muted)",
              whiteSpace: "nowrap",
            }}
          >
            {fmtShort(t)}
          </div>
        ))}
      </div>
    </div>
  );
}
