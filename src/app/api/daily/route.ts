import { NextRequest, NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { hashDateString, getDailyNumber } from "@/lib/daily/service";
import { countEligibleListings, fetchDailyListing, fetchListingsByIds } from "@/lib/listing-fetch";
import type { ListingPublic } from "@/lib/game";
import { prisma } from "@/lib/db";
import { getFlags, getRequestFlags, isSevenHouseDay } from "@/lib/flags";
import { DailySetError, freezeDailySet, previewNumberFor, type DailySetPublic } from "@/lib/daily/set";
import { dailySeedSecret } from "@/lib/daily/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

interface DailyPayload {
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
const getCachedDaily = unstable_cache(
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

interface SevenPayload {
  dailyNumber: number;
  dateET: string;
  mode: "seven";
  preview?: true;
  listings: ListingPublic[];
}

/**
 * Freeze (first call of the day) and hydrate a seven-house set. Public
 * fields only: the DailySet answer snapshot is never selected here, and the
 * hydrated listings use the same answer-free shape as /api/listings.
 * Throws on any failure so unstable_cache never stores an error.
 */
async function buildSevenPayload(set: DailySetPublic, preview: boolean): Promise<SevenPayload> {
  const listings = await fetchListingsByIds(set.listingIds);
  if (listings.some((l) => l === null)) throw new DailySetError("snapshot_failed");
  return {
    dailyNumber: set.dailyNumber,
    dateET: set.dateET,
    mode: "seven",
    ...(preview ? { preview: true as const } : {}),
    listings: listings as ListingPublic[],
  };
}

// v3: seven-house days (spec §6). The set is frozen in DailySet, so a cache
// miss mid-day (deploy, eviction) rebuilds the identical payload.
const getCachedSeven = unstable_cache(
  async (todayET: string): Promise<SevenPayload> => {
    const set = await freezeDailySet(prisma, {
      dailyNumber: getDailyNumber(todayET),
      dateET: todayET,
      preview: false,
      secret: dailySeedSecret(),
    });
    return buildSevenPayload(set, false);
  },
  ["api:daily:v3"],
  { revalidate: 86400, tags: ["api:daily"] }
);

function sevenError(e: unknown) {
  if (e instanceof DailySetError) {
    console.error(`[daily] seven-house set unavailable: ${e.code}`);
  } else {
    console.error("[daily] seven-house set error", e instanceof Error ? e.message : e);
  }
  return NextResponse.json({ error: "daily unavailable" }, { status: 503 });
}

/**
 * Staff preview set for today: dailyNumber = 1_000_000 + n, seeded
 * "preview:" + date, never counted. Uncached (staff only). On a
 * single-house day the live daily listing is excluded from the pick, so the
 * preview guard can never touch the house real players are scoring.
 */
async function previewResponse(todayET: string) {
  const n = getDailyNumber(todayET);
  try {
    const exclude: string[] = [];
    if (!isSevenHouseDay(n, getFlags())) {
      const legacy = await getCachedDaily(todayET);
      if ("listing" in legacy) exclude.push(legacy.listing.id);
    }
    const set = await freezeDailySet(prisma, {
      dailyNumber: previewNumberFor(n),
      dateET: todayET,
      preview: true,
      secret: dailySeedSecret(),
      exclude,
    });
    const payload = await buildSevenPayload(set, true);
    return NextResponse.json(payload, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return sevenError(e);
  }
}

/**
 * GET /api/daily
 *
 * Returns the deterministic daily for today (ET).
 * Same listing(s) for all callers on the same ET calendar day.
 * listPrice / soldPrice / streetAddress are NOT included; they are revealed
 * per round by /api/score (single house) or /api/daily/guess (seven houses).
 *
 *   - daily n >= DAILY7_START_NUMBER: { dailyNumber, dateET, mode: "seven", listings[7] }
 *   - otherwise (and always while the flag is unset): the legacy
 *     { dailyNumber, dateET, listing }, byte-for-byte the pre-D2 response
 *     and the same v2 cache entry. A missing `mode` means single house.
 *   - ?preview=1 with a valid gtp_staff cookie: today's staff preview set.
 *     Without the cookie the parameter is ignored.
 */
export async function GET(req?: NextRequest) {
  const todayET = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const flags = req ? getRequestFlags(req) : getFlags();
  if (flags.dailyPreview && req?.nextUrl.searchParams.get("preview") === "1") {
    return previewResponse(todayET);
  }
  if (isSevenHouseDay(getDailyNumber(todayET), flags)) {
    try {
      return NextResponse.json(await getCachedSeven(todayET));
    } catch (e) {
      return sevenError(e);
    }
  }

  const result = await getCachedDaily(todayET);
  if ("error" in result) {
    const status = result.error === "db error" ? 500 : 404;
    return NextResponse.json({ error: result.error }, { status });
  }
  return NextResponse.json(result);
}
