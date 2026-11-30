import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  accuracyToBucket,
  applyDailyResult,
  dailyResultVersion,
  getTodayET,
  HISTORY_DAYS,
  previousDayET,
  progressFromRow,
  recordResult,
  type AccuracyBucket,
  type DailyResult,
  type DailyStorage,
} from "@/lib/daily/service";

// Spec daily-7-and-distribution §4.4: streaks, history and stats stay valid
// across the 1 → 7 house change, and server + client share one pure update.

const TODAY = "2026-05-21";
const YESTERDAY = "2026-05-20";
const EMPTY_DIST: Record<AccuracyBucket, number> = { "90+": 0, "80": 0, "70": 0, "60": 0, "50": 0, "<50": 0 };

function storage(over: Partial<DailyStorage> = {}): DailyStorage {
  return {
    version: 1,
    lastPlayedDateET: null,
    lastResult: null,
    currentStreak: 0,
    bestStreak: 0,
    played: 0,
    history: Array(35).fill(null),
    distribution: { ...EMPTY_DIST },
    ...over,
  };
}

function result(accuracy: number, over: Partial<DailyResult> = {}): DailyResult {
  return {
    listingId: "lst1",
    guess: 500_000,
    actual: 550_000,
    accuracy,
    pctOff: (100 - accuracy) / 100,
    bucket: accuracyToBucket(accuracy),
    submittedAt: 1_779_375_600_000,
    dailyNumber: 12,
    streetAddress: "1 Test Ln",
    city: "X",
    state: "NY",
    photoUrl: "",
    ...over,
  };
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object") {
    Object.values(o as object).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
}

describe("previousDayET", () => {
  it.each([
    ["2026-05-21", "2026-05-20"],
    ["2026-03-01", "2026-02-28"],
    ["2028-03-01", "2028-02-29"], // leap year
    ["2027-01-01", "2026-12-31"], // year boundary
    ["2026-03-09", "2026-03-08"], // day after US DST start
    ["2026-11-02", "2026-11-01"], // day after US DST end
  ])("%s → %s", (d, prev) => {
    expect(previousDayET(d)).toBe(prev);
  });

  it("throws on a malformed date instead of guessing", () => {
    expect(() => previousDayET("5/21/2026")).toThrow(TypeError);
    expect(() => previousDayET("")).toThrow(TypeError);
  });
});

describe("applyDailyResult (§4.4)", () => {
  it("first play: streak 1, played 1, history and distribution updated", () => {
    const before = deepFreeze(storage());
    const out = applyDailyResult(before, result(84), TODAY);
    expect(out.applied).toBe(true);
    expect(out.outcome).toBe("first_play");
    expect(out.progress).toMatchObject({
      lastPlayedDateET: TODAY,
      currentStreak: 1,
      bestStreak: 1,
      played: 1,
    });
    expect(out.progress.history).toHaveLength(35);
    expect(out.progress.history.at(-1)).toBe(84);
    expect(out.progress.distribution).toEqual({ ...EMPTY_DIST, "80": 1 });
    expect(out.progress.lastResult?.accuracy).toBe(84);
    expect(before.played).toBe(0); // input untouched (frozen; no throw = no mutation)
  });

  it("played yesterday: streak continues, best follows", () => {
    const out = applyDailyResult(
      storage({ lastPlayedDateET: YESTERDAY, currentStreak: 4, bestStreak: 4, played: 9 }),
      result(91),
      TODAY,
    );
    expect(out.outcome).toBe("continued");
    expect(out.progress).toMatchObject({ currentStreak: 5, bestStreak: 5, played: 10 });
  });

  it("gap day: streak resets to 1, best is preserved, played still counts", () => {
    const out = applyDailyResult(
      storage({ lastPlayedDateET: "2026-05-19", currentStreak: 7, bestStreak: 10, played: 30 }),
      result(40),
      TODAY,
    );
    expect(out.applied).toBe(true);
    expect(out.outcome).toBe("gap_reset");
    expect(out.progress).toMatchObject({
      lastPlayedDateET: TODAY,
      currentStreak: 1,
      bestStreak: 10,
      played: 31,
    });
    expect(out.progress.distribution["<50"]).toBe(1);
  });

  it("gap across a month boundary uses calendar days, not 24h windows", () => {
    const cont = applyDailyResult(storage({ lastPlayedDateET: "2026-02-28", currentStreak: 2, bestStreak: 2 }), result(70), "2026-03-01");
    expect(cont.outcome).toBe("continued");
    expect(cont.progress.currentStreak).toBe(3);
    const gap = applyDailyResult(storage({ lastPlayedDateET: "2026-02-27", currentStreak: 2, bestStreak: 2 }), result(70), "2026-03-01");
    expect(gap.outcome).toBe("gap_reset");
  });

  it("same-day replay is a no-op: nothing counted twice, streak untouched", () => {
    const before = deepFreeze(
      storage({ lastPlayedDateET: TODAY, currentStreak: 6, bestStreak: 8, played: 20, lastResult: result(95) }),
    );
    const out = applyDailyResult(before, result(12), TODAY);
    expect(out.applied).toBe(false);
    expect(out.outcome).toBe("already_played");
    expect(out.progress).toBe(before); // same reference, unchanged
    expect(out.progress.played).toBe(20);
    expect(out.progress.currentStreak).toBe(6);
    expect(out.progress.lastResult?.accuracy).toBe(95);
  });

  it("is pure: same input, same output; no clock reads", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-01-01T12:00:00Z"));
    const s = storage({ lastPlayedDateET: YESTERDAY, currentStreak: 1, bestStreak: 1 });
    const a = applyDailyResult(s, result(77), TODAY);
    const b = applyDailyResult(s, result(77), TODAY);
    vi.useRealTimers();
    expect(a).toEqual(b);
    expect(a.progress.lastPlayedDateET).toBe(TODAY); // the passed-in day, not the clock's
  });
});

