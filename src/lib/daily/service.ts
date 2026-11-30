/**
 * Daily service — ET date math, localStorage schema, streak logic.
 *
 * All persistence lives under STORAGE_KEY ("pricetag.daily.v1") so it
 * cannot collide with any existing host keys.
 */

export const STORAGE_KEY = "pricetag.daily.v1";

// Day 1 of the daily game.
const LAUNCH_DATE_ET = "2026-05-10";
const MILESTONE_THRESHOLDS = [7, 30, 50, 100, 365] as const;

// ─── Types ────────────────────────────────────────────────────────────────────

export type AccuracyBucket = "90+" | "80" | "70" | "60" | "50" | "<50";

export interface DailyResult {
  listingId: string;
  guess: number;
  actual: number;
  accuracy: number;   // 0–100
  pctOff: number;     // 0–1
  bucket: AccuracyBucket;
  submittedAt: number;
  dailyNumber: number;
  streetAddress: string;
  city: string;
  state: string;
  photoUrl: string;
  /** Exact lat/lng, only set after the guess was submitted. */
  exact?: { lat: number; lng: number } | null;
}

/**
 * The streak/stats fields shared by localStorage (`DailyStorage`) and the
 * server row (`UserDailyProgress`). `R` is the stored `lastResult` shape:
 * `DailyResult` (v1, single house) today; v2 (seven houses) adds `v: 2`.
 */
export interface DailyProgress<R = unknown> {
  lastPlayedDateET: string | null;
  lastResult: R | null;
  currentStreak: number;
  bestStreak: number;
  played: number;
  history: (number | null)[];           // last 35 days oldest→newest; null = missed
  distribution: Record<AccuracyBucket, number>;
}

