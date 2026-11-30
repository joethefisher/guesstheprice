/**
 * Market registry: every playable market's id, URL slug, aliases and display
 * names. Spec: specs/market-modes.md §1.3, widened by the 2026-11-29
 * addendum to all 50 states + DC and the top 50 metros.
 *
 *   id     stored in Game.market (M2+): "state:CA" | "metro:nyc"
 *   slug   canonical /play/{slug}: states use the full name ("new-york"),
 *          metros a readable name ("los-angeles", "sf-bay-area")
 *   alias  308-redirects to the canonical slug (M5). States alias their
 *          postal code ("ca"), EXCEPT Louisiana: "la" is Los Angeles (spec
 *          §1.3 names it as the LA alias). Link to a state by its canonical
 *          slug (stateMarket(code).slug), never by lowercasing the code.
 *
 * Reserved slugs (static /play/* children) can never be market slugs or
 * aliases: today just "summary".
 *
 * `forced: "off"` is a per-market kill switch, independent of the count.
 *
 * Pure. Note it imports the full metro map (metros.ts, ~70 KB of names);
 * client components should get market lists from GET /api/markets (M3)
 * rather than importing this module.
 */
import { METRO_IDS, METROS, type MetroId } from "./metros";
import { STATE_CODES, STATE_NAMES, stateNameSlug, isStateCode, type StateCode } from "./states";

export type MarketId = `state:${StateCode}` | `metro:${MetroId}`;
export type MarketKind = "state" | "metro";

export interface MarketDef {
  id: MarketId;
  slug: string;
  aliases: readonly string[];
  kind: MarketKind;
  name: string;
  shortName: string;
  state?: StateCode;
  metro?: MetroId;
  forced?: "off";
}

/** Static children of /play; a market slug or alias may never equal one. */
export const RESERVED_PLAY_SLUGS: readonly string[] = ["summary"];

/** Postal-code aliases that are deliberately NOT registered (taken by a metro). */
const STATE_ALIAS_EXCEPTIONS: Partial<Record<StateCode, string>> = {
  LA: "'la' is the Los Angeles alias (spec §1.3)",
};

/** Canonical slug + aliases per metro. Slugs are part of public URLs: don't rename. */
const METRO_SLUGS: Record<MetroId, { slug: string; aliases?: readonly string[] }> = {
  nyc: { slug: "nyc", aliases: ["new-york-city"] },
  la: { slug: "los-angeles", aliases: ["la"] },
  chicago: { slug: "chicago" },
  dfw: { slug: "dallas-fort-worth", aliases: ["dfw", "dallas", "fort-worth"] },
  houston: { slug: "houston" },
  "washington-dc": { slug: "washington-dc", aliases: ["dc-metro"] },
  philadelphia: { slug: "philadelphia", aliases: ["philly"] },
  atlanta: { slug: "atlanta" },
  miami: { slug: "miami", aliases: ["south-florida"] },
  phoenix: { slug: "phoenix" },
  boston: { slug: "boston" },
  "inland-empire": { slug: "inland-empire", aliases: ["riverside", "san-bernardino"] },
  "sf-bay": { slug: "sf-bay-area", aliases: ["sf", "san-francisco", "bay-area"] },
  detroit: { slug: "detroit" },
  seattle: { slug: "seattle" },
  minneapolis: { slug: "minneapolis-st-paul", aliases: ["minneapolis", "twin-cities", "st-paul"] },
  "san-diego": { slug: "san-diego" },
  tampa: { slug: "tampa-bay", aliases: ["tampa"] },
  denver: { slug: "denver" },
  baltimore: { slug: "baltimore" },
  "st-louis": { slug: "st-louis", aliases: ["saint-louis"] },
  orlando: { slug: "orlando" },
  charlotte: { slug: "charlotte" },
  "san-antonio": { slug: "san-antonio" },
  portland: { slug: "portland" },
  sacramento: { slug: "sacramento" },
  pittsburgh: { slug: "pittsburgh" },
  austin: { slug: "austin" },
  "las-vegas": { slug: "las-vegas", aliases: ["vegas"] },
  cincinnati: { slug: "cincinnati" },
  "kansas-city": { slug: "kansas-city" },
  columbus: { slug: "columbus" },
  indianapolis: { slug: "indianapolis", aliases: ["indy"] },
  cleveland: { slug: "cleveland" },
  nashville: { slug: "nashville" },
  "virginia-beach": { slug: "virginia-beach", aliases: ["hampton-roads", "norfolk"] },
  jacksonville: { slug: "jacksonville" },
  providence: { slug: "providence" },
  milwaukee: { slug: "milwaukee" },
  raleigh: { slug: "raleigh" },
  "oklahoma-city": { slug: "oklahoma-city", aliases: ["okc"] },
  memphis: { slug: "memphis" },
  richmond: { slug: "richmond" },
  louisville: { slug: "louisville" },
  "new-orleans": { slug: "new-orleans", aliases: ["nola"] },
  "salt-lake-city": { slug: "salt-lake-city", aliases: ["slc"] },
  hartford: { slug: "hartford" },
  buffalo: { slug: "buffalo" },
  honolulu: { slug: "honolulu", aliases: ["oahu"] },
  boise: { slug: "boise" },
};

