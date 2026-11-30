import { describe, it, expect } from "vitest";
import { guessDelta, formatMultiple } from "../delta";

describe("guessDelta", () => {
  it("prints a percentage below 100% over", () => {
    expect(guessDelta(1_340_000, 1_000_000)).toBe("34% over");
    expect(guessDelta(735_000, 565_000)).toBe("30% over");
    expect(guessDelta(1_990_000, 1_000_000)).toBe("99% over");
  });

  it("prints a multiple from 100% over up", () => {
    // $735,000 against $319,900 is 130% over: 2.3x the price.
    expect(guessDelta(735_000, 319_900)).toBe("2.3x over");
    // $2,925,000 against $259,500 is 1,027% over: 11x the price.
    expect(guessDelta(2_925_000, 259_500)).toBe("11x over");
    expect(guessDelta(2_000_000, 1_000_000)).toBe("2x over");
    expect(guessDelta(9_960_000, 1_000_000)).toBe("10x over");
  });

  it("never prints the clamped scoring value", () => {
    expect(guessDelta(2_925_000, 259_500)).not.toBe("100% over");
  });

  it("prints under as a percentage", () => {
    expect(guessDelta(412_000, 465_000)).toBe("11% under");
    expect(guessDelta(400_000, 1_000_000)).toBe("60% under");
    expect(guessDelta(50_000, 20_000_000)).toBe("100% under");
  });

  it("says spot on when the rounded gap is zero", () => {
    expect(guessDelta(500_000, 500_000)).toBe("Spot on");
    expect(guessDelta(501_000, 500_000)).toBe("Spot on");
  });

  it("returns an empty string for a missing price", () => {
    expect(guessDelta(500_000, 0)).toBe("");
    expect(guessDelta(Number.NaN, 500_000)).toBe("");
  });
});

describe("formatMultiple", () => {
  it("keeps one decimal below 10x and drops a trailing .0", () => {
    expect(formatMultiple(2.3)).toBe("2.3x");
    expect(formatMultiple(2.04)).toBe("2x");
    expect(formatMultiple(9.94)).toBe("9.9x");
  });

  it("rounds to a whole number from 10x", () => {
    expect(formatMultiple(9.96)).toBe("10x");
    expect(formatMultiple(11.27)).toBe("11x");
    expect(formatMultiple(40.6)).toBe("41x");
  });
});
