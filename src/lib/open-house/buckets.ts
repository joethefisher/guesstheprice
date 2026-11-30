/**
 * Which Open House rate-limit bucket a request falls in (src/middleware.ts), or null: not
 * limited there (the route answers 404/405 itself). The internal worker routes are
 * HMAC-checked before any I/O and come from Cloudflare's shared egress IPs, so they get no
 * per-IP bucket. Pure and edge-safe: the middleware imports it.
 */
export type OpenHouseBucket = "create" | "preview" | "ticket";

export function openHouseBucket(path: string, method: string): OpenHouseBucket | null {
  if (path === "/api/open-house") return method === "POST" ? "create" : null;
  const m = /^\/api\/open-house\/[^/]+(\/ticket)?$/.exec(path);
  if (!m) return null;
  if (m[1]) return method === "POST" ? "ticket" : null;
  return method === "GET" ? "preview" : null;
}