describe("legacy distribution / progress JSON (UserDailyProgress rows)", () => {
  it("a row with partial legacy distribution JSON still reads and updates", () => {
    const row = {
      lastPlayedDateET: YESTERDAY,
      lastResult: result(88), // v1 DailyResult as stored by the client today
      currentStreak: 3,
      bestStreak: 5,
      played: 12,
      history: [...Array(33).fill(null), 70, 88],
      distribution: { "90+": 2, "80": 7, "70": 3 }, // buckets missing
    };
    const progress = progressFromRow(row);
    expect(progress.distribution).toEqual({ "90+": 2, "80": 7, "70": 3, "60": 0, "50": 0, "<50": 0 });
    expect(dailyResultVersion(progress.lastResult)).toBe(1);

    // A v2 (seven-house) lastResult carries its avg accuracy + bucket.
    const v2 = { v: 2 as const, dailyNumber: 210, totalScore: 385, accuracy: 55, bucket: "50" as const };
    const out = applyDailyResult(progress, v2, TODAY);
    expect(out.outcome).toBe("continued");
    expect(out.progress.currentStreak).toBe(4);
    expect(out.progress.distribution).toEqual({ "90+": 2, "80": 7, "70": 3, "60": 0, "50": 1, "<50": 0 });
    expect(out.progress.history).toHaveLength(35);
    expect(out.progress.history.slice(-2)).toEqual([88, 55]);
    expect(dailyResultVersion(out.progress.lastResult)).toBe(2);
  });

  it("applyDailyResult tolerates a missing bucket even without progressFromRow", () => {
    const legacy = storage({ distribution: { "90+": 1 } as Record<AccuracyBucket, number> });
    const out = applyDailyResult(legacy, result(30), TODAY);
    expect(out.progress.distribution).toEqual({ "90+": 1, "<50": 1 });
  });

  it("DB-default row (history [] and the default distribution) reads as 35 missed days", () => {
    const progress = progressFromRow({
      lastPlayedDateET: null,
      lastResult: null,
      currentStreak: 0,
      bestStreak: 0,
      played: 0,
      history: [],
      distribution: { "90+": 0, "80": 0, "70": 0, "60": 0, "50": 0, "<50": 0 },
    });
    expect(progress).toEqual({
      lastPlayedDateET: null,
      lastResult: null,
      currentStreak: 0,
      bestStreak: 0,
      played: 0,
      history: Array(35).fill(null),
      distribution: EMPTY_DIST,
    });
    const out = applyDailyResult(progress, { accuracy: 90, bucket: "90+" as const }, TODAY);
    expect(out.progress).toMatchObject({ currentStreak: 1, played: 1 });
    expect(out.progress.history).toEqual([...Array(34).fill(null), 90]);
  });

  it("history is normalised to exactly 35 entries, oldest→newest (spec §4.4)", () => {
    const base = {
      lastPlayedDateET: YESTERDAY,
      lastResult: null,
      currentStreak: 2,
      bestStreak: 2,
      played: 2,
      distribution: EMPTY_DIST,
    };
    expect(HISTORY_DAYS).toBe(35);

    // Short legacy history: left-padded with null (= missed), newest stays last.
    const short = progressFromRow({ ...base, history: [70, 88] });
    expect(short.history).toHaveLength(35);
    expect(short.history).toEqual([...Array(33).fill(null), 70, 88]);

    // Exactly 35: unchanged.
    const full = Array.from({ length: 35 }, (_, i) => i);
    expect(progressFromRow({ ...base, history: full }).history).toEqual(full);

    // Longer than 35: only the newest 35 are kept.
    const long = Array.from({ length: 40 }, (_, i) => i);
    expect(progressFromRow({ ...base, history: long }).history).toEqual(long.slice(-35));

    // Non-array / missing history: 35 missed days.
    expect(progressFromRow({ ...base, history: "nope" }).history).toEqual(Array(35).fill(null));
    expect(progressFromRow({ ...base, history: undefined }).history).toEqual(Array(35).fill(null));

    // The window stays 35 wide through an update.
    const out = applyDailyResult(short, { accuracy: 61, bucket: "60" as const }, TODAY);
    expect(out.progress.history).toHaveLength(35);
    expect(out.progress.history.slice(-3)).toEqual([70, 88, 61]);
  });

  it("junk JSON is coerced, never thrown on", () => {
    const progress = progressFromRow({
      lastPlayedDateET: "2026-05-01",
      lastResult: "oops",
      currentStreak: 2,
      bestStreak: 2,
      played: 2,
      history: [50, "x", null, Number.NaN, 61],
      distribution: { "90+": "3", "80": 2, extra: 4 },
    });
    expect(progress.history).toEqual([...Array(30).fill(null), 50, null, null, null, 61]);
    expect(progress.distribution).toEqual({ ...EMPTY_DIST, "80": 2, extra: 4 });
    expect(dailyResultVersion(progress.lastResult)).toBeNull();
    expect(progressFromRow({ ...progress, history: "nope", distribution: null }).history).toEqual(
      Array(35).fill(null),
    );
  });

  it("dailyResultVersion branches on v", () => {
    expect(dailyResultVersion(result(80))).toBe(1);
    expect(dailyResultVersion({ v: 2, dailyNumber: 210, totalScore: 512 })).toBe(2);
    expect(dailyResultVersion(null)).toBeNull();
    expect(dailyResultVersion({ v: 3 })).toBeNull();
    expect(dailyResultVersion([])).toBeNull();
  });
});

