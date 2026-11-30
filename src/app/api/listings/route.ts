import { NextRequest, NextResponse } from "next/server";
import { fetchOneListing } from "@/lib/listing-fetch";
import { prisma } from "@/lib/db";
import { guardViewer, guardedListingIds, type GuardViewer } from "@/lib/daily/guard";

export const dynamic = "force-dynamic";

/**
 * GET /api/listings?exclude=id1,id2
 *
 * Returns a random active listing with photos in a single DB round-trip via
 * the shared fetchOneListing helper. Does NOT include soldPrice — the answer
 * is server-only.
 *
 * Houses in a daily set that can still be played are never served here
 * (daily-7 spec §5, §7.6.5); /api/score refuses them anyway. While the daily
 * flags are unset there is nothing to exclude and no extra query.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const excludeParam = searchParams.get("exclude") || "";
  const excludeIds = excludeParam
    ? excludeParam.split(",").filter(Boolean).slice(0, 50)
    : [];

  const daily = await dailyExclusions(guardViewer(req));
  const listing = await fetchOneListing(
    daily ? { exclude: excludeIds, serverExclude: daily } : { exclude: excludeIds },
  );
  if (!listing) {
    return NextResponse.json({ error: "no listings available" }, { status: 404 });
  }
  return NextResponse.json(listing);
}

/** Guarded daily ids to exclude, or null. Fails open: /api/score still refuses them. */
async function dailyExclusions(viewer: GuardViewer): Promise<Set<string> | null> {
  try {
    const ids = await guardedListingIds(prisma, Date.now(), process.env, viewer);
    return ids && ids.size > 0 ? ids : null;
  } catch {
    return null;
  }
}