export interface DailyStorage extends DailyProgress<DailyResult> {
  version: 1;
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

/** Returns YYYY-MM-DD in America/New_York. */
export function getTodayET(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Returns the previous day in ET as YYYY-MM-DD. */
export function getYesterdayET(): string {
  return previousDayET(getTodayET());
}

/** The calendar day before `dateET` (YYYY-MM-DD). Pure; throws on a malformed date. */
export function previousDayET(dateET: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateET)) {
    throw new TypeError(`previousDayET: expected YYYY-MM-DD, got ${JSON.stringify(dateET)}`);
  }
  const d = new Date(dateET + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** YYYY-MM-DD in America/New_York at instant `ms`. Pure (no clock read). */
export function dateETAt(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/** The calendar day after `dateET` (YYYY-MM-DD). Pure; throws on a malformed date. */
export function nextDayET(dateET: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateET)) {
    throw new TypeError(`nextDayET: expected YYYY-MM-DD, got ${JSON.stringify(dateET)}`);
  }
  const d = new Date(dateET + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Inverse of `getDailyNumber`: the ET date of daily #n (n >= 1). */
export function dateETForDailyNumber(n: number): string {
  const d = new Date(LAUNCH_DATE_ET + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + (n - 1));
  return d.toISOString().slice(0, 10);
}

/**
 * The UTC instant (ms) of 00:00 America/New_York on `dateET`. ET midnight
 * is never inside a DST jump (those happen at 02:00), so it is unique: it
 * is 04:00Z (EDT) or 05:00Z (EST).
 */
export function etMidnightUtcMs(dateET: string): number {
  const base = Date.parse(dateET + "T00:00:00Z");
  for (const offsetH of [4, 5]) {
    const candidate = base + offsetH * 3_600_000;
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date(candidate));
    const get = (t: string) => parts.find((p) => p.type === t)?.value;
    if (
      `${get("year")}-${get("month")}-${get("day")}` === dateET &&
      get("hour") === "00" &&
      get("minute") === "00"
    ) {
      return candidate;
    }
  }
  throw new Error(`etMidnightUtcMs: no ET midnight found for ${dateET}`);
}

/** Days since launch, 1-indexed. */
export function getDailyNumber(dateET?: string): number {
  const target = dateET ?? getTodayET();
  const launch = new Date(LAUNCH_DATE_ET + "T00:00:00Z");
  const current = new Date(target + "T00:00:00Z");
  const diffDays = Math.round((current.getTime() - launch.getTime()) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

/** Seconds until next midnight ET. */
export function secondsUntilMidnightET(): number {
  const now = new Date();
  const etMidnight = new Date(
    new Date(getTodayET() + "T00:00:00Z").getTime() + 86_400_000
  );
  // Adjust for ET offset
  const etNow = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const todayMidnight = new Date(etNow);
  todayMidnight.setHours(24, 0, 0, 0);
  const localOffsetMs = todayMidnight.getTime() - now.getTime();
  return Math.max(0, Math.floor(localOffsetMs / 1000));
}

/** Formats seconds as HH:MM:SS. */
export function formatCountdown(totalSeconds: number): { h: string; m: string; s: string } {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => String(Math.max(0, n)).padStart(2, "0");
  return { h: pad(h), m: pad(m), s: pad(s) };
}

// ─── localStorage helpers ─────────────────────────────────────────────────────

function defaultStorage(): DailyStorage {
  return {
    version: 1,
    lastPlayedDateET: null,
    lastResult: null,
    currentStreak: 0,
    bestStreak: 0,
    played: 0,
    history: Array(35).fill(null),
    distribution: { "90+": 0, "80": 0, "70": 0, "60": 0, "50": 0, "<50": 0 },
  };
}

export function loadStorage(): DailyStorage {
  if (typeof window === "undefined") return defaultStorage();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultStorage();
    const parsed = JSON.parse(raw) as DailyStorage;
    if (parsed.version !== 1) return defaultStorage();
    // Ensure distribution has all buckets
    const def = defaultStorage();
    return {
      ...def,
      ...parsed,
      distribution: { ...def.distribution, ...parsed.distribution },
    };
  } catch {
    return defaultStorage();
  }
}

export function saveStorage(data: DailyStorage): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // storage full or disabled
  }
}

// ─── Bucket math ──────────────────────────────────────────────────────────────

export function accuracyToBucket(accuracy: number): AccuracyBucket {
  if (accuracy >= 90) return "90+";
  if (accuracy >= 80) return "80";
  if (accuracy >= 70) return "70";
  if (accuracy >= 60) return "60";
  if (accuracy >= 50) return "50";
  return "<50";
}

// ─── State logic ──────────────────────────────────────────────────────────────

export type DailyEntryState =
  | { type: "locked" }
  | { type: "intro"; streakBroken: boolean };

/**
 * Determines whether the player has already played today and whether
 * their streak was broken by missing yesterday.
 */
export function getDailyEntryState(storage: DailyStorage): DailyEntryState {
  const todayET = getTodayET();
  if (storage.lastPlayedDateET === todayET) {
    return { type: "locked" };
  }
  const yesterdayET = getYesterdayET();
  const streakBroken =
    storage.currentStreak > 0 &&
    storage.lastPlayedDateET !== null &&
    storage.lastPlayedDateET !== yesterdayET;
  return { type: "intro", streakBroken };
}

/**
 * Checks if a milestone was just crossed given old and new streak values.
 */
export function checkMilestone(
  oldStreak: number,
  newStreak: number
): (typeof MILESTONE_THRESHOLDS)[number] | null {
  for (const threshold of MILESTONE_THRESHOLDS) {
    if (oldStreak < threshold && newStreak >= threshold) return threshold;
  }
  return null;
}

/** What a day's result contributes to the stats: 0–100 accuracy and its bucket. */
export interface DayScore {
  accuracy: number;
  bucket: AccuracyBucket;
}

export type ApplyOutcome =
  | "first_play"     // never played before: streak = currentStreak + 1
  | "continued"      // last played yesterday: streak + 1
  | "gap_reset"      // missed a day (or any other date): streak = 1
  | "already_played"; // last played today: no-op, nothing is counted twice

/**
 * Pure streak/stats update for one completed day. Shared by the client
 * (`recordResult`, localStorage) and, from D2, the server (UserDailyProgress
 * in the completion transaction), so both compute streaks identically.
 *
 * The math is exactly the legacy `recordResult` math. The one addition is
 * the same-day guard: replaying a day that is already recorded returns the
 * input unchanged (`applied: false`) instead of counting it twice. The
 * daily page never reaches that case (it routes to "locked" when
 * lastPlayedDateET === today), so client behaviour is unchanged.
 *
 * Streak unit is "ET days", so it carries straight across the 1 → 7 house
 * cutover (spec §4.4). `todayET` is passed in (no clock reads) so the server
 * can credit an attempt to the attempt's day.
 */
export function applyDailyResult<P extends DailyProgress>(
  progress: P,
  result: NonNullable<P["lastResult"]> & DayScore,
  todayET: string,
): { progress: P; applied: boolean; outcome: ApplyOutcome } {
  if (progress.lastPlayedDateET === todayET) {
    return { progress, applied: false, outcome: "already_played" };
  }
  const yesterdayET = previousDayET(todayET);

  // Compute new streak
  const firstPlay = progress.lastPlayedDateET === null;
  const streakContinues = firstPlay || progress.lastPlayedDateET === yesterdayET;
  const newStreak = streakContinues ? progress.currentStreak + 1 : 1;
  const newBest = Math.max(progress.bestStreak, newStreak);

  // Append to 35-day history (shift oldest off front)
  const newHistory = [...progress.history.slice(1), result.accuracy];

  // Update distribution (spread keeps any extra keys a legacy row carries)
  const newDist = { ...progress.distribution };
  newDist[result.bucket] = (newDist[result.bucket] ?? 0) + 1;

  const updated: P = {
    ...progress,
    lastPlayedDateET: todayET,
    lastResult: result,
    currentStreak: newStreak,
    bestStreak: newBest,
    played: progress.played + 1,
    history: newHistory,
    distribution: newDist,
  };

  return {
    progress: updated,
    applied: true,
    outcome: firstPlay ? "first_play" : streakContinues ? "continued" : "gap_reset",
  };
}

/** Streak state just before a server credit; stored on the v2 lastResult. */
export interface StreakSnapshot {
  lastPlayedDateET: string | null;
  currentStreak: number;
}

export type CreditOutcome = ApplyOutcome | "late_credit";

/**
 * Server-side streak credit for one completed day (spec §3 "Completion",
 * §4.4). In-order days go through `applyDailyResult` unchanged.
 *
 * Out of order (`dayET` earlier than `lastPlayedDateET`): an attempt for day
 * D finished inside the 15-minute grace after a later day was already
 * credited. The legacy math would set the streak to 1 and rewind
 * `lastPlayedDateET` to D (D1 review item 6). Instead the play is counted
 * (played, distribution, history slot just before the newest entry) and
 * `lastPlayedDateET` / `lastResult` never move backwards. The streak is
 * rebuilt in calendar order when the newest result carries the
 * `streakBefore` snapshot the server writes (so D-1, D+1, then late D gives
 * the same streak as D-1, D, D+1); without a snapshot it is left as is.
 *
 * `applyDailyResult` itself is untouched, so the client (`recordResult`)
 * stays identical to the legacy implementation.
 */
export function creditDailyResult<P extends DailyProgress>(
  progress: P,
  result: NonNullable<P["lastResult"]> & DayScore,
  dayET: string,
): { progress: P; applied: boolean; outcome: CreditOutcome } {
  const last = progress.lastPlayedDateET;
  if (last === null || dayET >= last) return applyDailyResult(progress, result, dayET);

  const history =
    progress.history.length > 0
      ? [...progress.history.slice(1, -1), result.accuracy, progress.history[progress.history.length - 1]]
      : [result.accuracy];
  const distribution = { ...progress.distribution };
  distribution[result.bucket] = (distribution[result.bucket] ?? 0) + 1;

  let currentStreak = progress.currentStreak;
  let bestStreak = progress.bestStreak;
  const snap = streakBeforeOf(progress.lastResult, last);
  if (snap && (snap.lastPlayedDateET === null || snap.lastPlayedDateET < dayET)) {
    const atDay =
      snap.lastPlayedDateET === null || snap.lastPlayedDateET === previousDayET(dayET)
        ? snap.currentStreak + 1
        : 1;
    const atLast = previousDayET(last) === dayET ? atDay + 1 : 1;
    currentStreak = atLast;
    bestStreak = Math.max(bestStreak, atDay, atLast);
  }

  return {
    progress: {
      ...progress,
      currentStreak,
      bestStreak,
      played: progress.played + 1,
      history,
      distribution,
    },
    applied: true,
    outcome: "late_credit",
  };
}

/** The `streakBefore` snapshot of a v2 lastResult credited on `lastDayET`, if valid. */
function streakBeforeOf(lastResult: unknown, lastDayET: string): StreakSnapshot | null {
  if (dailyResultVersion(lastResult) !== 2) return null;
  const r = lastResult as { dateET?: unknown; streakBefore?: unknown };
  if (r.dateET !== lastDayET) return null;
  const s = r.streakBefore as Partial<StreakSnapshot> | undefined;
  if (!s || typeof s !== "object") return null;
  const lp = s.lastPlayedDateET;
  const cs = s.currentStreak;
  if (!(lp === null || (typeof lp === "string" && /^\d{4}-\d{2}-\d{2}$/.test(lp)))) return null;
  if (typeof cs !== "number" || !Number.isInteger(cs) || cs < 0) return null;
  return { lastPlayedDateET: lp, currentStreak: cs };
}

/**
 * Persists a daily result to localStorage and returns updated storage.
 */
export function recordResult(
  storage: DailyStorage,
  result: DailyResult
): DailyStorage {
  const { progress: updated } = applyDailyResult(storage, result, getTodayET());
  saveStorage(updated);
  return updated;
}

const ACCURACY_BUCKETS: readonly AccuracyBucket[] = ["90+", "80", "70", "60", "50", "<50"];

/** Minimal structural view of a `UserDailyProgress` row (JSON columns untyped). */
export interface DailyProgressRow {
  lastPlayedDateET: string | null;
  lastResult: unknown;
  currentStreak: number;
  bestStreak: number;
  played: number;
  history: unknown;
  distribution: unknown;
}

/** Length of the `history` window (spec §4.4: 35 × accuracy, oldest→newest). */
export const HISTORY_DAYS = 35;

/**
 * Reads a persisted progress row into `DailyProgress`, tolerating legacy or
 * partial JSON: missing buckets become 0, extra numeric buckets are kept,
 * non-numeric history entries become null, and history is normalised to
 * exactly `HISTORY_DAYS` entries (left-padded with null = "missed" when
 * shorter, e.g. the DB default `[]`; only the newest 35 kept when longer;
 * a non-array history becomes 35 nulls). `lastResult` passes through
 * untouched (readers branch on its version). Pure; not wired into any
 * route in D1.
 */
export function progressFromRow(row: DailyProgressRow): DailyProgress<unknown> {
  const entries = Array.isArray(row.history)
    ? row.history
        .slice(-HISTORY_DAYS)
        .map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null))
    : [];
  const history: (number | null)[] = [
    ...Array<null>(HISTORY_DAYS - entries.length).fill(null),
    ...entries,
  ];

  const distribution = Object.fromEntries(ACCURACY_BUCKETS.map((b) => [b, 0])) as Record<
    AccuracyBucket,
    number
  >;
  if (row.distribution && typeof row.distribution === "object" && !Array.isArray(row.distribution)) {
    for (const [k, v] of Object.entries(row.distribution as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        (distribution as Record<string, number>)[k] = v;
      }
    }
  }

  return {
    lastPlayedDateET: row.lastPlayedDateET,
    lastResult: row.lastResult ?? null,
    currentStreak: row.currentStreak,
    bestStreak: row.bestStreak,
    played: row.played,
    history,
    distribution,
  };
}

