/**
 * Display-safe medians for the public city / neighborhood SEO pages: below
 * MIN_LISTINGS_FOR_MEDIAN_PRICE homes no median price is shown, and above it
 * the figure is rounded, so a page can never print one home's exact answer.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/db", () => ({
  prisma: {
    listing: {
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        h.rows.filter((r) =>
          ["city", "state", "neighborhood"].every((k) => where[k] === undefined || r[k] === where[k]),
        ),
    },
  },
}));

import {
  MIN_LISTINGS_FOR_MEDIAN_PRICE, coarsePriceUsd, getCityStats, getNeighborhoodStats, publicMedianPriceUsd,
} from "../city-data";

const homes = (n: number, neighborhood = "Hood", base = 431_677) =>
  Array.from({ length: n }, (_, i) => ({
    city: "Austin", state: "TX", neighborhood, isActive: true,
    listPrice: base + i * 17_913, beds: 3, sqft: 1500 + i,
  }));

beforeEach(() => {
  h.rows = [];
});

describe("coarsePriceUsd", () => {
  it("two significant figures, never finer than $10,000", () => {
    expect(coarsePriceUsd(431_677)).toBe(430_000);
    expect(coarsePriceUsd(85_400)).toBe(90_000);
    expect(coarsePriceUsd(1_234_567)).toBe(1_200_000);
    expect(coarsePriceUsd(12_600_000)).toBe(13_000_000);
    expect(coarsePriceUsd(4_999)).toBe(0);
  });
});

describe("publicMedianPriceUsd", () => {
  it("null below the threshold, whatever the prices", () => {
    expect(MIN_LISTINGS_FOR_MEDIAN_PRICE).toBe(10);
    for (const n of [0, 1, 2, 3, 9]) {
      expect(publicMedianPriceUsd(homes(n).map((x) => x.listPrice))).toBeNull();
    }
  });

  it("from the threshold: the true median (even count = mean of the middle two), rounded", () => {
    const ten = homes(10).map((x) => x.listPrice); // middle two: 503_329, 521_242 -> 512_285.5
    expect(publicMedianPriceUsd(ten)).toBe(510_000);
    const eleven = homes(11).map((x) => x.listPrice); // middle: 521_242
    expect(publicMedianPriceUsd(eleven)).toBe(520_000);
  });
});

describe("getNeighborhoodStats / getCityStats", () => {
  it("1, 3 and 9 listings: no median price; the count and size medians still show", async () => {
    for (const n of [1, 3, 9]) {
      h.rows = homes(n);
      const s = await getNeighborhoodStats("Austin", "TX", "Hood");
      expect(s.listingCount).toBe(n);
      expect(s.medianPriceUsd).toBeNull();
      expect(s.medianBeds).toBe(3);
      const c = await getCityStats("Austin", "TX");
      expect(c.medianPriceUsd).toBeNull();
    }
  });

  it("10+ listings: a rounded median that equals no listing's price", async () => {
    for (const n of [10, 11, 25]) {
      h.rows = homes(n);
      const s = await getNeighborhoodStats("Austin", "TX", "Hood");
      const c = await getCityStats("Austin", "TX");
      for (const stat of [s, c]) {
        expect(stat.medianPriceUsd).not.toBeNull();
        expect(stat.medianPriceUsd! % 10_000).toBe(0);
        expect(h.rows.map((r) => r.listPrice)).not.toContain(stat.medianPriceUsd);
      }
    }
  });
});
