import { NextRequest, NextResponse } from "next/server";
import { fetchListingsBatch } from "@/lib/listing-fetch";
import { prisma } from "@/lib/db";
import { guardViewer, guardedListingIds } from "@/lib/daily/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/listings/batch?count=5
 *
 * Returns N random active listings with photos in a single DB round-trip
 * via the shared fetchListingsBatch helper. Used by the landing page to
 * warm sessionStorage with a full game's worth of listings before the
 * user clicks Play.
 *
 * Does NOT include soldPrice or streetAddress. Never serves a house from a
 * daily set that can still be played (daily-7 spec §7.6.5); nothing to
 * exclude, and no extra query, while the daily flags are unset.
 */
export async function GET(req: NextRequest) {
  const count = parseInt(req.nextUrl.searchParams.get("count") ?? "5", 10) || 5;
  let daily: Set<string> | null = null;
  try {
    const now = Date.now();
    daily = await guardedListingIds(prisma, now, process.env, guardViewer(req, now));
  } catch {
    daily = null; // fail open: /api/score still refuses guarded houses
  }
  const listings = daily && daily.size > 0
    ? await fetchListingsBatch(count, { serverExclude: daily })
    : await fetchListingsBatch(count);
  if (listings === null) {
    return NextResponse.json({ error: "db error" }, { status: 500 });
  }
  if (listings.length === 0) {
    return NextResponse.json({ error: "no listings available" }, { status: 404 });
  }
  return NextResponse.json({ listings });
}
