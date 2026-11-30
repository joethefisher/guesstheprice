/**
 * Daily-7 attempts: start/resume, sequential guesses, completion, and the
 * server-owned streak. Spec daily-7-and-distribution §3, §4.4, §6, §7.6, §8.
 *
 * Rules enforced here (routes stay thin):
 *   - The player is the session user ("u:<id>") or the signed gtp_pid cookie
 *     ("a:<pid>"), never anything in a request body.
 *   - One attempt per (dailyNumber, playerKey): the DB unique constraint;
 *     concurrent creation re-reads the winner.
 *   - Rounds are strictly sequential and each takes one guess; a double
 *     submit loses on Round @@unique([gameId, roundNumber]) and gets 409.
 *   - Scoring uses the DailySet answer snapshot, never the live listPrice.
 *   - A response only ever carries the answers of rounds already guessed.
 *   - Daily total = sum of raw round scores (0..700), no combo multiplier.
 *   - Only a 7/7 attempt completes. The streak is credited to the SET's
 *     day (so a finish inside the 15-min grace counts for that day), via
 *     `creditDailyResult` (no rewind when days arrive out of order).
 *   - counted=false for staff, the staff preview set (always), the e2e
 *     header, and the 4th+ anonymous completion from one ipHash in a day.
 *   - Signing in adopts this browser's anonymous attempt for the day
 *     (spec §7.6.3 claim, done at attempt start so it can't be skipped);
 *     if the user already has one, the anonymous attempt is marked
 *     counted=false "dup_after_claim".
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { DAILY_PREVIEW_OFFSET, isSevenHouseDay, type Flags } from "@/lib/flags";
import { playerKeyFor, type PlayerKey } from "@/lib/identity";
import { accuracyFromGuess, computeGameAggregates, scoreGuess, type AccuracyTier } from "@/lib/scoring";
import { DAILY_SET_SIZE, isPreviewNumber, loadSetAnswers } from "@/lib/daily/set";
import type { DailyClock } from "@/lib/daily/guard";
import {
  accuracyToBucket,
  creditDailyResult,
  progressFromRow,
  type AccuracyBucket,
  type CreditOutcome,
  type StreakSnapshot,
} from "@/lib/daily/service";

/** Anonymous completions from one ipHash per day that still count (spec §7.6.2: "above 3"). */
export const IP_CAP = 3;
// Namespaces for pg_advisory_xact_lock(int, int).
const LOCK_IP_CAP = 7_001;
const LOCK_PROGRESS = 7_002;

export class DailyHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = "DailyHttpError";
  }
}

// ─── Target day ──────────────────────────────────────────────────────────────

export interface DailyTarget {
  /** The DailySet / Game.dailyNumber (preview = 1_000_000 + n). */
  dailyNumber: number;
  /** The live day number n. */
  liveNumber: number;
  dateET: string;
  preview: boolean;
  /** Yesterday inside the grace window: existing attempts only. */
  resumeOnly: boolean;
}

/**
 * Which day a request plays. Default: today's live set. `preview` (or a
 * preview dailyNumber) needs the staff flag. Live days must be seven-house
 * days, so with DAILY7_START_NUMBER unset every live request is 404.
 */
export function resolveTarget(
  input: { dailyNumber?: number; preview?: boolean },
  flags: Pick<Flags, "daily7StartNumber" | "dailyPreview">,
  clock: DailyClock,
): DailyTarget {
  const preview = input.preview === true || (input.dailyNumber != null && isPreviewNumber(input.dailyNumber));
  if (preview && input.dailyNumber != null && !isPreviewNumber(input.dailyNumber)) {
    throw new DailyHttpError(400, "validation failed");
  }
  if (preview && !flags.dailyPreview) throw new DailyHttpError(403, "staff_only");
  const live =
    input.dailyNumber == null ? clock.today : preview ? input.dailyNumber - DAILY_PREVIEW_OFFSET : input.dailyNumber;
  if (!preview && !isSevenHouseDay(live, flags)) throw new DailyHttpError(404, "not_available");

  const dailyNumber = preview ? DAILY_PREVIEW_OFFSET + live : live;
  if (live === clock.today) {
    return { dailyNumber, liveNumber: live, dateET: clock.todayET, preview, resumeOnly: false };
  }
  if (live === clock.yesterday && clock.inGrace) {
    return { dailyNumber, liveNumber: live, dateET: clock.yesterdayET, preview, resumeOnly: true };
  }
  if (live < clock.today) throw new DailyHttpError(410, "day_over");
  throw new DailyHttpError(404, "not_available");
}

