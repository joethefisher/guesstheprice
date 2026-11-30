import { NextRequest, NextResponse } from "next/server";
import { authenticateInternal } from "@/lib/open-house/internal-auth";
import { openHouseDeps } from "@/lib/open-house/deps";
import { persistOpenHouseResults, RESULTS_MAX_BYTES } from "@/lib/open-house/results";

// node:crypto HMAC + constant-time compare (spec §9.6).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/internal/open-house/results: worker → Next only (live/src/dealer.ts HttpDealer).
 * HMAC-signed (x-oh-timestamp + x-oh-signature, ±60 s, single use); cookies are ignored.
 * 404 while FEATURE_OPEN_HOUSE is off or OPEN_HOUSE_INTERNAL_SECRET is unset.
 */
export async function POST(req: NextRequest) {
  const { repo, store, now } = openHouseDeps();
  const nowMs = now();
  const a = await authenticateInternal(req, { store, nowMs, maxBytes: RESULTS_MAX_BYTES });
  if (!a.ok) return a.res;
  const r = await persistOpenHouseResults({ repo, store: a.store, nowMs, log: (msg, meta) => console.warn(msg, meta) }, a.json);
  return NextResponse.json(r.body, { status: r.status, headers: { "cache-control": "no-store" } });
}
