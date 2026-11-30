/**
 * The engine scores with the app's own src/lib/scoring.ts (imported by relative path, spec §5).
 * This test plays 10 rounds through the engine and checks every reveal against BOTH
 * scoreGuess() and hand-computed values, so a drift in either the import or the formula
 * (score = round(100 · (1 − min(1, |g − a| / a)))) fails here.
 */
import { describe, expect, it } from "vitest";
import { Sim, HOUSES } from "../helpers";
import { scoreGuess } from "../../../src/lib/scoring";
import { COUNTDOWN_MS } from "../../src/protocol";

const CASES: { actual: number; guess: number; score: number; tier: string }[] = [
  { actual: 1_000_000, guess: 1_000_000, score: 100, tier: "expert" },
  { actual: 1_000_000, guess: 1_050_000, score: 95, tier: "nailed" },
  { actual: 1_000_000, guess: 1_500_000, score: 50, tier: "off" },
  { actual: 1_000_000, guess: 2_000_000, score: 0, tier: "yikes" },
  { actual: 1_000_000, guess: 500_000, score: 50, tier: "off" },
  { actual: 1_000_000, guess: 3_000_000, score: 0, tier: "yikes" },
  { actual: 1_000_000, guess: 980_000, score: 98, tier: "expert" },
  { actual: 1_000_000, guess: 1_100_000, score: 90, tier: "solid" },
  { actual: 1_000_000, guess: 750_000, score: 75, tier: "ballpark" },
  { actual: 734_219, guess: 700_000, score: 95, tier: "nailed" },
];

describe("scoring parity with src/lib/scoring.ts", () => {
  it("10 engine reveals == scoreGuess() == the formula", () => {
    const sim = new Sim();
    sim.houses = HOUSES.slice(0, 10).map((h, i) => ({ ...h, answer: CASES[i].actual }));
    const a = sim.connect("ca", "u:host", "Avery", { creator: true })!;
    sim.connect("cb", "a:b", "Blake");
    sim.msg("ca", { type: "set_settings", settings: { rounds: 10, timerSec: 30 } });
    sim.msg("ca", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    CASES.forEach((c, i) => {
      const n = i + 1;
      expect(sim.round().answer).toBe(c.actual);
      sim.msg("ca", { type: "guess", n, value: c.guess });
      sim.msg("cb", { type: "guess", n, value: c.actual });
      const r = sim.last("cb", "reveal")!;
      expect(r.n).toBe(n);
      const mine = r.results.find((x) => x.playerId === a)!;
      const ref = scoreGuess(c.guess, c.actual);
      const formula = Math.round(100 * (1 - Math.min(1, Math.abs(c.guess - c.actual) / c.actual)));
      expect(mine.score).toBe(ref.score);
      expect(mine.score).toBe(formula);
      expect(mine.score).toBe(c.score);
      expect(mine.tier).toBe(ref.tier);
      expect(mine.tier).toBe(c.tier);
      expect(mine.errorPct).toBeCloseTo(ref.errorPct, 12);
      sim.msg("ca", { type: "next" });
    });
    expect(sim.s.phase).toBe("final");
    const total = CASES.reduce((t, c) => t + c.score, 0);
    expect(sim.last("ca", "final")!.standings.find((s) => s.playerId === a)!.total).toBe(total);
  });
});
