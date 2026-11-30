import { NextResponse } from "next/server";
import { getCachedDaily } from "@/lib/daily/legacy-daily";

export const dynamic = "force-dynamic";

/**
 * GET /api/daily
 *
 * Returns the deterministic daily listing for today (ET).
 * Same listing is returned for all callers on the same ET calendar day.
 * soldPrice is NOT included — the /api/score endpoint reveals it.
 */
export async function GET() {
  const todayET = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const result = await getCachedDaily(todayET);
  if ("error" in result) {
    const status = result.error === "db error" ? 500 : 404;
    return NextResponse.json({ error: result.error }, { status });
  }
  return NextResponse.json(result);
}
