/**
 * The client IP for rate limits and Game.ipHash. Edge-safe (no node APIs),
 * shared by `src/middleware.ts` and the daily routes so both bucket the
 * same way.
 *
 * SECURITY NOTE: `x-forwarded-for` is set by upstream proxies. On Vercel the
 * edge layer overwrites this header with the verified client IP before the
 * function runs, so we can trust the first entry. On any other host (bare
 * metal, custom proxy, local dev), `x-forwarded-for` can be spoofed by the
 * client — set `RATE_LIMIT_TRUST_FORWARDED=0` to fall back to a single
 * "anonymous" bucket (which trades per-IP fidelity for safety).
 */
export const UNKNOWN_IP = "anonymous";

export function clientIpFromHeaders(
  headers: Pick<Headers, "get">,
  env: Record<string, string | undefined> = process.env,
): string {
  const trustForwarded = env.RATE_LIMIT_TRUST_FORWARDED !== "0";
  if (!trustForwarded) return UNKNOWN_IP;
  const fwd = headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return headers.get("x-real-ip") ?? UNKNOWN_IP;
}

/** The client IP, or null when it is unknown (never hash the shared bucket). */
export function knownClientIp(
  headers: Pick<Headers, "get">,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const ip = clientIpFromHeaders(headers, env);
  return ip && ip !== UNKNOWN_IP ? ip : null;
}