/** counted / excludeReason fixed at attempt creation (ip_cap is decided at completion). */
export function initialCounting(p: { preview: boolean; staff: boolean; test: boolean }): {
  counted: boolean;
  excludeReason: string | null;
} {
  if (p.test) return { counted: false, excludeReason: "test" };
  if (p.preview || p.staff) return { counted: false, excludeReason: "staff" };
  return { counted: true, excludeReason: null };
}

// ─── DTOs ────────────────────────────────────────────────────────────────────

export interface RoundReveal {
  round: number;
  listingId: string;
  guess: number;
  actualPrice: number;
  score: number;
  tier: AccuracyTier;
  errorPct: number;
  errorDollars: number;
  streetAddress: string;
  exact: { lat: number; lng: number } | null;
}

export interface AttemptState {
  attemptId: string;
  dailyNumber: number;
  dateET: string;
  preview: boolean;
  roundsDone: number;
  completed: boolean;
  totalScore: number | null;
  /** Only rounds already guessed, in order. */
  revealed: RoundReveal[];
}

export interface ProgressSummary {
  outcome: CreditOutcome;
  currentStreak: number;
  bestStreak: number;
  played: number;
  lastPlayedDateET: string | null;
}

export interface GuessResult {
  reveal: RoundReveal;
  completion: {
    completed: true;
    totalScore: number;
    avgAccuracy: number;
    /** D3 (distribution) fills this; null until then. */
    percentileAtFinish: number | null;
    /** Signed-in live days only; null for anonymous players and the preview set. */
    progress: ProgressSummary | null;
  } | null;
}

export interface RoundSummary {
  round: number;
  listingId: string;
  guess: number;
  actualPrice: number;
  score: number;
  tier: AccuracyTier;
  city: string | null;
  state: string | null;
}

/** UserDailyProgress.lastResult for a seven-house day (spec §4.4, v: 2). */
export interface DailyResultV2 {
  v: 2;
  dailyNumber: number;
  dateET: string;
  totalScore: number;
  avgAccuracy: number;
  percentileAtFinish: number | null;
  rounds: RoundSummary[];
  /** Same 0–100 domain as the legacy single-house accuracy (history, buckets). */
  accuracy: number;
  bucket: AccuracyBucket;
  /** Streak just before this day was credited (lets a late day rebuild the streak). */
  streakBefore?: StreakSnapshot;
}

function toReveal(
  round: number,
  listingId: string,
  guess: number,
  actual: number,
  listing: { streetAddress: string; latitude: number | null; longitude: number | null } | null,
): RoundReveal {
  const r = scoreGuess(guess, actual);
  return {
    round,
    listingId,
    guess,
    actualPrice: actual,
    score: r.score,
    tier: r.tier,
    errorPct: r.errorPct,
    errorDollars: r.errorDollars,
    streetAddress: listing?.streetAddress ?? "",
    exact:
      listing && listing.latitude != null && listing.longitude != null
        ? { lat: listing.latitude, lng: listing.longitude }
        : null,
  };
}

// ─── Attempt start / resume ──────────────────────────────────────────────────

const ATTEMPT_SELECT = {
  id: true,
  userId: true,
  dailyNumber: true,
  playerKey: true,
  counted: true,
  excludeReason: true,
  ipHash: true,
  startedAt: true,
  completedAt: true,
  totalScore: true,
} as const satisfies Prisma.GameSelect;

type AttemptRow = Prisma.GameGetPayload<{ select: typeof ATTEMPT_SELECT }>;

