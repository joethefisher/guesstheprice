/**
 * Server streak credit (spec daily-7 §3 "Completion", §4.4) and the D1
 * review item 6 fix: a day credited out of order never rewinds the streak.
 */
import { describe, it, expect } from "vitest";
import {
  applyDailyResult, creditDailyResult, dateETForDailyNumber, etMidnightUtcMs, getDailyNumber,
  nextDayET, dateETAt, type DailyProgress, type DayScore,
} from "../service";

type P = DailyProgress<unknown>;
const prog = (over: Partial<P> = {}): P => ({
  lastPlayedDateET: null,
  lastResult: null,
  currentStreak: 0,
  bestStreak: 0,
  played: 0,
  history: Array(35).fill(null),
  distribution: { "90+": 0, "80": 0, "70": 0, "60": 0, "50": 0, "<50": 0 },
  ...over,
});
const res = (dateET: string, accuracy: number, streakBefore?: { lastPlayedDateET: string | null; currentStreak: number }) =>
  ({ v: 2, dailyNumber: getDailyNumber(dateET), dateET, accuracy, bucket: accuracy >= 90 ? "90+" : "70", ...(streakBefore ? { streakBefore } : {}) }) as unknown & DayScore;

/** What the server does: stamp streakBefore, then credit. */
function serverCredit(p: P, dateET: string, accuracy: number) {
  return creditDailyResult(p, res(dateET, accuracy, { lastPlayedDateET: p.lastPlayedDateET, currentStreak: p.currentStreak }), dateET);
}

describe("creditDailyResult: in order = applyDailyResult", () => {
  it("matches applyDailyResult whenever the day is not earlier than lastPlayedDateET", () => {
    const lasts = [null, "2026-12-06", "2026-12-07", "2026-11-30"];
    for (const lp of lasts) {
      for (const streak of [0, 1, 6]) {
        const p = prog({ lastPlayedDateET: lp, currentStreak: streak, bestStreak: streak + 2, played: 9 });
        const r = res("2026-12-07", 81);
        expect(creditDailyResult(p, r, "2026-12-07")).toEqual(applyDailyResult(p, r, "2026-12-07"));
      }
    }
  });

  it("cutover continuity: a legacy v1 lastResult from yesterday continues the streak", () => {
    const p = prog({ lastPlayedDateET: "2026-12-06", currentStreak: 6, bestStreak: 6, played: 41, lastResult: { accuracy: 90, dailyNumber: 211 } });
    const out = creditDailyResult(p, res("2026-12-07", 75), "2026-12-07");
    expect(out).toMatchObject({ outcome: "continued", progress: { currentStreak: 7, bestStreak: 7, played: 42, lastPlayedDateET: "2026-12-07" } });
  });

  it("first play, gap reset, and same-day no-op", () => {
    expect(creditDailyResult(prog(), res("2026-12-07", 70), "2026-12-07").outcome).toBe("first_play");
    const gap = creditDailyResult(prog({ lastPlayedDateET: "2026-12-01", currentStreak: 9, bestStreak: 9 }), res("2026-12-07", 70), "2026-12-07");
    expect(gap).toMatchObject({ outcome: "gap_reset", progress: { currentStreak: 1, bestStreak: 9 } });
    const same = prog({ lastPlayedDateET: "2026-12-07", currentStreak: 3, played: 4 });
    expect(creditDailyResult(same, res("2026-12-07", 70), "2026-12-07")).toEqual({ progress: same, applied: false, outcome: "already_played" });
  });
});

