/**
 * The single-house daily served by GET /api/daily, behind its 24h cache. Shared with the Open
 * House deal, which must exclude the house players are ACTUALLY being served today: the cached
 * pick, not a recomputation (`hash % count` moves whenever the eligible count changes, e.g.
 * after the weekly ingest, while the cached pick stays put for the day).
 *
 * Moved from src/app/api/daily/route.ts with the same key parts and body, so the pick is the
 * same function. The cache ENTRY is not: unstable_cache keys on the key parts plus the compiled
 * callback's source, and the move changes that source, so the deploy that ships this file starts
 * a fresh entry and recomputes today's house (if the eligible count moved since the cached pick,
 * players get a different house mid-day). Merge gate B: deploy just after 00:00 ET.
 *
 * This is the ONLY cache around the daily. route.ts must not wrap it again (asserted in
 * src/app/api/daily/__tests__/route.test.ts): a second unstable_cache gets a second key, and the
 * deal could then exclude a different house from the one players are served.
 */
import { unstable_cache } from "next/cache";
import { hashDateString, getDailyNumber } from "@/lib/daily/service";
import { countEligibleListings, fetchDailyListing } from "@/lib/listing-fetch";
import type { ListingPublic } from "@/lib/game";

export interface DailyPayload {
  dailyNumber: number;
  dateET: string;
  listing: ListingPublic;
}

/**
 * Compute today's deterministic daily listing and serialise it for the wire.
 * Wrapped in unstable_cache keyed on the ET date so the same listing isn't
 * recomputed every request — the daily is identical for all callers within
 * a calendar day in America/New_York. 24h TTL.
 *
 * Key is v2 since list-price truth: v1 entries may hold a daily picked from
 * the old eligible set (no listPrice → /api/score 409s all day). The pick
 * below only ever sees listings with a listPrice (PLAYABLE_SQL/WHERE).
 * Deploy changes to eligibility just after midnight ET so the offset
 * (hash % count) doesn't move today's home under players mid-day.
 */
export const getCachedDaily = unstable_cache(
  async (todayET: string): Promise<DailyPayload | { error: string }> => {
    const dailyNumber = getDailyNumber(todayET);

    const count = await countEligibleListings();
    if (count === null) return { error: "db error" };
    if (count === 0) return { error: "no listings available" };

    const offset = hashDateString(todayET) % count;
    const listing = await fetchDailyListing(offset);
    if (listing === null) return { error: "db error" };

    return { dailyNumber, dateET: todayET, listing };
  },
  ["api:daily:v2"],
  { revalidate: 86400, tags: ["api:daily"] }
);
