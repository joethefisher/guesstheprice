import { NextRequest, NextResponse } from "next/server";
import {
  STAFF_COOKIE,
  signStaffCookie,
  staffCookieOptions,
  staffToken,
} from "@/lib/flags";
import { safeEqual } from "@/lib/hmac";

/**
 * GET /api/flags/staff?token=STAFF_FLAG_TOKEN
 *
 * Sets the HMAC-signed, 30-day `gtp_staff` cookie (see src/lib/flags.ts).
 *   - STAFF_FLAG_TOKEN unset (or < 32 chars): 404, the route is disabled.
 *   - token missing or wrong: 403, no cookie.
 *   - token right: 200 + Set-Cookie.
 *
 * Node runtime: node:crypto HMAC. Never cached.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const expected = staffToken();
  if (!expected) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const given = req.nextUrl.searchParams.get("token");
  if (!given || !safeEqual(given, expected)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  }

  const signed = signStaffCookie();
  if (!signed) {
    // Unreachable: staffToken() was non-null above.
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const res = NextResponse.json(
    { staff: true, expiresAt: signed.expiresAt.toISOString() },
    { headers: NO_STORE },
  );
  res.cookies.set(STAFF_COOKIE, signed.value, staffCookieOptions());
  return res;
}
