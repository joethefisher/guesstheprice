"use client";

/**
 * "Last sold 2019" tag. A small white panel (radius 3, noon shadow) with the
 * year in Archivo. Not red: red is reserved for the sign.
 */
export function YearSoldPill({ year, night = false }: { year: number | null | undefined; night?: boolean }) {
  if (year == null) return null;
  return (
    <span
      role="img"
      aria-label={`Last sold in ${year}`}
      className="inline-flex flex-none items-center gap-2 whitespace-nowrap"
      style={{
        padding: "4px 10px",
        borderRadius: "var(--r-rider)",
        background: night ? "var(--night-surface)" : "var(--surface)",
        color: night ? "var(--night-ink)" : "var(--ink)",
        boxShadow: night ? "none" : "0 3px 0 var(--noon)",
      }}
    >
      <span aria-hidden="true" className="text-xs font-semibold" style={{ color: night ? "var(--night-muted)" : "var(--muted)" }}>
        Last sold
      </span>
      <span aria-hidden="true" className="num text-[18px] leading-5">
        {year}
      </span>
    </span>
  );
}
