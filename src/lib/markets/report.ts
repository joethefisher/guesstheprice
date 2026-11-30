/**
 * Pure aggregation + formatting behind scripts/market-report.ts: playable
 * counts per state and per metro under the current map, plus the city values
 * that map to no metro (so the map can grow). No I/O here.
 */
import { evaluateMarkets, type AvailabilityConfig, type MarketAvailability } from "./availability";
import { METRO_IDS, METRO_MAP_VERSION, metroStates, normalizeZip, resolveMetro, type MetroId } from "./metros";
import { METRO_MARKETS, STATE_MARKETS, type MarketId } from "./registry";
import { isStateCode, type StateCode } from "./states";

/** One GROUP BY (state, city, zipCode) row of playable listings. */
export interface CountRow {
  state: string;
  city: string;
  zipCode: string | null;
  n: number;
}

export interface CityCount {
  state: string;
  city: string;
  n: number;
  zip3: string[];
}

export interface UnmappedCity extends CityCount {
  /** The state has at least one metro: a likely gap in the map, not just a small town. */
  inMetroState: boolean;
}

export interface MarketReport {
  total: number;
  inMetro: number;
  counts: Map<MarketId, number>;
  metroCities: Map<MetroId, CityCount[]>;
  unmapped: UnmappedCity[];
  /** Rows whose state isn't one of the 51 codes (data quality). */
  badStates: { state: string; n: number }[];
}

const METRO_STATES = new Set<string>(METRO_IDS.flatMap((id) => metroStates(id)));

function bump<K>(m: Map<K, number>, k: K, n: number) {
  m.set(k, (m.get(k) ?? 0) + n);
}

function collect(acc: Map<string, CityCount>, state: string, city: string, n: number, zip: string | null) {
  const key = `${state}|${city}`;
  const cur = acc.get(key) ?? { state, city, n: 0, zip3: [] };
  cur.n += n;
  const z3 = zip?.slice(0, 3);
  if (z3 && !cur.zip3.includes(z3)) cur.zip3.push(z3);
  acc.set(key, cur);
}

const byCount = (a: { n: number; state: string; city: string }, b: typeof a) =>
  b.n - a.n || a.state.localeCompare(b.state) || a.city.localeCompare(b.city);

export function buildMarketReport(rows: readonly CountRow[]): MarketReport {
  const counts = new Map<MarketId, number>();
  const metroAcc = new Map<MetroId, Map<string, CityCount>>();
  const unmappedAcc = new Map<string, CityCount>();
  const bad = new Map<string, number>();
  let total = 0;
  let inMetro = 0;

  for (const r of rows) {
    const n = Number(r.n);
    total += n;
    const state = r.state.trim().toUpperCase();
    if (isStateCode(state)) bump(counts, `state:${state as StateCode}` as MarketId, n);
    else bump(bad, r.state, n);

    const zip = normalizeZip(r.zipCode);
    const metro = resolveMetro({ city: r.city, state, zipCode: zip });
    if (metro) {
      inMetro += n;
      bump(counts, `metro:${metro}` as MarketId, n);
      const acc = metroAcc.get(metro) ?? new Map<string, CityCount>();
      collect(acc, state, r.city.trim(), n, zip);
      metroAcc.set(metro, acc);
    } else {
      collect(unmappedAcc, state, r.city.trim(), n, zip);
    }
  }

  const sortZips = (c: CityCount) => ({ ...c, zip3: [...c.zip3].sort() });
  return {
    total,
    inMetro,
    counts,
    metroCities: new Map([...metroAcc].map(([id, acc]) => [id, [...acc.values()].map(sortZips).sort(byCount)])),
    unmapped: [...unmappedAcc.values()]
      .map((c) => ({ ...sortZips(c), inMetroState: METRO_STATES.has(c.state) }))
      .sort(byCount),
    badStates: [...bad].map(([state, n]) => ({ state, n })).sort((a, b) => b.n - a.n),
  };
}

const fmt = (n: number) => n.toLocaleString("en-US");
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "0%");
const STATUS_LABEL = { available: "AVAILABLE", coming_soon: "coming soon", hidden: "hidden" } as const;

function tally(rows: MarketAvailability[]) {
  return {
    available: rows.filter((r) => r.status === "available"),
    comingSoon: rows.filter((r) => r.status === "coming_soon"),
    hidden: rows.filter((r) => r.status === "hidden"),
  };
}

