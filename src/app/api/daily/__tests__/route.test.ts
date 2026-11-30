import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";

const { cacheCalls } = vi.hoisted(() => ({ cacheCalls: [] as { keyParts: string[] }[] }));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...a: unknown[]) => unknown, keyParts: string[]) => {
    cacheCalls.push({ keyParts });
    return fn;
  },
}));

const countEligibleListings = vi.fn(async () => 10);
const fetchDailyListing = vi.fn(async (offset: number) => ({ id: `l${offset}` }));
vi.mock("@/lib/listing-fetch", () => ({
  countEligibleListings: () => countEligibleListings(),
  fetchDailyListing: (o: number) => fetchDailyListing(o),
}));

import { GET } from "../route";
import { getCachedDaily } from "@/lib/daily/legacy-daily";

const root = path.resolve(__dirname, "../../../../..");
const source = (rel: string) => readFileSync(path.join(root, rel), "utf8");

describe("GET /api/daily", () => {
  it("uses the v2 cache key so pre-list-price v1 dailies are never served", () => {
    expect(cacheCalls).toHaveLength(1);
    expect(cacheCalls[0].keyParts).toEqual(["api:daily:v2"]);
  });

  it("picks via the eligible (listPrice-gated) count and fetch", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(countEligibleListings).toHaveBeenCalled();
    const offset = fetchDailyListing.mock.calls[0][0];
    expect(offset).toBeGreaterThanOrEqual(0);
    expect(offset).toBeLessThan(10);
  });

  // The Open House deal excludes the house /api/daily serves today. Both must read ONE cached
  // getter: a second unstable_cache wrapper here gets its own key, can hold a different pick for
  // the day, and the deal would then exclude the wrong house.
  it("has no unstable_cache of its own: it serves the one shared getter the Open House deal reads", async () => {
    const route = source("src/app/api/daily/route.ts");
    expect(route).not.toMatch(/unstable_cache|next\/cache|\bcache\(/);
    expect(route).toMatch(/import \{ getCachedDaily \} from "@\/lib\/daily\/legacy-daily";/);
    expect(source("src/lib/open-house/repo.ts")).toMatch(/import \{ getCachedDaily as defaultCachedDaily\b[^}]*\} from "@\/lib\/daily\/legacy-daily";/);
    expect(cacheCalls).toHaveLength(1); // route + legacy-daily loaded: one wrapper in total

    const todayET = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const res = await GET();
    expect(await res.json()).toEqual(await getCachedDaily(todayET));
  });
});