// ─── No behaviour change: recordResult === the pre-D1 implementation ─────────

/** Verbatim copy of recordResult's math before D1 (minus the saveStorage call). */
function legacyRecordResult(storage: DailyStorage, result: DailyResult): DailyStorage {
  const todayET = getTodayET();
  const d = new Date(getTodayET() + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  const yesterdayET = d.toISOString().slice(0, 10);

  const streakContinues =
    storage.lastPlayedDateET === null ||
    storage.lastPlayedDateET === yesterdayET;
  const newStreak = streakContinues ? storage.currentStreak + 1 : 1;
  const newBest = Math.max(storage.bestStreak, newStreak);
  const newHistory = [...storage.history.slice(1), result.accuracy];
  const newDist = { ...storage.distribution };
  newDist[result.bucket] = (newDist[result.bucket] ?? 0) + 1;
  return {
    ...storage,
    lastPlayedDateET: todayET,
    lastResult: result,
    currentStreak: newStreak,
    bestStreak: newBest,
    played: storage.played + 1,
    history: newHistory,
    distribution: newDist,
  };
}

describe("recordResult matches the legacy implementation on every reachable input", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-21T15:00:00Z")); // 11am ET on 2026-05-21
  });
  afterEach(() => vi.useRealTimers());

  // The daily page only calls recordResult from the intro state, i.e. when
  // lastPlayedDateET !== today. Every such input must produce identical output.
  const lastPlayed = [null, YESTERDAY, "2026-05-19", "2025-12-31", "2026-05-22" /* clock-skew future */];
  const streaks: [number, number][] = [[0, 0], [4, 4], [3, 12], [9, 9]];
  const histories: (number | null)[][] = [
    Array(35).fill(null),
    Array.from({ length: 35 }, (_, i) => (i % 3 === 0 ? null : 40 + i)),
    [], // server-default history
    [77],
  ];
  const dists: Record<AccuracyBucket, number>[] = [
    { ...EMPTY_DIST },
    { "90+": 2, "80": 7 } as Record<AccuracyBucket, number>, // legacy partial
  ];
  const accuracies = [100, 90, 84, 72, 65, 50, 49, 0];

  const cases: [string, DailyStorage, DailyResult][] = [];
  for (const lp of lastPlayed)
    for (const [cur, best] of streaks)
      for (const h of histories)
        for (const dist of dists)
          for (const acc of accuracies)
            cases.push([
              `lp=${lp} streak=${cur}/${best} hist=${h.length} dist=${Object.keys(dist).length} acc=${acc}`,
              storage({ lastPlayedDateET: lp, currentStreak: cur, bestStreak: best, played: 17, history: h, distribution: dist }),
              result(acc),
            ]);

  it(`identical output across ${lastPlayed.length * streaks.length * histories.length * dists.length * accuracies.length} fixtures`, () => {
    expect(cases.length).toBe(1280);
    for (const [name, s, r] of cases) {
      expect(recordResult(s, r), name).toEqual(legacyRecordResult(s, r));
    }
  });

  it("same-day input (unreachable from the page) is now a no-op instead of a double count", () => {
    const s = storage({ lastPlayedDateET: TODAY, currentStreak: 5, bestStreak: 5, played: 9 });
    expect(recordResult(s, result(80))).toEqual(s);
  });
});
