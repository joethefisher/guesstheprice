"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Split-flap board (B3). One character per cell; the cell fixes the width so
 * the number never shifts while dragging. Only cells whose character changes
 * flip (a top leaf folds down over the new character, transform only).
 *
 * `spin[i]` makes cell i cycle digits (30ms per flap) until it is released;
 * the reveal timeline drives that from outside.
 */

export type FlapSize = "xxl" | "xl" | "lg" | "md" | "sm";

const SIZES: Record<FlapSize, { w: number; h: number; font: number; comma: number; dollar: number; gap: number }> = {
  xxl: { w: 36, h: 62, font: 52, comma: 17, dollar: 25, gap: 3 },
  xl: { w: 28, h: 48, font: 40, comma: 14, dollar: 20, gap: 2 },
  // The hero cell on screens narrower than 375px: 26px digits keep the
  // fixed-width sign inside a 360px screen.
  lg: { w: 26, h: 48, font: 40, comma: 13, dollar: 18, gap: 2 },
  md: { w: 20, h: 32, font: 26, comma: 10, dollar: 14, gap: 2 },
  sm: { w: 14, h: 22, font: 17, comma: 7, dollar: 10, gap: 1 },
};

const SPIN_DIGITS = "0123456789";

export function cellWidth(char: string, size: FlapSize): number {
  const s = SIZES[size];
  if (char === "," || char === "." || char === ":") return s.comma;
  if (char === "$") return s.dollar;
  return s.w;
}

/** Total pixel width of a board for `text` at `size` (for layout checks). */
export function boardWidth(text: string, size: FlapSize): number {
  const chars = Array.from(text);
  return chars.reduce((sum, c) => sum + cellWidth(c, size), 0) + Math.max(0, chars.length - 1) * SIZES[size].gap;
}

/** The widest price the slider can reach. The sign's flap window is sized
 *  for it so the sign is one size in every state. */
export const MAX_BOARD_TEXT = "$20,000,000";

/** Width of the widest board at `size`: 292px at xl. */
export function maxBoardWidth(size: FlapSize): number {
  return boardWidth(MAX_BOARD_TEXT, size);
}

interface FlapCellProps {
  char: string;
  size: FlapSize;
  /** ms for one flap (40 while guessing, 30 while spinning) */
  flapMs?: number;
}

export function FlapCell({ char, size, flapMs = 40 }: FlapCellProps) {
  const s = SIZES[size];
  const prev = useRef(char);
  const [leaf, setLeaf] = useState<{ char: string; n: number } | null>(null);
  const counter = useRef(0);

  useEffect(() => {
    if (prev.current !== char) {
      counter.current += 1;
      setLeaf({ char: prev.current, n: counter.current });
      prev.current = char;
    }
  }, [char]);

  const w = cellWidth(char, size);
  const glyph = char === " " ? " " : char;
  return (
    <span
      className="flap-cell"
      data-size={size}
      style={{ width: w, height: s.h, fontSize: s.font, lineHeight: `${s.h}px` }}
      aria-hidden="true"
    >
      <span className="flap-face">{glyph}</span>
      {leaf && (
        <span
          key={leaf.n}
          className="flap-leaf"
          style={{ ["--flap-ms" as string]: `${flapMs}ms` }}
          onAnimationEnd={() => setLeaf((l) => (l && l.n === leaf.n ? null : l))}
        >
          <span style={{ height: s.h, lineHeight: `${s.h}px` }}>{leaf.char === " " ? " " : leaf.char}</span>
        </span>
      )}
    </span>
  );
}

interface BoardProps {
  text: string;
  size?: FlapSize;
  /** Per-cell spin flags (same length as text). */
  spin?: boolean[];
  /** Accessible reading of the board, e.g. "$412,000". */
  label?: string;
  className?: string;
  testId?: string;
}

export function FlapBoard({ text, size = "xl", spin, label, className = "", testId }: BoardProps) {
  const s = SIZES[size];
  const chars = Array.from(text);
  const anySpin = !!spin?.some(Boolean);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!anySpin) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 30);
    return () => window.clearInterval(id);
  }, [anySpin]);

  return (
    <span
      className={`inline-flex items-center ${className}`}
      style={{ gap: s.gap }}
      role="img"
      aria-label={label ?? text}
      data-testid={testId}
    >
      {chars.map((c, i) => {
        const spinning = spin?.[i] && /\d/.test(c);
        const shown = spinning ? SPIN_DIGITS[(tick + i * 3) % 10] : c;
        // Keyed from the right so the ones digit keeps its cell when the
        // number gains or loses a digit.
        return <FlapCell key={chars.length - i} char={shown} size={size} flapMs={spinning ? 30 : 40} />;
      })}
    </span>
  );
}

/** "$412,000" style string for the board. */
export function boardPrice(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}
