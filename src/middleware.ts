import { NextRequest, NextResponse } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis/cloudflare";
import { clientIpFromHeaders } from "@/lib/client-ip";

const RL_ENABLED = !!(
  process.env.UPSTASH_REDIS_REST_URL &&
  process.env.UPSTASH_REDIS_REST_TOKEN
);

const redis = RL_ENABLED
  ? new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL!,
      token: process.env.UPSTASH_REDIS_REST_TOKEN!,
    })
  : null;

/**
 * Per-route sliding-window quotas. Tune these here — anything else is downstream.
 *
 * - score / listings / batch: tight enough to block scrapers, loose enough
 *   for a real game session (≤5 rounds in flight + photo prefetch).
 * - login / signup: very tight because bcrypt is CPU-heavy on Vercel
 *   Functions; a handful of parallel attempts can pin a Lambda.
 */
const RATE_LIMITS = {
  score:    { count: 20, window: "60 s" as const },
  listings: { count: 60, window: "60 s" as const },
  batch:    { count: 20, window: "60 s" as const },
  login:    { count: 5,  window: "10 m" as const },
  signup:   { count: 3,  window: "60 m" as const },
  // Notify opt-in: very tight — one legitimate user submits once, so a
  // handful of attempts covers typos + retries. Higher and it becomes a
  // waitlist-flooding vector.
  notify:   { count: 3,  window: "60 s" as const },
  // Seven-house daily (daily-7 spec §6). A real player makes ~1 attempt
  // call and 7 guesses per day; result/distribution are polled lightly.
  dailyAttempt:      { count: 10, window: "60 s" as const },
  dailyGuess:        { count: 30, window: "60 s" as const },
  dailyResult:       { count: 30, window: "60 s" as const },
  dailyDistribution: { count: 60, window: "60 s" as const },
  dailyClaim:        { count: 5,  window: "60 s" as const },
};

function makeLimiter(name: keyof typeof RATE_LIMITS) {
  if (!redis) return null;
  const cfg = RATE_LIMITS[name];
  return new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(cfg.count, cfg.window),
    prefix: `rl:${name}`,
  });
}

const limiterScore = makeLimiter("score");
const limiterListings = makeLimiter("listings");
const limiterBatch = makeLimiter("batch");
const limiterLogin = makeLimiter("login");
const limiterSignup = makeLimiter("signup");
const limiterNotify = makeLimiter("notify");

// Exact paths only: GET /api/daily (the cached single-house daily) is NOT
// rate limited and must stay outside the matcher.
const DAILY_LIMITERS: Record<string, Ratelimit | null> = {
  "/api/daily/attempt": makeLimiter("dailyAttempt"),
  "/api/daily/guess": makeLimiter("dailyGuess"),
  "/api/daily/result": makeLimiter("dailyResult"),
  "/api/daily/distribution": makeLimiter("dailyDistribution"),
  "/api/daily/claim": makeLimiter("dailyClaim"),
};

export const config = {
  matcher: [
    "/api/score",
    "/api/listings",
    "/api/listings/batch",
    "/api/auth/signup",
    // Use the path-to-regexp `:path*` syntax so all NextAuth subpaths
    // (callback/credentials, session, csrf, signout, etc.) fire the
    // login limiter. The previous `[...nextauth]` syntax is file-system
    // routing, not path-to-regexp — it matched no URLs and the
    // bcrypt-heavy login rate limit was silently a no-op.
    "/api/auth/:path*",
    "/api/saved/:path*",
    "/api/notify/:path*",
    "/api/daily/attempt",
    "/api/daily/guess",
    "/api/daily/result",
    "/api/daily/distribution",
    "/api/daily/claim",
  ],
};

/**
 * Extract the client IP for rate-limit bucketing. See `src/lib/client-ip.ts`
 * for the x-forwarded-for trust rules (shared with the daily routes' ipHash).
 */
function clientIp(req: NextRequest): string {
  return clientIpFromHeaders(req.headers);
}

export async function middleware(req: NextRequest) {
  const ip = clientIp(req);
  const path = req.nextUrl.pathname;

  // Auth routes always rate-limited when Redis is available
  if (path === "/api/auth/signup") {
    if (!limiterSignup) return NextResponse.next();
    const { success } = await limiterSignup.limit(ip);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    return NextResponse.next();
  }

  if (path.startsWith("/api/auth/")) {
    if (!limiterLogin) return NextResponse.next();
    const { success } = await limiterLogin.limit(ip);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    return NextResponse.next();
  }

  // Seven-house daily routes: one bucket per route.
  if (Object.prototype.hasOwnProperty.call(DAILY_LIMITERS, path)) {
    const limiter = DAILY_LIMITERS[path];
    if (!limiter) return NextResponse.next();
    const { success } = await limiter.limit(ip);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    return NextResponse.next();
  }

  // Notify waitlist: tight bucket, POST-only in practice.
  if (path.startsWith("/api/notify/")) {
    if (!limiterNotify) return NextResponse.next();
    const { success } = await limiterNotify.limit(ip);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    return NextResponse.next();
  }

  // Saved-homes routes: GET (read) under the listings tier, mutations under
  // the batch tier — saves aren't on the hot path so the tighter bucket is
  // fine, but we don't want a navigating user to trip a 429 on /saved page
  // loads either.
  if (path.startsWith("/api/saved")) {
    if (!limiterListings || !limiterBatch) return NextResponse.next();
    const limiter = req.method === "GET" ? limiterListings : limiterBatch;
    const { success } = await limiter.limit(ip);
    if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    return NextResponse.next();
  }

  // Game routes
  if (!limiterScore || !limiterListings || !limiterBatch) return NextResponse.next();

  const limiter =
    path === "/api/score" ? limiterScore :
    path === "/api/listings/batch" ? limiterBatch :
    limiterListings;

  const { success } = await limiter.limit(ip);
  if (!success) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

  return NextResponse.next();
}
