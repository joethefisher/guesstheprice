import { describe, expect, it } from "vitest";
import { buildMarketReport, formatMarketReport, type CountRow } from "../report";

const rows: CountRow[] = [
  { state: "NY", city: "Brooklyn", zipCode: "11215", n: 300 },
  { state: "NY", city: "Ny", zipCode: "10001", n: 5 }, // junk label, ZIP maps it
  { state: "NY", city: "Buffalo", zipCode: "14201", n: 40 },
  { state: "NY", city: "Albany", zipCode: "12203", n: 31 },
  { state: "CA", city: "Los Angeles", zipCode: "90012", n: 450 },
  { state: "CA", city: "Woodland Hills", zipCode: "91364", n: 60 },
  { state: "CA", city: "Stockton", zipCode: "95204", n: 106 },
  { state: "CA", city: "Stockton", zipCode: "95207", n: 4 },
  { state: "IA", city: "Des Moines", zipCode: "50309", n: 125 },
  { state: "ny", city: "Rochester", zipCode: null, n: 7 }, // lowercase state is normalised
  { state: "XX", city: "Nowhere", zipCode: null, n: 2 },
];

describe("buildMarketReport", () => {
  const rep = buildMarketReport(rows);

  it("totals and per-market counts", () => {
    expect(rep.total).toBe(1130);
    expect(rep.inMetro).toBe(300 + 5 + 40 + 450 + 60);
    expect(rep.counts.get("state:NY")).toBe(300 + 5 + 40 + 31 + 7);
    expect(rep.counts.get("state:CA")).toBe(450 + 60 + 110);
    expect(rep.counts.get("metro:nyc")).toBe(305);
    expect(rep.counts.get("metro:la")).toBe(510);
    expect(rep.counts.get("metro:buffalo")).toBe(40);
    expect(rep.counts.has("metro:sf-bay")).toBe(false);
  });

  it("lists unmapped city values, merged across ZIPs, biggest first, flagged by metro state", () => {
    expect(rep.unmapped.map((u) => [u.state, u.city, u.n, u.inMetroState])).toEqual([
      ["IA", "Des Moines", 125, false],
      ["CA", "Stockton", 110, true],
      ["NY", "Albany", 31, true],
      ["NY", "Rochester", 7, true],
      ["XX", "Nowhere", 2, false],
    ]);
    expect(rep.unmapped[1].zip3).toEqual(["952"]);
  });

  it("reports bad state codes", () => {
    expect(rep.badStates).toEqual([{ state: "XX", n: 2 }]);
  });

  it("keeps per-metro city breakdowns", () => {
    expect(rep.metroCities.get("la")?.map((c) => [c.city, c.n])).toEqual([
      ["Los Angeles", 450],
      ["Woodland Hills", 60],
    ]);
  });
});

describe("formatMarketReport", () => {
  it("prints the summary, every market and the unmapped list", () => {
    const text = formatMarketReport(
      buildMarketReport(rows),
      { enabled: true, minPlayable: 500, teaseMin: 100 },
      { generatedAt: "2026-11-30T00:00:00.000Z", readOnlyVerified: true },
    );
    expect(text).toContain("READ ONLY transaction");
    expect(text).toContain("selectable today (≥500)   2 of 101 markets: states 1/51, metros 1/50");
    expect(text).toContain("states: CA 620");
    expect(text).toContain("metros: Los Angeles 510");
    expect(text).toMatch(/nyc\s+305\s+coming soon/);
    expect(text).toMatch(/\* CA {2}Stockton\s+110 {2}zip3 952/);
    expect(text).toContain('bad state codes            "XX" 2');
  });
});
