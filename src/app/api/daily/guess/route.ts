import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getRequestFlags } from "@/lib/flags";
import { playerKeyFor, readPid } from "@/lib/identity";
import { DailyHttpError, resolveTarget, submitGuess } from "@/lib/daily/attempt";
import { dailyClock } from "@/lib/daily/guard";
import { DAILY_SET_SIZE } from "@/lib/daily/set";
import { dailyErrorResponse, NO_STORE, readJsonBody } from "@/lib/daily/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Unknown keys (playerKey, userId, pid, answers...) are stripped: identity
// never comes from the body.
const Body = z.object({
  round: z.number().int().min(1).max(DAILY_SET_SIZE),
  guess: z.number().int().min(1).max(1_000_000_000),
  preview: z.boolean().optional(),
  dailyNumber: z.number().int().positive().optional(),
});

/**
 * POST /api/daily/guess — score round k of the caller's attempt.
 * Spec daily-7-and-distribution §6.
 *
 * Response: RoundReveal for round k only. Round 7 adds
 * { completed, totalScore, avgAccuracy, percentileAtFinish, progress }.
 * Errors: 404 no_attempt, 409 out_of_order {expectedRound},
 * 409 already_guessed, 410 day_over (after midnight ET + 15 min),
 * 409 unplayable.
 */
export async function POST(req: NextRequest) {
  const raw = await readJsonBody(req);
  if (raw === undefined) return NextResponse.json({ error: "invalid json" }, { status: 400 });
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "validation failed" }, { status: 400 });
  const { round, guess } = parsed.data;

  const flags = getRequestFlags(req);
  const nowMs = Date.now();
  try {
    const target = resolveTarget(parsed.data, flags, dailyClock(nowMs));
    const session = await auth();
    const playerKey = playerKeyFor({ userId: session?.user?.id ?? null, pid: readPid(req) });
    if (!playerKey) throw new DailyHttpError(404, "no_attempt");

    const { reveal, completion } = await submitGuess(prisma, { target, playerKey, round, guess, nowMs });
    return NextResponse.json(completion ? { ...reveal, ...completion } : reveal, { headers: NO_STORE });
  } catch (e) {
    return dailyErrorResponse(e);
  }
}