type Tx = Prisma.TransactionClient;

/**
 * Serialise every write to one user's UserDailyProgress row for the rest of
 * `tx`: the server credit here and the legacy client import in
 * /api/user/daily take the same lock, so neither can overwrite the other.
 */
export async function lockUserProgress(tx: Pick<Tx, "$executeRaw">, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_PROGRESS}::int, hashtext(${userId}))`;
}
type Db = PrismaClient;

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string })?.code === "P2002";
}

async function findAttempt(db: Tx | Db, dailyNumber: number, playerKey: string): Promise<AttemptRow | null> {
  return db.game.findUnique({
    where: { dailyNumber_playerKey: { dailyNumber, playerKey } },
    select: ATTEMPT_SELECT,
  });
}

export async function startOrResumeAttempt(
  db: Db,
  p: {
    target: DailyTarget;
    userId: string | null;
    pid: string | null;
    counting: { counted: boolean; excludeReason: string | null };
    ipHash: string | null;
  },
): Promise<AttemptState> {
  const { target, userId, pid } = p;
  const playerKey = playerKeyFor({ userId, pid });
  if (!playerKey) throw new DailyHttpError(401, "no_identity");

  let attempt = await findAttempt(db, target.dailyNumber, playerKey);

  if (userId && pid) {
    if (!attempt) {
      attempt = await adoptAnonymousAttempt(db, { target, userId, pid });
    } else {
      // The user already has an attempt: this browser's anonymous one can't count too.
      await db.game.updateMany({
        where: { dailyNumber: target.dailyNumber, playerKey: `a:${pid}`, userId: null, counted: true },
        data: { counted: false, excludeReason: "dup_after_claim" },
      });
    }
  }

  if (!attempt) {
    if (target.resumeOnly) throw new DailyHttpError(410, "day_over");
    try {
      attempt = await db.game.create({
        data: {
          sessionId: playerKey,
          userId,
          gameType: "daily",
          totalRounds: DAILY_SET_SIZE,
          dailyNumber: target.dailyNumber,
          playerKey,
          counted: p.counting.counted,
          excludeReason: p.counting.excludeReason,
          ipHash: p.ipHash,
        },
        select: ATTEMPT_SELECT,
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      attempt = await findAttempt(db, target.dailyNumber, playerKey);
      if (!attempt) throw e;
    }
  }

  return attemptState(db, attempt, target);
}

/**
 * Re-key this browser's anonymous attempt for the day to the signed-in user
 * (spec §7.6.3). Credits the streak if it was already completed.
 */
async function adoptAnonymousAttempt(
  db: Db,
  p: { target: DailyTarget; userId: string; pid: string },
): Promise<AttemptRow | null> {
  const { target, userId, pid } = p;
  try {
    return await db.$transaction(async (tx) => {
      const anon = await findAttempt(tx, target.dailyNumber, `a:${pid}`);
      if (!anon || anon.userId) return null;
      const adopted = await tx.game.update({
        where: { id: anon.id },
        data: { playerKey: `u:${userId}`, userId },
        select: ATTEMPT_SELECT,
      });
      if (adopted.completedAt && !target.preview) {
        const set = await loadSetAnswers(tx, target.dailyNumber);
        if (set) {
          const rounds = await completedRounds(tx, adopted.id);
          await creditStreak(tx, userId, buildResult(target.dailyNumber, set, rounds, adopted.totalScore ?? 0));
        }
      }
      return adopted;
    });
  } catch (e) {
    // The user's own attempt was created concurrently: use it, and the
    // anonymous one stays as it was (the next start marks it dup_after_claim).
    if (!isUniqueViolation(e)) throw e;
    return findAttempt(db, target.dailyNumber, `u:${userId}`);
  }
}

async function attemptState(db: Db, attempt: AttemptRow, target: DailyTarget): Promise<AttemptState> {
  const rounds = await db.round.findMany({
    where: { gameId: attempt.id },
    orderBy: { roundNumber: "asc" },
    select: { roundNumber: true, listingId: true, guess: true },
  });
  let revealed: RoundReveal[] = [];
  if (rounds.length > 0) {
    const set = await loadSetAnswers(db, target.dailyNumber);
    if (!set) throw new DailyHttpError(409, "unplayable");
    const listings = await db.listing.findMany({
      where: { id: { in: rounds.map((r) => r.listingId) } },
      select: { id: true, streetAddress: true, latitude: true, longitude: true },
    });
    const byId = new Map(listings.map((l) => [l.id, l]));
    revealed = rounds.map((r) =>
      toReveal(r.roundNumber, r.listingId, r.guess ?? 0, set.answers[r.roundNumber - 1], byId.get(r.listingId) ?? null),
    );
  }
  return {
    attemptId: attempt.id,
    dailyNumber: target.dailyNumber,
    dateET: target.dateET,
    preview: target.preview,
    roundsDone: rounds.length,
    completed: attempt.completedAt !== null,
    totalScore: attempt.completedAt !== null ? attempt.totalScore : null,
    revealed,
  };
}

// ─── Guess ───────────────────────────────────────────────────────────────────

export async function submitGuess(
  db: Db,
  p: { target: DailyTarget; playerKey: PlayerKey; round: number; guess: number; nowMs: number },
): Promise<GuessResult> {
  const { target, playerKey, round, guess } = p;
  try {
    return await db.$transaction(
      async (tx) => {
        const attempt = await findAttempt(tx, target.dailyNumber, playerKey);
        if (!attempt) throw new DailyHttpError(404, "no_attempt");
        const set = await loadSetAnswers(tx, target.dailyNumber);
        if (!set) throw new DailyHttpError(409, "unplayable");

        const done = await tx.round.count({ where: { gameId: attempt.id } });
        if (attempt.completedAt !== null || round <= done) throw new DailyHttpError(409, "already_guessed");
        if (round !== done + 1) throw new DailyHttpError(409, "out_of_order", { expectedRound: done + 1 });

        const listingId = set.listingIds[round - 1];
        const actual = set.answers[round - 1];
        const listing = await tx.listing.findUnique({
          where: { id: listingId },
          select: { city: true, state: true, streetAddress: true, latitude: true, longitude: true },
        });
        if (!listing || !(typeof actual === "number" && actual > 0)) {
          throw new DailyHttpError(409, "unplayable");
        }

        const scored = scoreGuess(guess, actual);
        const now = new Date(p.nowMs);
        await tx.round.create({
          data: {
            gameId: attempt.id,
            listingId,
            roundNumber: round,
            guess,
            score: scored.score,
            accuracy: accuracyFromGuess(guess, actual),
            listingCity: listing.city,
            listingState: listing.state,
            guessedAt: now,
          },
        });
        const reveal = toReveal(round, listingId, guess, actual, listing);
        if (round < DAILY_SET_SIZE) return { reveal, completion: null };

        return { reveal, completion: await complete(tx, attempt, target, set, now) };
      },
      { timeout: 10_000 },
    );
  } catch (e) {
    if (isUniqueViolation(e)) throw new DailyHttpError(409, "already_guessed");
    throw e;
  }
}

type SetSnapshot = NonNullable<Awaited<ReturnType<typeof loadSetAnswers>>>;
type CompletedRound = Awaited<ReturnType<typeof completedRounds>>[number];

async function completedRounds(tx: Tx, gameId: string) {
  return tx.round.findMany({
    where: { gameId },
    orderBy: { roundNumber: "asc" },
    select: { roundNumber: true, listingId: true, guess: true, score: true, accuracy: true, listingCity: true, listingState: true },
  });
}

function buildResult(dailyNumber: number, set: SetSnapshot, rounds: CompletedRound[], totalScore: number): DailyResultV2 {
  const avgAccuracy = Math.round(totalScore / DAILY_SET_SIZE);
  return {
    v: 2,
    dailyNumber,
    dateET: set.dateET,
    totalScore,
    avgAccuracy,
    percentileAtFinish: null,
    rounds: rounds.map((r) => {
      const actual = set.answers[r.roundNumber - 1];
      return {
        round: r.roundNumber,
        listingId: r.listingId,
        guess: r.guess ?? 0,
        actualPrice: actual,
        score: r.score ?? 0,
        tier: scoreGuess(r.guess ?? 0, actual).tier,
        city: r.listingCity,
        state: r.listingState,
      };
    }),
    accuracy: avgAccuracy,
    bucket: accuracyToBucket(avgAccuracy),
  };
}

async function complete(
  tx: Tx,
  attempt: AttemptRow,
  target: DailyTarget,
  set: SetSnapshot,
  now: Date,
): Promise<NonNullable<GuessResult["completion"]>> {
  const rounds = await completedRounds(tx, attempt.id);
  if (rounds.length !== DAILY_SET_SIZE) throw new DailyHttpError(409, "out_of_order", { expectedRound: rounds.length + 1 });
  const totalScore = rounds.reduce((s, r) => s + (r.score ?? 0), 0);
  const aggregates = computeGameAggregates(
    rounds.map((r) => ({
      score: r.score,
      accuracy: r.accuracy,
      guess: r.guess,
      soldPrice: set.answers[r.roundNumber - 1],
    })),
  );

  let counted = attempt.counted;
  let excludeReason = attempt.excludeReason;
  if (counted && attempt.userId === null && attempt.ipHash) {
    // Serialise completions per (day, ipHash) so concurrent finishes can't all see "< 3".
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_IP_CAP}::int, hashtext(${`${target.dailyNumber}:${attempt.ipHash}`}))`;
    const others = await tx.game.count({
      where: {
        dailyNumber: target.dailyNumber,
        ipHash: attempt.ipHash,
        userId: null,
        counted: true,
        completedAt: { not: null },
        id: { not: attempt.id },
      },
    });
    if (others >= IP_CAP) {
      counted = false;
      excludeReason = "ip_cap";
    }
  }

  await tx.game.update({
    where: { id: attempt.id },
    data: {
      completedAt: now,
      totalScore,
      ...aggregates,
      durationMs: now.getTime() - attempt.startedAt.getTime(),
      counted,
      excludeReason,
    },
  });

  const result = buildResult(target.dailyNumber, set, rounds, totalScore);
  const progress = attempt.userId && !target.preview ? await creditStreak(tx, attempt.userId, result) : null;
  return {
    completed: true,
    totalScore,
    avgAccuracy: result.avgAccuracy,
    percentileAtFinish: null,
    progress,
  };
}