export interface ReportMeta {
  generatedAt: string;
  readOnlyVerified: boolean;
}

/** Plain-text report. `cfg.enabled` should be true so statuses show what launch would look like. */
export function formatMarketReport(report: MarketReport, cfg: AvailabilityConfig, meta: ReportMeta): string {
  const metros = evaluateMarkets(METRO_MARKETS, report.counts, cfg).sort((a, b) => b.playable - a.playable);
  const states = evaluateMarkets(STATE_MARKETS, report.counts, cfg).sort((a, b) => b.playable - a.playable);
  const m = tally(metros);
  const s = tally(states);
  const unmappedListings = report.unmapped.reduce((t, u) => t + u.n, 0);
  const gapListings = report.unmapped.filter((u) => u.inMetroState).reduce((t, u) => t + u.n, 0);
  const L: string[] = [];

  L.push("GuessThePrice market report (scripts/market-report.ts)");
  L.push(`generated    ${meta.generatedAt}`);
  L.push(`database     ${meta.readOnlyVerified ? "READ ONLY transaction (transaction_read_only = on); SELECT counts only" : "READ-ONLY NOT VERIFIED"}`);
  L.push(`map          METRO_MAP_VERSION ${METRO_MAP_VERSION} · ${METRO_MARKETS.length} metros · ${STATE_MARKETS.length} states + DC`);
  L.push(`threshold    available ≥ ${fmt(cfg.minPlayable)} playable · coming soon ≥ ${fmt(cfg.teaseMin)} (MARKET_MIN_PLAYABLE / MARKET_TEASE_MIN)`);
  L.push("playable     PLAYABLE_SQL (isActive, qualityScore ≥ 50, listPrice not null)");
  L.push("");
  L.push("SUMMARY");
  L.push(`  playable listings          ${fmt(report.total)}`);
  L.push(`  in a metro                 ${fmt(report.inMetro)} (${pct(report.inMetro, report.total)})`);
  L.push(`  selectable today (≥${cfg.minPlayable})   ${m.available.length + s.available.length} of ${metros.length + states.length} markets: states ${s.available.length}/${states.length}, metros ${m.available.length}/${metros.length}`);
  if (s.available.length) L.push(`    states: ${s.available.map((r) => `${r.market.shortName} ${fmt(r.playable)}`).join(" · ")}`);
  if (m.available.length) L.push(`    metros: ${m.available.map((r) => `${r.market.name} ${fmt(r.playable)}`).join(" · ")}`);
  L.push(`  coming soon (${cfg.teaseMin}–${cfg.minPlayable - 1})     states ${s.comingSoon.length}, metros ${m.comingSoon.length}`);
  L.push(`  hidden (<${cfg.teaseMin})              states ${s.hidden.length}, metros ${m.hidden.length}`);
  L.push(`  unmapped city values       ${report.unmapped.length} values, ${fmt(unmappedListings)} listings (${fmt(gapListings)} in a state that has a metro)`);
  if (report.badStates.length) L.push(`  bad state codes            ${report.badStates.map((b) => `${JSON.stringify(b.state)} ${b.n}`).join(", ")}`);
  L.push("");

  L.push("METROS (by playable)");
  for (const r of metros) {
    const top = (report.metroCities.get(r.market.metro!) ?? []).slice(0, 6).map((c) => `${c.city} ${c.n}`).join(", ");
    L.push(`  ${r.market.slug.padEnd(20)} ${fmt(r.playable).padStart(6)}  ${STATUS_LABEL[r.status].padEnd(11)}  ${top}`);
  }
  L.push("");

  L.push("STATES (by playable)");
  for (const r of states) {
    L.push(`  ${r.market.shortName}  ${r.market.name.padEnd(22)} ${fmt(r.playable).padStart(6)}  ${STATUS_LABEL[r.status]}`);
  }
  L.push("");

  L.push("UNMAPPED CITY VALUES (by playable; * = state has a metro, so check whether it belongs to one)");
  for (const u of report.unmapped) {
    L.push(`  ${u.inMetroState ? "*" : " "} ${u.state}  ${u.city.padEnd(28)} ${fmt(u.n).padStart(6)}  zip3 ${u.zip3.join(",") || "-"}`);
  }
  return L.join("\n") + "\n";
}
