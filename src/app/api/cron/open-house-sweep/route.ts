import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/hmac";
import { notFound, NO_STORE, openHouseServerOn } from "@/lib/open-house/config";
import { openHouseDeps } from "@/lib/open-house/deps";
import { sweepStaging } from "@/lib/open-house/sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/cron/open-house-sweep: delete staging Open House rows older than 24 h and release
 * their claims (src/lib/open-house/sweep.ts). Vercel Cron (vercel.json, daily) sends
 * `Authorization: Bearer <CRON_SECRET>`.
 *
 * Order: CRON_SECRET first (unset → 404; wrong or missing bearer → 401, flag on or off, so the
 * flag state never leaks to an unauthenticated caller), then the flag. While FEATURE_OPEN_HOUSE
 * is off an authenticated call is a 200 `{ skipped: "feature_off" }` that touches no DB or
 * Redis, so the scheduled run doesn't log as a failure while Open House is dark.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return notFound();
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!openHouseServerOn()) return NextResponse.json({ skipped: "feature_off" }, { headers: NO_STORE });
  const { repo, store, now } = openHouseDeps();
  const r = await sweepStaging({ repo, store, nowMs: now() });
  return NextResponse.json(r, { headers: NO_STORE });
}
