import { NextRequest, NextResponse } from "next/server";
import { NO_STORE, notFound, openHousePublicOn } from "@/lib/open-house/config";
import { normalizeCode } from "@/lib/open-house/codes";
import { MAX_PLAYERS } from "@/lib/open-house/protocol";
import { openHouseDeps } from "@/lib/open-house/deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/open-house/[code]: public preview for the join page and its OG card (spec §8).
 * → `{ code, status, playerCount, maxPlayers, hostName }`. 404 `not_found` for an unknown
 * code, 404 `ended` once expired. Never carries the host's playerKey or user id.
 * `playerCount` is null: the live roster is only in the worker (status sync carries no count).
 * Limit: 30 / min / IP (middleware). 404 while FEATURE_OPEN_HOUSE is off.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!openHousePublicOn(req)) return notFound();
  const code = normalizeCode((await params).code);
  if (!code) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

  const { repo, now } = openHouseDeps();
  const oh = await repo.findOpenHouse(code);
  if (!oh) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  if (oh.status === "expired" || oh.expiresAt.getTime() <= now()) {
    return NextResponse.json({ error: "ended" }, { status: 404, headers: NO_STORE });
  }
  const hostName = oh.createdByUserId ? await repo.username(oh.createdByUserId) : null;
  return NextResponse.json(
    { code: oh.code, status: oh.status, playerCount: null, maxPlayers: MAX_PLAYERS, hostName },
    { headers: NO_STORE },
  );
}
