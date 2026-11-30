import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { parseDaily7StartNumber } from "@/lib/flags";
import { dailyResultVersion, dateETForDailyNumber } from "@/lib/daily/service";
import { lockUserProgress } from "@/lib/daily/attempt";

const ProgressBody = z.object({
  lastPlayedDateET: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  lastResult: z.record(z.unknown()).nullable().optional(),
  currentStreak: z.number().int().min(0).max(9999),
  bestStreak: z.number().int().min(0).max(9999),
  played: z.number().int().min(0).max(99999),
  history: z.array(z.number().nullable()).max(200),
  distribution: z.record(z.number().int().min(0)).optional(),
});
type Body = z.infer<typeof ProgressBody>;

type ProgressDb = Pick<typeof prisma, "userDailyProgress">;

const SERVER_OWNED = () => NextResponse.json({ error: "server_owned" }, { status: 409 });
const BAD_REQUEST = () => NextResponse.json({ error: "Bad request" }, { status: 400 });

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const progress = await prisma.userDailyProgress.findUnique({
    where: { userId: session.user.id },
  });
  return NextResponse.json(progress ?? null);
}

/**
 * True once the server has credited this row (daily-7 spec §4.4): it holds a
 * v2 result, or a day on/after the cutover. Client POSTs can't create either
 * (both are refused below), so only /api/daily/guess can make a row
 * server-owned, and from then on no client write may touch it.
 */
function isServerOwned(
  row: { lastPlayedDateET: string | null; lastResult: Prisma.JsonValue | null },
  cutoverET: string,
): boolean {
  if (dailyResultVersion(row.lastResult) === 2) return true;
  return row.lastPlayedDateET !== null && row.lastPlayedDateET >= cutoverET;
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const userId = session.user.id;

  const parsed = ProgressBody.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: "Invalid data" }, { status: 400 });

  const body = parsed.data;

  // While DAILY7_START_NUMBER is unset the client owns the streak: the
  // pre-D2 code path, unchanged (same queries, same responses).
  const start = parseDaily7StartNumber(process.env.DAILY7_START_NUMBER);
  if (start === null) {
    const existing = await prisma.userDailyProgress.findUnique({
      where: { userId },
      select: { played: true, bestStreak: true },
    });
    const bad = applyAntiRollback(body, existing);
    if (bad) return bad;
    return NextResponse.json(await writeProgress(prisma, userId, body));
  }

  // From the seven-house cutover the server owns the streak (daily-7 spec
  // §4.4): it is written only by /api/daily/guess. This route stays for the
  // one-time localStorage import of pre-cutover progress, so it refuses
  //   - a day on/after the cutover, or a v2 (server-format) result, and
  //   - ANY write once the stored row is server-owned, whatever date the
  //     client claims (earlier, null or later).
  // The check and the write run under the same per-user advisory lock as the
  // server credit, so a racing import can't land after a credit.
  const cutoverET = dateETForDailyNumber(start);
  if (body.lastPlayedDateET && body.lastPlayedDateET >= cutoverET) return SERVER_OWNED();
  if (dailyResultVersion(body.lastResult) === 2) return SERVER_OWNED();

  return prisma.$transaction(async (tx) => {
    await lockUserProgress(tx, userId);
    const existing = await tx.userDailyProgress.findUnique({
      where: { userId },
      select: { played: true, bestStreak: true, lastPlayedDateET: true, lastResult: true },
    });
    if (existing && isServerOwned(existing, cutoverET)) return SERVER_OWNED();
    const bad = applyAntiRollback(body, existing);
    if (bad) return bad;
    return NextResponse.json(await writeProgress(tx, userId, body));
  });
}

/** Anti-rollback: refuse a lower `played`, keep the higher `bestStreak` (mutates body). */
function applyAntiRollback(
  body: Body,
  existing: { played: number; bestStreak: number } | null,
): NextResponse | null {
  if (!existing) return null;
  if (body.played < existing.played) return BAD_REQUEST();
  if (body.bestStreak < existing.bestStreak) body.bestStreak = existing.bestStreak;
  return null;
}

function writeProgress(db: ProgressDb, userId: string, body: Body) {
  const safeHistory = body.history.slice(-35);
  // Prisma requires Prisma.JsonNull for nullable JSON columns — plain null is rejected
  const lastResult: Prisma.InputJsonValue | typeof Prisma.JsonNull =
    body.lastResult != null ? (body.lastResult as Prisma.InputJsonValue) : Prisma.JsonNull;

  return db.userDailyProgress.upsert({
    where: { userId },
    create: { userId, ...body, history: safeHistory, lastResult },
    update: { ...body, history: safeHistory, lastResult },
  });
}
