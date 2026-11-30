import { prisma } from "@/lib/db";
import { unstable_cache } from "next/cache";
import targetMarkets from "../../data/target-markets.json";

// Programmatic city pages turn data/target-markets.json + the Listing table
// into thousands of long-tail discoverable URLs (/cities/[state]/[city]).
// Aggregates are cached for a day — fresh enough for SEO, cheap enough for
// the edge.

export type CityIdentity = { city: string; state: string };

export type CityStats = {
  city: string;
  state: string;
  listingCount: number;
  /**
   * Display-safe median list price (see publicMedianPriceUsd): null below
   * MIN_LISTINGS_FOR_MEDIAN_PRICE listings, otherwise rounded to two
   * significant figures. Never one listing's exact price.
   */
  medianPriceUsd: number | null;
  medianBeds: number | null;
  medianSqft: number | null;
  topNeighborhoods: string[];
};

export function citySlug(city: string): string {
  return city
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function stateSlug(state: string): string {
  return state.toLowerCase();
}

// Stable sorted snapshot of every city we want a page for. Sourced from the
// canonical target-markets.json so adding a market = adding a city page.
export function getAllTargetCities(): CityIdentity[] {
  return targetMarkets.map((m) => ({ city: m.city, state: m.state }));
}

// Given URL params (slugs), find the canonical city+state. Returns null when
// the URL doesn't map to a real market — caller should 404.
export function resolveCityFromSlugs(
  stateSlugArg: string,
  citySlugArg: string,
): CityIdentity | null {
  const match = targetMarkets.find(
    (m) =>
      stateSlug(m.state) === stateSlugArg.toLowerCase() &&
      citySlug(m.city) === citySlugArg.toLowerCase(),
  );
  return match ? { city: match.city, state: match.state } : null;
}

function median<T extends number>(arr: T[]): T | null {
  if (arr.length === 0) return null;
  return arr[Math.floor(arr.length / 2)];
}

/**
 * Answer-leak guard for the public SEO pages. These pages are indexed and
 * every listing on them is playable, so a "median" over one to three homes
 * IS a home's answer (an odd-count median is always one listing's exact
 * price). Below this many listings we show no median price at all; a band
 * would still narrow a single house's guess to a few percent.
 */
export const MIN_LISTINGS_FOR_MEDIAN_PRICE = 10;

/** Round to two significant figures, in steps of at least $10,000. */
export function coarsePriceUsd(usd: number): number {
  const digits = Math.floor(Math.log10(Math.max(1, Math.abs(usd)))) + 1;
  const step = Math.max(10_000, 10 ** Math.max(0, digits - 2));
  return Math.round(usd / step) * step;
}

/**
 * The median list price safe to print on a public page: null under
 * MIN_LISTINGS_FOR_MEDIAN_PRICE listings, else the true median (mean of the
 * middle two for an even count) rounded by coarsePriceUsd. `sorted` must be
 * ascending.
 */
export function publicMedianPriceUsd(sorted: number[]): number | null {
  if (sorted.length < MIN_LISTINGS_FOR_MEDIAN_PRICE) return null;
  const mid = Math.floor(sorted.length / 2);
  const m = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return coarsePriceUsd(m);
}

// Cached city aggregate. unstable_cache uses (city, state) as the cache key.
// 24h revalidate keeps it fresh without hammering the DB on every crawl.
export const getCityStats = unstable_cache(
  async (city: string, state: string): Promise<CityStats> => {
    const where = { city, state, isActive: true, listPrice: { not: null } };
    const listings = await prisma.listing.findMany({
      where,
      select: {
        listPrice: true,
        beds: true,
        sqft: true,
        neighborhood: true,
      },
    });

    if (listings.length === 0) {
      return {
        city,
        state,
        listingCount: 0,
        medianPriceUsd: null,
        medianBeds: null,
        medianSqft: null,
        topNeighborhoods: [],
      };
    }

    const prices = listings.map((l) => l.listPrice as number).sort((a, b) => a - b);
    const beds = listings.map((l) => l.beds).sort((a, b) => a - b);
    const sqfts = listings
      .map((l) => l.sqft)
      .filter((s): s is number => s != null)
      .sort((a, b) => a - b);

    const neighborhoodCounts: Record<string, number> = {};
    for (const l of listings) {
      if (l.neighborhood) {
        neighborhoodCounts[l.neighborhood] =
          (neighborhoodCounts[l.neighborhood] ?? 0) + 1;
      }
    }
    const topNeighborhoods = Object.entries(neighborhoodCounts)
      .sort(([, a], [, b]) => b - a)
      .slice(0, 6)
      .map(([n]) => n);

    return {
      city,
      state,
      listingCount: listings.length,
      medianPriceUsd: publicMedianPriceUsd(prices),
      medianBeds: median(beds),
      medianSqft: median(sqfts),
      topNeighborhoods,
    };
  },
  ["city-stats:v2"],
  { revalidate: 86400, tags: ["city-stats:v2"] },
);

// Lightweight per-city counts only, used by the /cities index. Same 24h cache.
export const getAllCityCounts = unstable_cache(
  async (): Promise<Array<CityIdentity & { listingCount: number }>> => {
    const groups = await prisma.listing.groupBy({
      by: ["city", "state"],
      where: { isActive: true },
      _count: { _all: true },
    });
    const countByKey = new Map<string, number>();
    for (const g of groups) {
      countByKey.set(`${g.state}|${g.city}`, g._count._all);
    }
    return getAllTargetCities().map(({ city, state }) => ({
      city,
      state,
      listingCount: countByKey.get(`${state}|${city}`) ?? 0,
    }));
  },
  ["all-city-counts"],
  { revalidate: 86400, tags: ["city-stats:v2"] },
);

export function formatPriceUsd(usd: number | null): string | null {
  if (usd == null) return null;
  return usd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

export function formatSqft(sqft: number | null): string | null {
  if (sqft == null) return null;
  return `${sqft.toLocaleString("en-US")} sqft`;
}

export type NeighborhoodIdentity = {
  city: string;
  state: string;
  neighborhood: string;
};

export function neighborhoodSlug(n: string): string {
  return n
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// Build-time helper for generateStaticParams. Returns (city, state, neighborhood)
// for every (city, state) with at least MIN_CITY_LISTINGS active listings AND
// every neighborhood within that city having at least MIN_NEIGHBORHOOD_LISTINGS.
// Bounded build size: cities with thin coverage don't get neighborhood pages.
export const getAllNeighborhoodParams = unstable_cache(
  async (): Promise<NeighborhoodIdentity[]> => {
    const MIN_CITY = 5;
    const MIN_NEIGHBORHOOD = 2;
    const groups = await prisma.listing.groupBy({
      by: ["city", "state", "neighborhood"],
      where: { isActive: true, neighborhood: { not: null } },
      _count: { _all: true },
    });
    // Count per city across all neighborhoods to apply MIN_CITY.
    const cityCounts = new Map<string, number>();
    for (const g of groups) {
      const k = `${g.state}|${g.city}`;
      cityCounts.set(k, (cityCounts.get(k) ?? 0) + g._count._all);
    }
    return groups
      .filter((g) => g.neighborhood)
      .filter((g) => g._count._all >= MIN_NEIGHBORHOOD)
      .filter((g) => (cityCounts.get(`${g.state}|${g.city}`) ?? 0) >= MIN_CITY)
      .map((g) => ({
        city: g.city,
        state: g.state,
        neighborhood: g.neighborhood as string,
      }));
  },
  ["all-neighborhood-params"],
  { revalidate: 86400, tags: ["city-stats:v2"] },
);

// Resolve a neighborhood URL slug back to the canonical name + parent city.
// Returns null for unknown slugs (caller should 404).
export async function resolveNeighborhoodFromSlugs(
  stateSlugArg: string,
  citySlugArg: string,
  neighborhoodSlugArg: string,
): Promise<NeighborhoodIdentity | null> {
  const city = resolveCityFromSlugs(stateSlugArg, citySlugArg);
  if (!city) return null;
  const all = await getAllNeighborhoodParams();
  const match = all.find(
    (n) =>
      n.city === city.city &&
      n.state === city.state &&
      neighborhoodSlug(n.neighborhood) === neighborhoodSlugArg.toLowerCase(),
  );
  return match ?? null;
}

export type NeighborhoodStats = CityStats & { neighborhood: string };

export const getNeighborhoodStats = unstable_cache(
  async (
    city: string,
    state: string,
    neighborhood: string,
  ): Promise<NeighborhoodStats> => {
    const listings = await prisma.listing.findMany({
      where: { city, state, neighborhood, isActive: true, listPrice: { not: null } },
      select: { listPrice: true, beds: true, sqft: true, neighborhood: true },
    });
    if (listings.length === 0) {
      return {
        city,
        state,
        neighborhood,
        listingCount: 0,
        medianPriceUsd: null,
        medianBeds: null,
        medianSqft: null,
        topNeighborhoods: [],
      };
    }
    const prices = listings.map((l) => l.listPrice as number).sort((a, b) => a - b);
    const beds = listings.map((l) => l.beds).sort((a, b) => a - b);
    const sqfts = listings
      .map((l) => l.sqft)
      .filter((s): s is number => s != null)
      .sort((a, b) => a - b);
    return {
      city,
      state,
      neighborhood,
      listingCount: listings.length,
      medianPriceUsd: publicMedianPriceUsd(prices),
      medianBeds: median(beds),
      medianSqft: median(sqfts),
      topNeighborhoods: [],
    };
  },
  ["neighborhood-stats:v2"],
  { revalidate: 86400, tags: ["city-stats:v2"] },
);

// Pick "nearby markets" for cross-linking from a city page. Heuristic:
//   1. Same state, sorted by listing count desc (excluding current city).
//   2. If <3 same-state matches, fall back to same-tier markets from any state.
// Returns up to `limit` items. Cheap (in-process; no DB call beyond getAllCityCounts).
export async function getNearbyMarkets(
  current: CityIdentity,
  limit = 4,
): Promise<CityIdentity[]> {
  const allCounts = await getAllCityCounts();

  const sameState = allCounts
    .filter((c) => c.state === current.state && c.city !== current.city)
    .sort((a, b) => b.listingCount - a.listingCount)
    .slice(0, limit)
    .map(({ city, state }) => ({ city, state }));

  if (sameState.length >= limit) return sameState;

  // Fill remaining slots with high-coverage out-of-state markets to keep the
  // section meaningful even when the current state has limited coverage.
  const fillers = allCounts
    .filter((c) => c.state !== current.state)
    .sort((a, b) => b.listingCount - a.listingCount)
    .slice(0, limit - sameState.length)
    .map(({ city, state }) => ({ city, state }));

  return [...sameState, ...fillers];
}
