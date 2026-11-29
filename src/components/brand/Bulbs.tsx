"use client";

/**
 * Marquee bulbs (B3): three flat concentric circles (rail socket, cream glass,
 * white core). Unlit glass is #B8747C. A lit bulb may carry one hard-edged
 * ring at 20% opacity. No blur anywhere. Only opacity animates.
 */

export type BulbState = "off" | "on" | "chase" | "flash" | "run";

interface BulbProps {
  lit: boolean;
  size?: number;
  /** Optional CSS animation on the lit layer (chase / flash). */
  litAnimation?: string;
  className?: string;
}

export function Bulb({ lit, size = 12, litAnimation, className = "" }: BulbProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className={className} style={{ overflow: "visible", flex: "none" }}>
      <circle cx="6" cy="6" r="4.6" fill="var(--bulb-socket)" />
      <circle cx="6" cy="6" r="3.3" fill="var(--bulb-unlit)" />
      <g className="bulb-lit-layer" style={{ opacity: lit ? 1 : 0, animation: litAnimation }}>
        <circle cx="6" cy="6" r="6.6" fill="var(--bulb-lit)" opacity="0.2" />
        <circle cx="6" cy="6" r="4.6" fill="var(--bulb-socket)" />
        <circle cx="6" cy="6" r="3.3" fill="var(--bulb-lit)" />
        <circle cx="6" cy="6" r="1.3" fill="var(--bulb-core)" />
      </g>
    </svg>
  );
}

/** Animation for bulb `i` of `n` in a given ring state. */
export function bulbAnimation(state: BulbState, i: number, n: number, stepMs: number): { lit: boolean; anim?: string } {
  if (state === "off") return { lit: false };
  if (state === "on") return { lit: true };
  if (state === "flash") {
    // Two flashes: 150ms on, 150ms off. Under three a second.
    return { lit: true, anim: `bulbBlink 300ms steps(1, end) ${i * 20}ms 2 both` };
  }
  if (state === "run") {
    // One lit bulb running round the edge.
    const period = n * stepMs;
    return { lit: true, anim: `bulbRun${n} ${period}ms steps(1, end) ${-period + i * stepMs}ms infinite` };
  }
  // chase: every other bulb, alternating
  return { lit: true, anim: `bulbFlash ${stepMs * 2}ms steps(1, end) ${i % 2 === 0 ? 0 : -stepMs}ms infinite` };
}

/** Keyframes for a single-lit-bulb run across `n` bulbs. */
export function runKeyframes(n: number): string {
  const pct = (100 / n).toFixed(3);
  return `@keyframes bulbRun${n}{0%{opacity:1}${pct}%{opacity:0}100%{opacity:0}}`;
}

interface RingProps {
  state: BulbState;
  /** Bulbs along the top and bottom edges. */
  across?: number;
  /** Bulbs along each side (excluding corners). */
  down?: number;
  stepMs?: number;
  size?: number;
  /** Inset from the sign edge in px. */
  inset?: number;
}

/**
 * Ring of bulbs around a rectangle (absolutely positioned; parent must be
 * `relative`). Order is clockwise from the top-left, so the chase runs
 * clockwise.
 */
export function BulbRing({ state, across = 12, down = 3, stepMs = 30, size = 11, inset = -5 }: RingProps) {
  const n = across * 2 + down * 2;
  const idx = (k: number) => bulbAnimation(state, k, n, stepMs);
  const top = Array.from({ length: across }, (_, k) => k);
  const right = Array.from({ length: down }, (_, k) => across + k);
  const bottom = Array.from({ length: across }, (_, k) => across + down + (across - 1 - k));
  const left = Array.from({ length: down }, (_, k) => across * 2 + down + (down - 1 - k));
  const render = (k: number) => {
    const a = idx(k);
    return <Bulb key={k} lit={a.lit} litAnimation={a.anim} size={size} />;
  };
  return (
    <div className="pointer-events-none absolute" style={{ inset }} aria-hidden="true">
      {state === "run" && <style>{runKeyframes(n)}</style>}
      <div className="absolute left-0 right-0 top-0 flex justify-between" style={{ transform: `translateY(-50%)` }}>
        {top.map(render)}
      </div>
      <div className="absolute left-0 right-0 bottom-0 flex justify-between" style={{ transform: `translateY(50%)` }}>
        {bottom.slice().reverse().map(render)}
      </div>
      <div className="absolute right-0 flex flex-col justify-evenly" style={{ top: size, bottom: size, transform: `translateX(50%)` }}>
        {right.map(render)}
      </div>
      <div className="absolute left-0 flex flex-col justify-evenly" style={{ top: size, bottom: size, transform: `translateX(-50%)` }}>
        {left.slice().reverse().map(render)}
      </div>
    </div>
  );
}

interface StringProps {
  /** One entry per bulb: true = lit (played), false = unlit (missed). */
  days: boolean[];
  chase?: boolean;
  size?: number;
}

/**
 * The daily's string lights: a wire between two short posts, one bulb per
 * day of the last 14. Lit if you played, unlit if you missed.
 */
export function StringLights({ days, chase = false, size = 16 }: StringProps) {
  return (
    <div className="relative w-full" aria-hidden="true" style={{ height: size + 18 }}>
      {/* posts */}
      <span className="absolute left-0 top-0 w-[4px] rounded-[2px]" style={{ height: size + 18, background: "var(--night-hairline)" }} />
      <span className="absolute right-0 top-0 w-[4px] rounded-[2px]" style={{ height: size + 18, background: "var(--night-hairline)" }} />
      {/* wire: a flat drawn sag */}
      <svg className="absolute inset-x-0 top-[2px] w-full" height={14} viewBox="0 0 100 14" preserveAspectRatio="none">
        <path d="M0 1 Q 50 14 100 1" fill="none" stroke="var(--night-hairline)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="absolute inset-x-[6px] top-0 flex justify-between">
        {days.map((lit, i) => {
          // Follow the sag: deeper in the middle.
          const x = days.length > 1 ? i / (days.length - 1) : 0.5;
          const sag = 4 * x * (1 - x) * 10;
          return (
            <span key={i} style={{ transform: `translateY(${sag}px)` }}>
              <Bulb
                lit={lit}
                size={size}
                litAnimation={chase && lit ? `bulbBlink 300ms steps(1, end) ${i * 30}ms 1 both` : undefined}
              />
            </span>
          );
        })}
      </div>
    </div>
  );
}