const EMPTY_PROGRESS_ROW = {
  lastPlayedDateET: null,
  lastResult: null,
  currentStreak: 0,
  bestStreak: 0,
  played: 0,
  history: [],
  distribution: {},
};

/** Credit `result` to the user's UserDailyProgress for the set's day, inside `tx`. */
async function creditStreak(tx: Tx, userId: string, result: DailyResultV2): Promise<ProgressSummary> {
  await lockUserProgress(tx, userId);
  const row = await tx.userDailyProgress.findUnique({ where: { userId } });
  const before = progressFromRow(row ?? EMPTY_PROGRESS_ROW);
  const stamped: DailyResultV2 = {
    ...result,
    streakBefore: { lastPlayedDateET: before.lastPlayedDateET, currentStreak: before.currentStreak },
  };
  const { progress, applied, outcome } = creditDailyResult(before, stamped, result.dateET);
  if (applied) {
    const data = {
      lastPlayedDateET: progress.lastPlayedDateET,
      lastResult: (progress.lastResult ?? Prisma.JsonNull) as Prisma.InputJsonValue | typeof Prisma.JsonNull,
      currentStreak: progress.currentStreak,
      bestStreak: progress.bestStreak,
      played: progress.played,
      history: progress.history as Prisma.InputJsonValue,
      distribution: progress.distribution as Prisma.InputJsonValue,
    };
    await tx.userDailyProgress.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  }
  return {
    outcome,
    currentStreak: progress.currentStreak,
    bestStreak: progress.bestStreak,
    played: progress.played,
    lastPlayedDateET: progress.lastPlayedDateET,
  };
}
