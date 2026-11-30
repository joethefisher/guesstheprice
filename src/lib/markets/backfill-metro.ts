/**
 * Pure planning + reporting behind scripts/backfill-metro.ts (spec
 * market-modes §6). No I/O here; the DB loop lives in ./backfill-metro-run.ts.
 *
 * A row needs a write iff resolveMetro(its stored city/state/zipCode) differs
 * from its stored Listing.metro. That one rule makes the backfill:
 *   - idempotent: after a complete run every row matches, so a second run
 *     plans 0 writes;
 *   - resumable: an interrupted run leaves only unwritten rows differing, so
 *     re-running (from the start or from the logged cursor) finishes the job;
 *   - minimal: rows already correct are never touched, and a map change
 *     (METRO_MAP_VERSION bump) rewrites only the rows whose metro moved,
 *     including clearing a metro that no longer claims a city.
 */
import { METRO_IDS, METRO_MAP_VERSION, metroStates, resolveMetro, type MetroId } from "./metros";

/** One Listing row as the backfill reads it. */
export interface MetroRow {
  id: string;
  city: string;
  state: string;
  zipCode: string | null;
  /** Stored Listing.metro; null when unset (or before the column exists). */
  metro: string | null;
  playable: boolean;
}

/** A planned write. The address is what `to` was computed from; the write is guarded on it. */
export interface MetroChange {
  id: string;
  from: string | null;
  to: MetroId | null;
  city: string;
  state: string;
  zipCode: string | null;
}

export function planMetroBatch(rows: readonly MetroRow[]): MetroChange[] {
  const out: MetroChange[] = [];
  for (const r of rows) {
    const to = resolveMetro(r);
    if (to !== r.metro) out.push({ id: r.id, from: r.metro, to, city: r.city, state: r.state, zipCode: r.zipCode });
  }
  return out;
}

export const NO_METRO = "(no metro)";
type Bucket = MetroId | typeof NO_METRO;

export interface MetroTally {
  scanned: number;
  playable: number;
  /** Rows whose stored metro already matches. */
  unchanged: number;
  /** null → metro */
  set: number;
  /** metro A → metro B */
  moved: number;
  /** metro → null (or an unknown stored value → null) */
  cleared: number;
  /** Planned writes by target bucket. */
  writesTo: Map<Bucket, number>;
  /** Every scanned row by its computed metro (= the state after a complete --apply). */
  after: Map<Bucket, { rows: number; playable: number }>;
  /** "from → to" for moves and clears (map changes; empty on a first backfill). */
  transitions: Map<string, number>;
  /** Rows resolving to no metro in a state that has one: likely map gaps. */
  unmapped: Map<string, { state: string; city: string; rows: number; playable: number }>;
}

export function newTally(): MetroTally {
  return {
    scanned: 0, playable: 0, unchanged: 0, set: 0, moved: 0, cleared: 0,
    writesTo: new Map(), after: new Map(), transitions: new Map(), unmapped: new Map(),
  };
}

const METRO_STATES = new Set<string>(METRO_IDS.flatMap((id) => metroStates(id)));

/** Fold one scanned batch (and the changes planned for it) into the tally. */
export function addBatch(t: MetroTally, rows: readonly MetroRow[], changes: readonly MetroChange[]): void {
  const changed = new Map(changes.map((c) => [c.id, c]));
  for (const r of rows) {
    t.scanned++;
    if (r.playable) t.playable++;
    const c = changed.get(r.id);
    const to = c ? c.to : (r.metro as MetroId | null);
    const bucket: Bucket = to ?? NO_METRO;
    const a = t.after.get(bucket) ?? { rows: 0, playable: 0 };
    a.rows++;
    if (r.playable) a.playable++;
    t.after.set(bucket, a);

    if (!to) {
      const state = r.state.trim().toUpperCase();
      if (METRO_STATES.has(state)) {
        const key = `${state}|${r.city.trim()}`;
        const u = t.unmapped.get(key) ?? { state, city: r.city.trim(), rows: 0, playable: 0 };
        u.rows++;
        if (r.playable) u.playable++;
        t.unmapped.set(key, u);
      }
    }

    if (!c) {
      t.unchanged++;
      continue;
    }
    t.writesTo.set(bucket, (t.writesTo.get(bucket) ?? 0) + 1);
    if (c.from === null) t.set++;
    else if (c.to === null) t.cleared++;
    else t.moved++;
    if (c.from !== null) {
      const k = `${c.from} → ${c.to ?? NO_METRO}`;
      t.transitions.set(k, (t.transitions.get(k) ?? 0) + 1);
    }
  }
}

export function plannedWrites(t: MetroTally): number {
  return t.set + t.moved + t.cleared;
}

/** postgresql://user:****@host:port/db (password and query string dropped). */
export function maskDbUrl(url: string | undefined | null): string {
  if (!url) return "(unset)";
  try {
    const u = new URL(url);
    const user = u.username ? `${decodeURIComponent(u.username)}:****@` : "";
    return `${u.protocol}//${user}${u.host}${u.pathname}`;
  } catch {
    return "(unparseable URL)";
  }
}

