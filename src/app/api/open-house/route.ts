import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { dealEnv, NO_STORE, notFound, openHousePublicOn } from "@/lib/open-house/config";
import { generateCode } from "@/lib/open-house/codes";
import { DEFAULT_SETTINGS, MAX_AGE_MS, Settings } from "@/lib/open-house/protocol";
import { openHouseDeps } from "@/lib/open-house/deps";
import { resolveCaller } from "@/lib/open-house/player";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ settings: Settings.partial().strict().optional() }).strict();
const CODE_ATTEMPTS = 5;

/**
 * POST /api/open-house: host a new open house (spec §8). Body (optional):
 * `{ settings?: Partial<Settings> }`, merged over the defaults. → 201 `{ code, joinUrl }`.
 * Identity: the session, else the gtp_pid cookie (set here when missing).
 * Limit: 5 / 10 min / IP (middleware). 404 while FEATURE_OPEN_HOUSE is off.
 */
export async function POST(req: NextRequest) {
  if (!openHousePublicOn(req)) return notFound();

  const text = await req.text();
  if (text.length > 4096) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "invalid json" }, { status: 400 });
    }
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "invalid_settings" }, { status: 400 });
  const settings = Settings.safeParse({ ...DEFAULT_SETTINGS, ...(parsed.data.settings ?? {}) });
  if (!settings.success) return NextResponse.json({ error: "invalid_settings" }, { status: 400 });
  // The live engine answers teams_unavailable until P5.
  if (settings.data.mode === "teams") return NextResponse.json({ error: "teams_unavailable" }, { status: 400 });

  const session = await auth();
  const caller = resolveCaller(req, session?.user?.id);
  if (!caller) return NextResponse.json({ error: "not_configured" }, { status: 503 });

  const { repo, now } = openHouseDeps();
  const nowMs = now();
  let created: { code: string } | null = null;
  for (let i = 0; i < CODE_ATTEMPTS && !created; i++) {
    try {
      created = await repo.createOpenHouse({
        code: generateCode(),
        hostKey: caller.pk,
        createdByUserId: caller.userId,
        // env: rows made by a non-production deployment are swept after 24 h (spec §9.8)
        settings: { ...settings.data, env: dealEnv() },
        expiresAt: new Date(nowMs + MAX_AGE_MS),
      });
    } catch (e) {
      if ((e as { code?: string })?.code !== "P2002") throw e;
    }
  }
  if (!created) return NextResponse.json({ error: "try_again" }, { status: 503 });

  const res = NextResponse.json(
    { code: created.code, joinUrl: `${req.nextUrl.origin}/join/${created.code}` },
    { status: 201, headers: NO_STORE },
  );
  caller.applyCookie?.(res);
  return res;
}
