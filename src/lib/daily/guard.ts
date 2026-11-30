/**
 * Answer-leak guards for the seven-house daily (spec §6 "/api/score",
 * "/api/saved", §5 "/api/listings", §7.6.5, §8).
 *
 * A daily set is GUARDED while it can still be played:
 *   - live set n, when n is a seven-house day (n >= DAILY7_START_NUMBER),
 *     for every player,
 *   - staff preview set 1_000_000 + n, for the preview session only: a
 *     request carrying a valid gtp_staff cookie. Other players' free play
 *     never loses the seven preview houses and never pays a query for them.
 * for today's n, plus yesterday's during the 15-minute grace after
 * midnight ET.
 *
 * While no set can be guarded for the caller (DAILY7_START_NUMBER unset and
 * no valid staff cookie, i.e. every production request today) every helper
 * returns null WITHOUT touching the database, so the guarded routes run
 * exactly their pre-D2 code path.
 */
import type { PrismaClient } from "@prisma/client";
import {
  DAILY_PREVIEW_OFFSET, STAFF_COOKIE, isSevenHouseDay, parseDaily7StartNumber, staffToken, verifyStaffCookie,
} from "@/lib/flags";
import { dateETAt, etMidnightUtcMs, getDailyNumber, previousDayET } from "@/lib/daily/service";

type Env = Record<string, string | undefined>;

/** An attempt may be finished until midnight ET plus this grace (spec §3 "Completion"). */
export const DAY_GRACE_MS = 15 * 60_000;

export interface DailyClock {
  todayET: string;
  today: number;
  yesterdayET: string;
  yesterday: number;
  /** now < today's ET midnight + 15 min: yesterday's attempts can still be finished. */
  inGrace: boolean;
}

export function dailyClock(nowMs: number): DailyClock {
  const todayET = dateETAt(nowMs);
  const yesterdayET = previousDayET(todayET);
  return {
    todayET,
    today: getDailyNumber(todayET),
    yesterdayET,
    yesterday: getDailyNumber(yesterdayET),
    inGrace: nowMs < etMidnightUtcMs(todayET) + DAY_GRACE_MS,
  };
}

/** Who is asking. Only the staff preview session has its preview set guarded. */
export interface GuardViewer {
  staff: boolean;
}
export const PUBLIC_VIEWER: GuardViewer = Object.freeze({ staff: false });

/** The guard viewer for a request: staff iff it carries a valid gtp_staff cookie. */
export function guardViewer(
  req: { cookies: { get(name: string): { value: string } | undefined } },
  nowMs: number = Date.now(),
  env: Env = process.env,
): GuardViewer {
  // No token configured: no staff cookie can be valid; skip the HMAC.
  if (staffToken(env) === null) return PUBLIC_VIEWER;
  return { staff: verifyStaffCookie(req.cookies.get(STAFF_COOKIE)?.value, nowMs, env) };
}

/** Daily numbers whose sets are guarded for `viewer` at `nowMs`. Pure; [] = guards inactive. */
export function guardedDailyNumbers(
  nowMs: number,
  env: Env = process.env,
  viewer: GuardViewer = PUBLIC_VIEWER,
): number[] {
  const flags = { daily7StartNumber: parseDaily7StartNumber(env.DAILY7_START_NUMBER) };
  const previewPossible = viewer.staff && staffToken(env) !== null;
  if (flags.daily7StartNumber === null && !previewPossible) return [];
  const c = dailyClock(nowMs);
  const days = c.inGrace && c.yesterday !== c.today ? [c.today, c.yesterday] : [c.today];
  const out: number[] = [];
  for (const d of days) if (isSevenHouseDay(d, flags)) out.push(d);
  if (previewPossible) for (const d of days) out.push(DAILY_PREVIEW_OFFSET + d);
  return out;
}

// DailySet rows never change once frozen, so a found row is cached for the
// life of the process (and freezeDailySet records the rows it writes or
// reads, so the freezing instance never misses its own set).
//
// A missing LIVE set is re-queried on every request: another instance may
// freeze it at any moment and start serving its houses, so a just-frozen
// live set must be guarded on the very next request. The miss window is
// midnight ET -> the day's first /api/daily, then the positive cache takes
// over and the guard costs no query.
//
// A missing PREVIEW set is negative-cached for PREVIEW_MISS_TTL_MS: it is
// only ever looked up for the staff preview session, is never counted, and
// usually doesn't exist, so a stale miss can only let staff score a preview
// house in free play for up to a minute.
const frozenIds = new Map<number, string[]>();
const previewMissUntil = new Map<number, number>();
const CACHE_MAX = 64;
export const PREVIEW_MISS_TTL_MS = 60_000;

