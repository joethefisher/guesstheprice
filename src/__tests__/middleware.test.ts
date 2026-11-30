/** Rate limits (spec daily-7 §6): new daily buckets, existing buckets unchanged. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const rl = vi.hoisted(() => {
  process.env.UPSTASH_REDIS_REST_URL = "https://upstash.example";
  process.env.UPSTASH_REDIS_REST_TOKEN = "token";
  return {
    configs: new Map<string, { count: number; window: string }>(),
    calls: [] as { prefix: string; ip: string }[],
    blocked: new Set<string>(),
  };
});
vi.mock("@upstash/redis/cloudflare", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    prefix: string;
    static slidingWindow(count: number, window: string) {
      return { count, window };
    }
    constructor(cfg: { prefix: string; limiter: { count: number; window: string } }) {
      this.prefix = cfg.prefix;
      rl.configs.set(cfg.prefix, cfg.limiter);
    }
    async limit(ip: string) {
      rl.calls.push({ prefix: this.prefix, ip });
      return { success: !rl.blocked.has(this.prefix) };
    }
  }
  return { Ratelimit };
});

import { middleware, config } from "../middleware";

function hit(path: string, method = "POST", headers: Record<string, string> = { "x-forwarded-for": "203.0.113.5, 10.0.0.1" }) {
  return middleware(new NextRequest(`http://localhost${path}`, { method, headers }));
}

beforeEach(() => {
  rl.calls.length = 0;
  rl.blocked.clear();
});
afterEach(() => vi.unstubAllEnvs());

describe("daily rate limits", () => {
  const DAILY = {
    "/api/daily/attempt": ["rl:dailyAttempt", 10],
    "/api/daily/guess": ["rl:dailyGuess", 30],
    "/api/daily/result": ["rl:dailyResult", 30],
    "/api/daily/distribution": ["rl:dailyDistribution", 60],
    "/api/daily/claim": ["rl:dailyClaim", 5],
  } as const;

  it("configures the spec quotas per minute per IP", () => {
    for (const [prefix, count] of Object.values(DAILY)) {
      expect(rl.configs.get(prefix)).toEqual({ count, window: "60 s" });
    }
  });

  it("each daily route uses its own bucket keyed by the client IP, and 429s when exhausted", async () => {
    for (const [path, [prefix]] of Object.entries(DAILY)) {
      rl.calls.length = 0;
      const ok = await hit(path);
      expect(ok.headers.get("x-middleware-next"), path).toBe("1");
      expect(rl.calls).toEqual([{ prefix, ip: "203.0.113.5" }]);
      rl.blocked.add(prefix);
      const limited = await hit(path);
      expect(limited.status, path).toBe(429);
      expect(await limited.json()).toEqual({ error: "Too many requests" });
    }
  });

  it("the matcher lists the five daily paths exactly; GET /api/daily stays outside it", () => {
    const daily = config.matcher.filter((m) => m.startsWith("/api/daily"));
    expect(daily.sort()).toEqual(Object.keys(DAILY).sort());
  });

  it("RATE_LIMIT_TRUST_FORWARDED=0 buckets everyone together", async () => {
    vi.stubEnv("RATE_LIMIT_TRUST_FORWARDED", "0");
    await hit("/api/daily/guess");
    expect(rl.calls).toEqual([{ prefix: "rl:dailyGuess", ip: "anonymous" }]);
  });
});

describe("existing buckets are unchanged", () => {
  it.each([
    ["/api/score", "POST", "rl:score"],
    ["/api/listings", "GET", "rl:listings"],
    ["/api/listings/batch", "GET", "rl:batch"],
    ["/api/saved", "GET", "rl:listings"],
    ["/api/saved", "POST", "rl:batch"],
    ["/api/saved/abc", "DELETE", "rl:batch"],
    ["/api/auth/signup", "POST", "rl:signup"],
    ["/api/auth/callback/credentials", "POST", "rl:login"],
    ["/api/notify/subscribe", "POST", "rl:notify"],
  ])("%s %s → %s", async (path, method, prefix) => {
    await hit(path, method);
    expect(rl.calls).toEqual([{ prefix, ip: "203.0.113.5" }]);
  });

  it("existing quotas are the pre-D2 values", () => {
    expect(rl.configs.get("rl:score")).toEqual({ count: 20, window: "60 s" });
    expect(rl.configs.get("rl:listings")).toEqual({ count: 60, window: "60 s" });
    expect(rl.configs.get("rl:batch")).toEqual({ count: 20, window: "60 s" });
    expect(rl.configs.get("rl:login")).toEqual({ count: 5, window: "10 m" });
    expect(rl.configs.get("rl:signup")).toEqual({ count: 3, window: "60 m" });
    expect(rl.configs.get("rl:notify")).toEqual({ count: 3, window: "60 s" });
  });

  it("the pre-D2 matcher entries are all still present", () => {
    for (const m of ["/api/score", "/api/listings", "/api/listings/batch", "/api/auth/signup", "/api/auth/:path*", "/api/saved/:path*", "/api/notify/:path*"]) {
      expect(config.matcher).toContain(m);
    }
  });
});