describe("creditDailyResult: out of order (D1 review item 6)", () => {
  it("D-1, then D+1 (looks like a gap), then late D: streak rebuilt to the in-order value, nothing rewound", () => {
    let p = prog({ lastPlayedDateET: "2026-12-05", currentStreak: 2, bestStreak: 2, played: 2 });
    p = serverCredit(p, "2026-12-06", 80).progress; // D-1: streak 3
    expect(p.currentStreak).toBe(3);
    const dPlus1 = serverCredit(p, "2026-12-08", 90);
    expect(dPlus1).toMatchObject({ outcome: "gap_reset", progress: { currentStreak: 1, lastPlayedDateET: "2026-12-08" } });
    const late = serverCredit(dPlus1.progress, "2026-12-07", 70);
    expect(late.outcome).toBe("late_credit");
    expect(late.progress).toMatchObject({ currentStreak: 5, bestStreak: 5, played: 5, lastPlayedDateET: "2026-12-08" });
    expect(late.progress.lastResult).toBe(dPlus1.progress.lastResult); // newest result kept

    // Same as crediting in calendar order:
    let inOrder = prog({ lastPlayedDateET: "2026-12-05", currentStreak: 2, bestStreak: 2, played: 2 });
    for (const [d, a] of [["2026-12-06", 80], ["2026-12-07", 70], ["2026-12-08", 90]] as const) inOrder = serverCredit(inOrder, d, a).progress;
    expect([late.progress.currentStreak, late.progress.bestStreak, late.progress.played]).toEqual([inOrder.currentStreak, inOrder.bestStreak, inOrder.played]);
    expect(late.progress.distribution).toEqual(inOrder.distribution);
    expect(late.progress.history.slice(-3)).toEqual(inOrder.history.slice(-3));
  });

  it("never rewinds lastPlayedDateET or the streak even without a streakBefore snapshot", () => {
    const p = prog({ lastPlayedDateET: "2026-12-08", currentStreak: 7, bestStreak: 7, played: 20, lastResult: { accuracy: 90, dailyNumber: 213 }, history: [...Array(34).fill(50), 90] });
    const out = creditDailyResult(p, res("2026-12-07", 70), "2026-12-07");
    expect(out.outcome).toBe("late_credit");
    expect(out.progress).toMatchObject({ lastPlayedDateET: "2026-12-08", currentStreak: 7, bestStreak: 7, played: 21 });
    expect(out.progress.history).toHaveLength(35);
    expect(out.progress.history.slice(-2)).toEqual([70, 90]); // the late day sits before the newest
    expect(out.progress.distribution["70"]).toBe(1);
    // The legacy math would have done this (the bug):
    const legacy = applyDailyResult(p, res("2026-12-07", 70), "2026-12-07");
    expect(legacy.progress).toMatchObject({ currentStreak: 1, lastPlayedDateET: "2026-12-07" });
  });

  it("ignores a malformed or mismatched snapshot (no rebuild, no rewind)", () => {
    for (const streakBefore of [{ lastPlayedDateET: "bad", currentStreak: 2 }, { lastPlayedDateET: null, currentStreak: -1 }, { lastPlayedDateET: "2026-12-09", currentStreak: 3 }]) {
      const p = prog({ lastPlayedDateET: "2026-12-08", currentStreak: 1, bestStreak: 4, lastResult: { v: 2, dateET: "2026-12-08", streakBefore } });
      expect(creditDailyResult(p, res("2026-12-07", 70), "2026-12-07").progress).toMatchObject({ currentStreak: 1, bestStreak: 4, lastPlayedDateET: "2026-12-08" });
    }
    const otherDay = prog({ lastPlayedDateET: "2026-12-08", currentStreak: 1, bestStreak: 4, lastResult: { v: 2, dateET: "2026-12-01", streakBefore: { lastPlayedDateET: "2026-12-06", currentStreak: 3 } } });
    expect(creditDailyResult(otherDay, res("2026-12-07", 70), "2026-12-07").progress.currentStreak).toBe(1);
  });

  it("a late day that doesn't bridge (gap before it) still never lowers anything", () => {
    let p = prog({ lastPlayedDateET: "2026-12-03", currentStreak: 4, bestStreak: 4, played: 4 });
    p = serverCredit(p, "2026-12-08", 90).progress; // gap → 1
    const late = serverCredit(p, "2026-12-07", 70);
    // D-1 (12-06) wasn't played: D = 1, D+1 = 2
    expect(late.progress).toMatchObject({ currentStreak: 2, bestStreak: 4, lastPlayedDateET: "2026-12-08" });
  });
});

describe("ET date helpers", () => {
  it("dateETForDailyNumber is the inverse of getDailyNumber", () => {
    for (const n of [1, 2, 204, 212, 365, 1000]) expect(getDailyNumber(dateETForDailyNumber(n))).toBe(n);
    expect(dateETForDailyNumber(204)).toBe("2026-11-29");
  });

  it("etMidnightUtcMs handles EST, EDT and both DST switch days", () => {
    expect(new Date(etMidnightUtcMs("2026-12-07")).toISOString()).toBe("2026-12-07T05:00:00.000Z");
    expect(new Date(etMidnightUtcMs("2026-07-04")).toISOString()).toBe("2026-07-04T04:00:00.000Z");
    expect(new Date(etMidnightUtcMs("2026-03-08")).toISOString()).toBe("2026-03-08T05:00:00.000Z"); // spring forward day
    expect(new Date(etMidnightUtcMs("2026-11-01")).toISOString()).toBe("2026-11-01T04:00:00.000Z"); // fall back day
    expect(dateETAt(etMidnightUtcMs("2026-12-07"))).toBe("2026-12-07");
    expect(dateETAt(etMidnightUtcMs("2026-12-07") - 1)).toBe("2026-12-06");
  });

  it("nextDayET crosses months and years", () => {
    expect(nextDayET("2026-12-31")).toBe("2027-01-01");
    expect(nextDayET("2028-02-28")).toBe("2028-02-29");
    expect(() => nextDayET("12/07/2026")).toThrow(TypeError);
  });
});