export function __resetGuardCacheForTests(): void {
  frozenIds.clear();
  previewMissUntil.clear();
}

/** Record a frozen DailySet row (called by freezeDailySet). */
export function rememberFrozenSet(dailyNumber: number, listingIds: string[]): void {
  if (frozenIds.size >= CACHE_MAX && !frozenIds.has(dailyNumber)) frozenIds.clear();
  frozenIds.set(dailyNumber, listingIds);
  previewMissUntil.delete(dailyNumber);
}

function knownMissing(n: number, nowMs: number): boolean {
  const until = previewMissUntil.get(n);
  return until !== undefined && nowMs < until;
}

export interface GuardedSet {
  dailyNumber: number;
  listingIds: string[];
}

/** The guarded sets that are frozen right now, or null when guards are inactive for `viewer`. */
export async function guardedSets(
  db: Pick<PrismaClient, "dailySet">,
  nowMs: number = Date.now(),
  env: Env = process.env,
  viewer: GuardViewer = PUBLIC_VIEWER,
): Promise<GuardedSet[] | null> {
  const nums = guardedDailyNumbers(nowMs, env, viewer);
  if (nums.length === 0) return null;
  const missing = nums.filter((n) => !frozenIds.has(n) && !knownMissing(n, nowMs));
  if (missing.length > 0) {
    const rows = await db.dailySet.findMany({
      where: { dailyNumber: { in: missing } },
      select: { dailyNumber: true, listingIds: true },
    });
    for (const r of rows) rememberFrozenSet(r.dailyNumber, r.listingIds);
    if (previewMissUntil.size >= CACHE_MAX) previewMissUntil.clear();
    for (const n of missing) {
      if (n >= DAILY_PREVIEW_OFFSET && !frozenIds.has(n)) previewMissUntil.set(n, nowMs + PREVIEW_MISS_TTL_MS);
    }
  }
  return nums
    .filter((n) => frozenIds.has(n))
    .map((n) => ({ dailyNumber: n, listingIds: frozenIds.get(n)! }));
}

/** Every guarded listing id, or null when guards are inactive. */
export async function guardedListingIds(
  db: Pick<PrismaClient, "dailySet">,
  nowMs: number = Date.now(),
  env: Env = process.env,
  viewer: GuardViewer = PUBLIC_VIEWER,
): Promise<Set<string> | null> {
  const sets = await guardedSets(db, nowMs, env, viewer);
  if (sets === null) return null;
  return new Set(sets.flatMap((s) => s.listingIds));
}

/**
 * For a signed-in user saving homes: which of `listingIds` are in a guarded
 * set, mapped to the snapshot answer if the user's attempt has already
 * revealed that house, or null if it hasn't (store the save with no score).
 * Listings outside every guarded set are absent from the map. Returns null
 * (no queries) while guards are inactive.
 */
export async function revealedDailyAnswers(
  db: Pick<PrismaClient, "dailySet" | "game" | "round">,
  userId: string,
  listingIds: string[],
  nowMs: number = Date.now(),
  env: Env = process.env,
  viewer: GuardViewer = PUBLIC_VIEWER,
): Promise<Map<string, number | null> | null> {
  const sets = await guardedSets(db, nowMs, env, viewer);
  if (sets === null) return null;
  const out = new Map<string, number | null>();
  for (const s of sets) {
    const wanted = listingIds.filter((id) => s.listingIds.includes(id));
    if (wanted.length === 0) continue;
    for (const id of wanted) if (!out.has(id)) out.set(id, null);
    const attempt = await db.game.findUnique({
      where: { dailyNumber_playerKey: { dailyNumber: s.dailyNumber, playerKey: `u:${userId}` } },
      select: { id: true },
    });
    if (!attempt) continue;
    const rounds = await db.round.findMany({
      where: { gameId: attempt.id, listingId: { in: wanted } },
      select: { roundNumber: true, listingId: true },
    });
    if (rounds.length === 0) continue;
    const snap = await db.dailySet.findUnique({
      where: { dailyNumber: s.dailyNumber },
      select: { answers: true },
    });
    for (const r of rounds) {
      const a = snap?.answers[r.roundNumber - 1];
      if (typeof a === "number" && a > 0) out.set(r.listingId, a);
    }
  }
  return out;
}
