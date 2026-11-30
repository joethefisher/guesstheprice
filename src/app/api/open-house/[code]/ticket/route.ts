import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { liveWsOrigin, NO_STORE, notFound, openHousePublicOn, tokenSecret } from "@/lib/open-house/config";
import { normalizeCode } from "@/lib/open-house/codes";
import { openHouseDeps } from "@/lib/open-house/deps";
import { validateDisplayName } from "@/lib/open-house/names";
import { resolveCaller } from "@/lib/open-house/player";
import { mintTicket } from "@/lib/open-house/ticket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ name: z.string().max(64).optional() }).strict();

/**
 * POST /api/open-house/[code]/ticket: a join ticket for the live worker (spec §6, §8).
 * Body `{ name? }` → `{ token, wsUrl, expiresAt }`. The token is an HS256 JWT bound to
 * {code, playerKey}, signed, valid 10 min, with a unique jti. NOT single-use yet: the worker
 * checks signature, code and expiry only, so a ticket replays until it expires. Single-use (the
 * Durable Object spending the jti) lands in P2, issue #19. The client still fetches a fresh
 * ticket before every (re)connect (spec §10), so enforcing it later changes nothing client-side.
 * Anonymous players must send a name; signed-in players default to their username.
 * Limit: 20 / min / IP (middleware). 404 while FEATURE_OPEN_HOUSE is off.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  if (!openHousePublicOn(req)) return notFound();
  const secret = tokenSecret();
  const ws = liveWsOrigin();
  if (!secret || !ws) return NextResponse.json({ error: "not_configured" }, { status: 503 });

  const code = normalizeCode((await params).code);
  if (!code) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const text = await req.text();
  if (text.length > 1024) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let raw: unknown = {};
  if (text.trim()) {
    try {
      raw = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "invalid json" }, { status: 400 });
    }
  }
  const body = Body.safeParse(raw);
  if (!body.success) return NextResponse.json({ error: "invalid_request" }, { status: 400 });

  const { repo, now } = openHouseDeps();
  const nowMs = now();
  const oh = await repo.findOpenHouse(code);
  if (!oh) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (oh.status === "expired" || oh.expiresAt.getTime() <= nowMs) return NextResponse.json({ error: "ended" }, { status: 404 });

  const session = await auth();
  const caller = resolveCaller(req, session?.user?.id);
  if (!caller) return NextResponse.json({ error: "not_configured" }, { status: 503 });

  let nameInput = body.data.name;
  const fromUsername = nameInput === undefined && caller.userId !== null;
  if (fromUsername) nameInput = (await repo.username(caller.userId!)) ?? undefined;
  if (nameInput === undefined) return NextResponse.json({ error: "name_required" }, { status: 400 });
  const name = validateDisplayName(nameInput);
  if (!name.ok) {
    // A username the name rules refuse (blocklist, reserved): ask for a name instead.
    if (fromUsername) return NextResponse.json({ error: "name_required" }, { status: 400 });
    return NextResponse.json({ error: "invalid_name", reason: name.reason }, { status: 400 });
  }

  const { token, claims } = mintTicket(
    { code, pk: caller.pk, name: name.name, signedIn: caller.signedIn, host: caller.pk === oh.hostKey },
    secret,
    nowMs,
  );
  const res = NextResponse.json(
    { token, wsUrl: `${ws}/parties/open-house/${code}`, expiresAt: claims.exp * 1000, name: name.name },
    { headers: NO_STORE },
  );
  caller.applyCookie?.(res);
  return res;
}