/**
 * Version of a stored `lastResult`: 1 = legacy single-house `DailyResult`
 * (no `v` field), 2 = seven-house (`v: 2`), null = absent or unrecognised.
 */
export function dailyResultVersion(lastResult: unknown): 1 | 2 | null {
  if (!lastResult || typeof lastResult !== "object" || Array.isArray(lastResult)) return null;
  const r = lastResult as Record<string, unknown>;
  if (r.v === 2) return 2;
  if (r.v === undefined && typeof r.accuracy === "number" && typeof r.dailyNumber === "number") {
    return 1;
  }
  return null;
}

/**
 * Returns the emoji for a given accuracy bucket — used in share text.
 */
export function bucketEmoji(bucket: AccuracyBucket): string {
  switch (bucket) {
    case "90+": return "🟩";
    case "80": return "🟧";
    case "70": return "🟨";
    case "60": return "⬛";
    default: return "⬜";
  }
}

/** Payload encoded into a shareable URL. */
export interface SharePayload {
  n: number;               // dailyNumber
  a: number;               // accuracy
  s: number;               // streak
  h: (number | null)[];    // last 7 history values
  c: string;               // city
  t: string;               // state (2-letter)
  d: string;               // dateET (YYYY-MM-DD)
}

export function buildShareUrl(payload: SharePayload): string {
  const encoded = btoa(encodeURIComponent(JSON.stringify(payload)));
  return `${window.location.origin}/daily/share?v=${encoded}`;
}

