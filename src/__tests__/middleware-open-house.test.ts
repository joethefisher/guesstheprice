/**
 * Middleware limits for the Open House public routes (spec §8): create 5 / 10 min, preview
 * 30 / min, ticket 20 / min, per IP. Dark (flag off) = no limiter call. Existing routes keep
 * their own buckets.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { openHouseBucket } from "@/lib/open-house/buckets";

const h = vi.hoisted(() => ({ hits: new Map<string, number>(), calls: [] as string[] }));
vi.mock("@upstash/redis/cloudflare", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    static slidingWindow(count: number, window: string) {
      return { count, window };
    }
    constructor(private o: { limiter: { count: number }; prefix: string }) {}
    async limit(ip: string) {
      const k = `${this.o.prefix}|${ip}`;
      h.calls.push(this.o.prefix);
      const n = (h.hits.get(k) ?? 0) + 1;
      h.hits.set(k, n);
      return { success: n <= this.o.limiter.count };
    }
  }
  return { Ratelimit };
});

type MW = typeof import("../middleware");
let mw: MW;

beforeAll(async () => {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://fake.upstash.test");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");
  vi.resetModules();
  mw = await import("../middleware");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  h.hits.clear();
  h.calls.length = 0;
  vi.stubEnv("FEATURE_OPEN_HOUSE", "1");
});

const req = (path: string, method: string, ip = "203.0.113.7") =>
  new NextRequest(`http://localhost${path}`, { method, headers: { "x-forwarded-for": ip } });

async function statuses(path: string, method: string, n: number, ip?: string) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await mw.middleware(req(path, method, ip))).status);
  return out;
}

describe("Open House limits", () => {
  it("create: 5 per IP, the 6th is 429; another IP has its own bucket", async () => {
    const s = await statuses("/api/open-house", "POST", 6);
    expect(s.slice(0, 5).every((x) => x === 200)).toBe(true);
    expect(s[5]).toBe(429);
    expect((await mw.middleware(req("/api/open-house", "POST", "198.51.100.1"))).status).toBe(200);
  });

  it("preview: 30 per IP per minute", async () => {
    const s = await statuses("/api/open-house/K7Q4XM", "GET", 31);
    expect(s.filter((x) => x === 429)).toEqual([429]);
    expect(s[30]).toBe(429);
  });

  it("ticket: 20 per IP per minute", async () => {
    const s = await statuses("/api/open-house/K7Q4XM/ticket", "POST", 21);
    expect(s[19]).toBe(200);
    expect(s[20]).toBe(429);
  });

  it("buckets are separate per route", async () => {
    await statuses("/api/open-house", "POST", 6);
    expect((await mw.middleware(req("/api/open-house/K7Q4XM", "GET"))).status).toBe(200);
  });

  it("dark: no limiter is called for any Open House path", async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "");
    await statuses("/api/open-house", "POST", 10);
    await statuses("/api/open-house/K7Q4XM/ticket", "POST", 3);
    expect(h.calls).toEqual([]);
  });

  it("internal worker routes and unknown subpaths get no per-IP bucket", async () => {
    expect(openHouseBucket("/api/internal/open-house/deal", "POST")).toBeNull();
    expect(openHouseBucket("/api/open-house/K7Q4XM/other", "POST")).toBeNull();
    expect(openHouseBucket("/api/open-house", "GET")).toBeNull();
    expect(openHouseBucket("/api/open-house/K7Q4XM", "POST")).toBeNull();
    expect(openHouseBucket("/api/open-house/K7Q4XM/ticket", "GET")).toBeNull();
    expect(mw.config.matcher).not.toContain("/api/internal/:path*");
  });

  it("the matcher covers the public routes", () => {
    expect(mw.config.matcher).toEqual(expect.arrayContaining(["/api/open-house", "/api/open-house/:path*"]));
  });
});

describe("existing routes unchanged", () => {
  it("/api/score keeps its own 20/min bucket whatever the Open House flag", async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "");
    const s = await statuses("/api/score", "POST", 21);
    expect(s[19]).toBe(200);
    expect(s[20]).toBe(429);
    expect(new Set(h.calls)).toEqual(new Set(["rl:score"]));
  });
});
