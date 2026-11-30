import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/hmac";
import { notFound, openHouseServerOn } from "@/lib/open-house/config";
import { openHouseDeps } from "@/lib/open-house/deps";
import { sweepStaging } from "@/lib/open-house/sweep";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/cron/open-house-sweep: delete staging Open House rows older than 24 h and release
 * their claims (src/lib/open-house/sweep.ts). Vercel Cron (vercel.json, daily) sends
 * `Authorization: Bearer <CRON_SECRET>`. 404 while FEATURE_OPEN_HOUSE is off or CRON_SECRET is
 * unset, so the scheduled call is a no-op until Open House is on.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!openHouseServerOn() || !secret) return notFound();
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { repo, store, now } = openHouseDeps();
  const r = await sweepStaging({ repo, store, nowMs: now() });
  return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
}
