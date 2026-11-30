"use client";

/**
 * "Last sold 2019" tag. A small white panel (radius 3, noon shadow) with the
 * year in Archivo. Not red: red is reserved for the sign. `compact` is the
 * header version on phones: "Sold 2019", tighter padding.
 */
export function YearSoldPill({ year, night = false, compact = false }: { year: number | null | undefined; night?: boolean; compact?: boolean }) {
  if (year == null) return null;
  return (
    <span
      role="img"
      aria-label={`Last sold in ${year}`}
      className={`inline-flex flex-none items-center whitespace-nowrap ${compact ? "gap-1.5" : "gap-2"}`}
      style={{
        padding: compact ? "2px 7px" : "4px 10px",
        borderRadius: "var(--r-rider)",
        background: night ? "var(--night-surface)" : "var(--surface)",
        color: night ? "var(--night-ink)" : "var(--ink)",
        boxShadow: night ? "none" : compact ? "0 2px 0 var(--noon)" : "0 3px 0 var(--noon)",
      }}
    >
      <span aria-hidden="true" className="text-xs font-semibold" style={{ color: night ? "var(--night-muted)" : "var(--muted)" }}>
        {compact ? "Sold" : "Last sold"}
      </span>
      <span aria-hidden="true" className={`num leading-5 ${compact ? "text-[17px]" : "text-[18px]"}`}>
        {year}
      </span>
    </span>
  );
}