export function parseSharePayload(v: string): SharePayload | null {
  try {
    return JSON.parse(decodeURIComponent(atob(v))) as SharePayload;
  } catch {
    return null;
  }
}

export function parseSharePayloadServer(v: string): SharePayload | null {
  try {
    return JSON.parse(decodeURIComponent(Buffer.from(v, "base64").toString("utf-8"))) as SharePayload;
  } catch {
    return null;
  }
}

/**
 * Builds the shareable text block.
 */
export function buildShareText(
  dailyNumber: number,
  accuracy: number,
  bucket: AccuracyBucket,
  streak: number,
  history: (number | null)[],
  shareUrl?: string
): string {
  const recent = history.slice(-7).filter((v) => v !== null) as number[];
  const emojiRow = recent.map((v) => bucketEmoji(accuracyToBucket(v))).join("");
  const lines = [
    `Pricetag #${dailyNumber} — ${accuracy}%`,
    emojiRow,
    `🔥${streak} · guesstheprice.ai`,
  ];
  if (shareUrl) lines.push(shareUrl);
  return lines.join("\n");
}

/**
 * Milestone copy for each threshold.
 */
export function milestoneHeadline(threshold: number): string {
  switch (threshold) {
    case 7:   return "One full week.";
    case 30:  return "A month of perfect form.";
    case 50:  return "Halfway to a hundred.";
    case 100: return "A century. Take a bow.";
    case 365: return "A full year. Absurd.";
    default:  return `${threshold} days straight.`;
  }
}

/**
 * Simple non-cryptographic hash for deterministic daily listing selection.
 * djb2 variant.
 */
export function hashDateString(dateStr: string): number {
  let hash = 5381;
  for (let i = 0; i < dateStr.length; i++) {
    hash = ((hash << 5) + hash) ^ dateStr.charCodeAt(i);
    hash = hash >>> 0; // keep unsigned 32-bit
  }
  return hash;
}
