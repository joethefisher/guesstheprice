import { describe, expect, it } from "vitest";
import {
  MARKET_MIN_PLAYABLE,
  MARKET_TEASE_MIN,
  evaluateMarkets,
  isSelectable,
  marketStatus,
  readAvailabilityConfig,
  type AvailabilityConfig,
} from "../availability";
import { MARKETS, marketById, type MarketId } from "../registry";

const ON: AvailabilityConfig = { enabled: true, minPlayable: MARKET_MIN_PLAYABLE, teaseMin: MARKET_TEASE_MIN };
const open = {};
const killed = { forced: "off" as const };

describe("threshold constants", () => {
  it("selectable at 500 playable (owner update supersedes the spec's 300), tease from 100", () => {
    expect(MARKET_MIN_PLAYABLE).toBe(500);
    expect(MARKET_TEASE_MIN).toBe(100);
  });
});

describe("marketStatus", () => {
  it.each([
    [10_000, "available"],
    [500, "available"],
    [499, "coming_soon"],
    [100, "coming_soon"],
    [99, "hidden"],
    [0, "hidden"],
  ] as const)("%i playable → %s", (n, status) => {
    expect(marketStatus(open, n, ON)).toBe(status);
    expect(isSelectable(open, n, ON)).toBe(status === "available");
  });

  it("flag off hides everything", () => {
    expect(marketStatus(open, 10_000, { ...ON, enabled: false })).toBe("hidden");
  });

  it("forced off hides regardless of count", () => {
    expect(marketStatus(killed, 10_000, ON)).toBe("hidden");
    expect(isSelectable(killed, 10_000, ON)).toBe(false);
  });

  it("garbage counts are hidden", () => {
    expect(marketStatus(open, Number.NaN, ON)).toBe("hidden");
    expect(marketStatus(open, -1, ON)).toBe("hidden");
  });

  it("follows a configured threshold", () => {
    const cfg = { enabled: true, minPlayable: 300, teaseMin: 50 };
    expect(marketStatus(open, 300, cfg)).toBe("available");
    expect(marketStatus(open, 299, cfg)).toBe("coming_soon");
    expect(marketStatus(open, 49, cfg)).toBe("hidden");
  });
});

describe("readAvailabilityConfig", () => {
  it("defaults: flag off, 500 / 100", () => {
    expect(readAvailabilityConfig({})).toEqual({ enabled: false, minPlayable: 500, teaseMin: 100 });
  });

  it("flag is on only for exactly '1'", () => {
    expect(readAvailabilityConfig({ FEATURE_MARKET_MODES: "1" }).enabled).toBe(true);
    expect(readAvailabilityConfig({ FEATURE_MARKET_MODES: " 1 " }).enabled).toBe(true);
    for (const v of ["true", "0", "yes", ""]) {
      expect(readAvailabilityConfig({ FEATURE_MARKET_MODES: v }).enabled).toBe(false);
    }
  });

  it("parses integer overrides", () => {
    expect(readAvailabilityConfig({ MARKET_MIN_PLAYABLE: "300", MARKET_TEASE_MIN: "50" })).toMatchObject({
      minPlayable: 300,
      teaseMin: 50,
    });
    expect(readAvailabilityConfig({ MARKET_TEASE_MIN: "0" }).teaseMin).toBe(0);
  });

  it.each(["abc", "-5", "0", "1.5", "", "1e3", "99999999"])("ignores invalid MARKET_MIN_PLAYABLE=%j", (v) => {
    expect(readAvailabilityConfig({ MARKET_MIN_PLAYABLE: v }).minPlayable).toBe(500);
  });

  it("clamps the tease floor to the minimum", () => {
    expect(readAvailabilityConfig({ MARKET_MIN_PLAYABLE: "80" })).toMatchObject({ minPlayable: 80, teaseMin: 80 });
  });
});

describe("evaluateMarkets", () => {
  it("assigns a status to every market; missing counts are 0", () => {
    const counts = new Map<MarketId, number>([
      ["state:CA", 1181],
      ["state:NY", 492],
      ["metro:nyc", 200],
      ["metro:orlando", 7],
    ]);
    const rows = evaluateMarkets(MARKETS, counts, ON);
    expect(rows).toHaveLength(MARKETS.length);
    const by = (id: MarketId) => rows.find((r) => r.market.id === id)!;
    expect(by("state:CA")).toMatchObject({ playable: 1181, status: "available" });
    expect(by("state:NY")).toMatchObject({ playable: 492, status: "coming_soon" });
    expect(by("metro:nyc")).toMatchObject({ playable: 200, status: "coming_soon" });
    expect(by("metro:orlando")).toMatchObject({ playable: 7, status: "hidden" });
    expect(by("state:WY")).toMatchObject({ playable: 0, status: "hidden" });
    expect(by("state:CA").market).toBe(marketById("state:CA"));
  });
});