/** Per-market kill switches. Empty today. */
const FORCED_OFF: readonly MarketId[] = [];

function withForced(def: MarketDef): MarketDef {
  return FORCED_OFF.includes(def.id) ? { ...def, forced: "off" } : def;
}

export const STATE_MARKETS: readonly MarketDef[] = STATE_CODES.map((code) =>
  withForced({
    id: `state:${code}`,
    slug: stateNameSlug(code),
    aliases: STATE_ALIAS_EXCEPTIONS[code] ? [] : [code.toLowerCase()],
    kind: "state",
    name: STATE_NAMES[code],
    shortName: code,
    state: code,
  }),
);

export const METRO_MARKETS: readonly MarketDef[] = METRO_IDS.map((id) =>
  withForced({
    id: `metro:${id}`,
    slug: METRO_SLUGS[id].slug,
    aliases: METRO_SLUGS[id].aliases ?? [],
    kind: "metro",
    name: METROS[id].name,
    shortName: METROS[id].shortName,
    metro: id,
  }),
);

/** Metros first (population order), then states (by postal code). */
export const MARKETS: readonly MarketDef[] = [...METRO_MARKETS, ...STATE_MARKETS];

const BY_ID = new Map<string, MarketDef>(MARKETS.map((m) => [m.id, m]));
const BY_SLUG = new Map<string, MarketDef>(MARKETS.map((m) => [m.slug, m]));
const BY_ALIAS = new Map<string, MarketDef>(MARKETS.flatMap((m) => m.aliases.map((a) => [a, m] as const)));

export function marketById(id: string): MarketDef | null {
  return BY_ID.get(id) ?? null;
}

export function stateMarket(code: string): MarketDef | null {
  const c = code.trim().toUpperCase();
  return isStateCode(c) ? BY_ID.get(`state:${c}`) ?? null : null;
}

export function metroMarket(id: MetroId): MarketDef {
  return BY_ID.get(`metro:${id}`)!;
}

export interface SlugResolution {
  market: MarketDef;
  /** False when `input` was an alias (or non-canonical casing): redirect 308 to market.slug. */
  canonical: boolean;
}

/** Resolve a /play/{slug} or ?market= value. Case-insensitive; null when unknown or reserved. */
export function resolveMarketSlug(input: string): SlugResolution | null {
  const raw = input.trim();
  const key = raw.toLowerCase();
  if (!key || RESERVED_PLAY_SLUGS.includes(key)) return null;
  const bySlug = BY_SLUG.get(key);
  if (bySlug) return { market: bySlug, canonical: raw === bySlug.slug };
  const byAlias = BY_ALIAS.get(key);
  return byAlias ? { market: byAlias, canonical: false } : null;
}
