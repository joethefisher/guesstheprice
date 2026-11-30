import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getRequestFlags } from "@/lib/flags";
import { PID_COOKIE, mintPid, pidCookieOptions, readPid, signPid } from "@/lib/identity";
import { knownClientIp } from "@/lib/client-ip";
import { DailyHttpError, initialCounting, resolveTarget, startOrResumeAttempt } from "@/lib/daily/attempt";
import { dailyClock } from "@/lib/daily/guard";
import { freezeDailySet, SET_PUBLIC_SELECT } from "@/lib/daily/set";
import { dailySeedSecret, ipHashFor, isTestRequest, TEST_HEADER } from "@/lib/daily/env";
import { dailyErrorResponse, NO_STORE, readJsonBody } from "@/lib/daily/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  preview: z.boolean().optional(),
  dailyNumber: z.number().int().positive().optional(),
});

/**
 * POST /api/daily/attempt — start or resume today's seven-house attempt.
 * Spec daily-7-and-distribution §6.
 *
 * Idempotent upsert on (dailyNumber, playerKey). The player comes from the
 * session or the signed gtp_pid cookie (minted here on first use), never
 * from the body. The response holds only rounds already guessed.
 *
 * Dark while DAILY7_START_NUMBER is unset: every live request is 404
 * not_available and no cookie is set. Staff (gtp_staff) can play the
 * preview set with `{ preview: true }` after loading /api/daily?preview=1.
 */
export async function POST(req: NextRequest) {
  const raw = await readJsonBody(req);
  if (raw === undefined) return NextResponse.json({ error: "invalid json" }, { status: 400 });
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "validation failed" }, { status: 400 });

  const flags = getRequestFlags(req);
  const nowMs = Date.now();
  try {
    const target = resolveTarget(parsed.data, flags, dailyClock(nowMs));

    const session = await auth();
    const userId = session?.user?.id ?? null;
    const existingPid = readPid(req);
    const mintedPid = !userId && !existingPid ? mintPid() : null;
    // Sign before any write: without AUTH_SECRET this throws (fail closed)
    // instead of creating an attempt the browser can never come back to.
    const signedPid = mintedPid ? signPid(mintedPid) : null;

    if (target.preview || target.resumeOnly) {
      // Preview sets are frozen only by GET /api/daily?preview=1 (which keeps
      // the live single-house daily out of them); yesterday's set must exist.
      const set = await prisma.dailySet.findUnique({
        where: { dailyNumber: target.dailyNumber },
        select: SET_PUBLIC_SELECT,
      });
      if (!set) throw new DailyHttpError(target.resumeOnly ? 410 : 409, target.resumeOnly ? "day_over" : "set_not_ready");
    } else {
      await freezeDailySet(prisma, {
        dailyNumber: target.dailyNumber,
        dateET: target.dateET,
        preview: false,
        secret: dailySeedSecret(),
      });
    }

    const state = await startOrResumeAttempt(prisma, {
      target,
      userId,
      pid: existingPid ?? mintedPid,
      counting: initialCounting({
        preview: target.preview,
        staff: flags.staff,
        test: isTestRequest(req.headers.get(TEST_HEADER)),
      }),
      ipHash: ipHashFor(knownClientIp(req.headers), target.dailyNumber),
    });

    const res = NextResponse.json(state, { headers: NO_STORE });
    if (signedPid) res.cookies.set(PID_COOKIE, signedPid, pidCookieOptions());
    return res;
  } catch (e) {
    return dailyErrorResponse(e);
  }
}