export interface SummaryMeta {
  mode: "dry-run" | "apply";
  generatedAt: string;
  target: string;
  /** Dry run: SHOW transaction_read_only returned on. */
  readOnlyVerified: boolean;
  columnPresent: boolean;
  batchSize: number;
  batches: number;
  complete: boolean;
  startAfter: string | null;
  lastCursor: string | null;
  /** Apply only: rows actually updated. */
  written?: number;
  /** Apply only: planned writes skipped because the row changed underneath (address or metro). */
  skipped?: number;
}

const fmt = (n: number) => n.toLocaleString("en-US");

export function formatBackfillSummary(t: MetroTally, m: SummaryMeta, opts: { unmappedTop?: number } = {}): string {
  const top = opts.unmappedTop ?? 40;
  const dry = m.mode === "dry-run";
  const L: string[] = [];
  L.push(
    dry
      ? `backfill-metro DRY RUN · ${m.readOnlyVerified ? "READ ONLY transaction (transaction_read_only = on)" : "READ-ONLY NOT VERIFIED"} · nothing written`
      : "backfill-metro APPLY",
  );
  L.push(`generated  ${m.generatedAt}`);
  L.push(`database   ${m.target}`);
  L.push(`map        METRO_MAP_VERSION ${METRO_MAP_VERSION} · ${METRO_IDS.length} metros`);
  L.push(
    `column     ${m.columnPresent ? 'Listing.metro present' : 'Listing.metro ABSENT (migration 20261204000000_market_metro not applied): stored metro read as NULL for every row'}`,
  );
  L.push(
    `scan       ${fmt(t.scanned)} rows (${fmt(t.playable)} playable) in ${m.batches} batch${m.batches === 1 ? "" : "es"} of ≤${m.batchSize}, by id` +
      `${m.startAfter ? ` after ${m.startAfter}` : ""}; ${m.complete ? "complete" : `PARTIAL, resume with --after=${m.lastCursor}`}`,
  );
  L.push("");
  const verb = dry ? "would write" : "planned";
  L.push(
    `RESULT     ${verb} ${fmt(plannedWrites(t))} rows: set ${fmt(t.set)} · move ${fmt(t.moved)} · clear ${fmt(t.cleared)} · unchanged ${fmt(t.unchanged)}`,
  );
  if (!dry) {
    L.push(`           wrote ${fmt(m.written ?? 0)} · skipped ${fmt(m.skipped ?? 0)} (row changed underneath; re-run to pick up)`);
  }
  L.push("");

  L.push(`ROWS PER METRO (${dry ? "rows it would set" : "rows written to"} · all rows after · playable after)`);
  L.push(`  ${"metro".padEnd(18)} ${"set".padStart(6)} ${"rows".padStart(7)} ${"playable".padStart(9)}`);
  const buckets = [...t.after.entries()]
    .filter(([b]) => b !== NO_METRO)
    .sort((a, b) => b[1].playable - a[1].playable || b[1].rows - a[1].rows || String(a[0]).localeCompare(String(b[0])));
  for (const [b, a] of buckets) {
    L.push(`  ${String(b).padEnd(18)} ${fmt(t.writesTo.get(b) ?? 0).padStart(6)} ${fmt(a.rows).padStart(7)} ${fmt(a.playable).padStart(9)}`);
  }
  const none = t.after.get(NO_METRO) ?? { rows: 0, playable: 0 };
  L.push(`  ${NO_METRO.padEnd(18)} ${fmt(t.writesTo.get(NO_METRO) ?? 0).padStart(6)} ${fmt(none.rows).padStart(7)} ${fmt(none.playable).padStart(9)}`);
  const inMetro = buckets.reduce((s, [, a]) => s + a.rows, 0);
  const inMetroPlayable = buckets.reduce((s, [, a]) => s + a.playable, 0);
  L.push(`  ${"total in a metro".padEnd(18)} ${"".padStart(6)} ${fmt(inMetro).padStart(7)} ${fmt(inMetroPlayable).padStart(9)}`);
  const empty = METRO_IDS.filter((id) => !t.after.has(id));
  if (empty.length) L.push(`  metros with 0 rows (${empty.length}): ${empty.join(", ")}`);
  L.push("");

  if (t.transitions.size) {
    L.push("MAP CHANGES (stored → computed)");
    for (const [k, n] of [...t.transitions].sort((a, b) => b[1] - a[1])) L.push(`  ${k.padEnd(36)} ${fmt(n).padStart(6)}`);
    L.push("");
  }

  const unmapped = [...t.unmapped.values()].sort((a, b) => b.rows - a.rows || a.state.localeCompare(b.state) || a.city.localeCompare(b.city));
  const unmappedRows = unmapped.reduce((s, u) => s + u.rows, 0);
  L.push(`UNMAPPED CITY VALUES in states that have a metro: ${fmt(unmapped.length)} values, ${fmt(unmappedRows)} rows${unmapped.length > top ? ` (top ${top})` : ""}`);
  for (const u of unmapped.slice(0, top)) {
    L.push(`  ${u.state}  ${u.city.padEnd(28)} ${fmt(u.rows).padStart(6)} rows  ${fmt(u.playable).padStart(6)} playable`);
  }
  return L.join("\n") + "\n";
}
