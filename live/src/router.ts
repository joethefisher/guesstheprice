/**
 * Worker routes (spec §6, §9). Everything a refused client costs is decided here, before any
 * Durable Object wakes: Origin allowlist, code format, rate limits, the join ticket, the kill
 * switch and the daily fuse. Node-testable: workerd-only pieces (WebSocketPair, the DO stub)
 * come in through `RouteDeps`.
 *
 * Order (cheapest refusal first, nothing shared spent on an unauthenticated request):
 *   1. per-IP requests a minute, on EVERY request (health, 404s, upgrades) before any other work
 *   2. path, method, Origin, upgrade, config, code format
 *   3. per-IP socket opens a minute
 *   4. the join ticket (HMAC, no I/O)
 *   5. the daily fuse (hard level), then the per-IP daily share (fuse.ts IP_DAILY_SHARE)
 *   6. the global socket-open limiter: only valid tickets reach it, so bad tickets can't use it up
 * Every request still bills one Worker request (shared account allowance) however early it is
 * refused; only a WAF rule in front of a custom domain stops that (README "Exposure").
 *
 *   GET /health                                  { ok, v, build, accepting }
 *   GET /parties/open-house/{CODE}?token=JWT      WebSocket upgrade → OpenHouseServer(CODE)
 *
 * The WS path matches partysocket's default (`/parties/{party}/{room}`), so the P3 client can use
 * `new PartySocket({ host, party: "open-house", room: code, query: async () => ({ token }) })`.
 * A refused upgrade is answered with an accepted-then-closed socket carrying the close code
 * (4001 bad token, 4004 bad code, 4029 rate limited, 4503 break): a browser can't read an HTTP
 * status on a failed upgrade, but it can read a close code. That socket is the WORKER's, never a
 * Durable Object's: refusals only the object can decide (an unknown open house while new ones
 * are off, a barred key, kicked, full, ended) come back from it as a plain HTTP answer before it
 * accepts anything (refusal.ts), and are closed here the same way, with the object's frames first.
 * So a refused client can't send a frame into the object (review 5).
 */
import { PROTOCOL_V, CLOSE, type ServerMsg } from "./protocol";
import { readRefusal } from "./refusal";
import { normalizeCode } from "./codes";
import { verifyTicket, type Player } from "./ticket";
import { FUSE_DEFAULT, FuseClient, IP_DAILY_SHARE, NEW_GAME_SHARE, utcDay, type FuseStubNs } from "./fuse";
import { KillSwitch, type FlagsKv } from "./killswitch";

export interface RateLimitLike {
  limit(o: { key: string }): Promise<{ success: boolean }>;
}

export interface StubLike {
  fetch(req: Request): Promise<Response>;
}
export interface NamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): StubLike;
}

export interface RouterEnv {
  OPEN_HOUSE: NamespaceLike;
  FUSE?: FuseStubNs;
  LIVE_FLAGS?: FlagsKv;
  BUILD?: string;
  ALLOWED_ORIGINS?: string;
  OPEN_HOUSE_TOKEN_SECRET?: string;
  ACCEPT_NEW_GAMES?: string;
  FUSE_DAILY_BUDGET?: string;
  /** Share of the daily budget one IP bucket may spend (default IP_DAILY_SHARE). */
  FUSE_IP_DAILY_SHARE?: string;
  /** Requests of any kind per IP a minute, checked first (per Cloudflare location). */
  RL_REQ_IP?: RateLimitLike;
  RL_REQ_PER_MIN?: string;
  /** Socket opens per IP a minute (per Cloudflare location; approximate by design). */
  RL_JOIN_IP?: RateLimitLike;
  /** Socket opens, all IPs together, a minute (per location). */
  RL_SOCKET_GLOBAL?: RateLimitLike;
  RL_JOIN_PER_MIN?: string;
  RL_SOCKET_GLOBAL_PER_MIN?: string;
}

export interface RouteDeps {
  now?: () => number;
  /** An accepted server socket in the Worker, sent `frames` then closed with `code` (workerd: WebSocketPair). */
  refuseWs: (code: number, reason: string, frames?: readonly ServerMsg[]) => Response;
  fuse?: FuseClient;
  kill?: KillSwitch;
  limiter?: FixedWindowLimiter;
}

/** The local-dev token secret (wrangler.toml top level). A deployed build refuses to run with it. */
export const DEV_TOKEN_SECRET = "dev-only-gtp-live-local-secret-not-for-deploy";

export const RL_REQ_DEFAULT = 60;
export const RL_JOIN_DEFAULT = 30;
export const RL_SOCKET_GLOBAL_DEFAULT = 600;
const PARTY_PATH = /^\/parties\/open-house\/([^/]+)\/?$/;

const fuseClient = new FuseClient();
const killSwitch = new KillSwitch();

/**
 * In-isolate fixed-window limiter: the fallback when a rate limiting binding is missing or
 * throws. IPs are only in-memory keys, never stored or logged (spec §9.7).
 */
export class FixedWindowLimiter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(readonly windowMs = 60_000, readonly maxKeys = 10_000) {}
  take(key: string, limit: number, now: number): boolean {
    let w = this.hits.get(key);
    if (!w || now - w.start >= this.windowMs) {
      if (w) this.hits.delete(key);
      else if (this.hits.size >= this.maxKeys) {
        for (const [k, x] of this.hits) if (now - x.start >= this.windowMs) this.hits.delete(k);
        if (this.hits.size >= this.maxKeys) this.hits.clear();
      }
      w = { start: now, n: 0 };
      this.hits.set(key, w);
    }
    if (w.n >= limit) return false;
    w.n++;
    return true;
  }
}
const limiter = new FixedWindowLimiter();

/** IPv6 cut to its /64 (one subscriber holds a whole /64). */
export function ipKey(ip: string | null): string {
  if (!ip) return "unknown";
  const a = ip.trim().toLowerCase();
  if (!a.includes(":")) return a;
  const [head, tail] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.replace(/^0+/, "") || "0").join(":") + "::/64";
}

/**
 * Origin allowlist. Patterns: exact origins, `:*` for any port, and `*` inside the host for one
 * hyphen-free run of [a-z0-9] (1-32 chars): `https://pricetag-*-foralice.vercel.app` matches this
 * team's deployment URLs (`pricetag-9gjyeu5sn-foralice`) but not `pricetag-evil-x-foralice` or a
 * branch alias. Residual risk: anyone can name a Vercel project `pricetag-abc-foralice`, so on
 * staging the Origin check is defense in depth; the signed ticket is the real gate, and production
 * allows only its exact origin.
 */
export function originAllowed(origin: string | null, list: string | undefined): boolean {
  if (!origin || !list) return false;
  const o = origin.toLowerCase();
  return list
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((pat) => {
      if (!pat.includes("*")) return pat === o;
      const re = pat
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/:\*$/, ":\\d{1,5}")
        .replace(/\*/g, "[a-z0-9]{1,32}");
      return new RegExp(`^${re}$`).test(o);
    });
}

const ipKeys = new Map<string, Promise<CryptoKey>>();
/**
 * The address's daily bucket for the per-IP share: 20 bits (5 hex) of HMAC-SHA256(secret, day|ip).
 * Keyed and truncated so the stored value is not an IP: each bucket covers ~4,000 IPv4 addresses
 * (spec §9.7). Rotates every UTC day.
 */
export async function ipBucket(secret: string, day: string, ip: string): Promise<string> {
  let key = ipKeys.get(secret);
  if (!key) {
    if (ipKeys.size > 4) ipKeys.clear();
    key = crypto.subtle.importKey("raw", new TextEncoder().encode(`ip-bucket:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    ipKeys.set(secret, key);
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await key, new TextEncoder().encode(`${day}|${ip}`)));
  return Array.from(mac.slice(0, 3), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 5);
}

function json(o: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
}

function limitOf(v: string | undefined, d: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}

/** Units one IP bucket may spend a day: a share of the budget (fuse.ts). */
export function ipDailyCap(env: Pick<RouterEnv, "FUSE_DAILY_BUDGET" | "FUSE_IP_DAILY_SHARE">): number {
  const share = limitOf(env.FUSE_IP_DAILY_SHARE, IP_DAILY_SHARE);
  return Math.max(1, Math.floor(limitOf(env.FUSE_DAILY_BUDGET, FUSE_DEFAULT) * Math.min(1, share)));
}

export async function route(req: Request, env: RouterEnv, deps: RouteDeps): Promise<Response> {
  const url = new URL(req.url);
  const now = (deps.now ?? Date.now)();
  const fuse = deps.fuse ?? fuseClient;
  const kill = deps.kill ?? killSwitch;
  const budget = limitOf(env.FUSE_DAILY_BUDGET, FUSE_DEFAULT);
  const ipCap = ipDailyCap(env);
  const secret = env.OPEN_HOUSE_TOKEN_SECRET;
  const m = url.pathname.match(PARTY_PATH);
  const isUpgrade = req.headers.get("upgrade")?.toLowerCase() === "websocket";

  // rate limits (Workers Rate Limiting bindings; in-isolate fallback when one is missing)
  const ip = ipKey(req.headers.get("cf-connecting-ip"));
  const allow = async (name: string, binding: RateLimitLike | undefined, key: string, n: number): Promise<boolean> => {
    if (binding) {
      try {
        return (await binding.limit({ key })).success === true;
      } catch {
        /* binding outage: fall through to the in-isolate limiter */
      }
    }
    return (deps.limiter ?? limiter).take(`${name}:${key}`, n, now);
  };

  // 1. every request, authenticated or not, before any other work (no fuse, KV or DO touched)
  if (!(await allow("req", env.RL_REQ_IP, ip, limitOf(env.RL_REQ_PER_MIN, RL_REQ_DEFAULT)))) {
    if (m && isUpgrade) return deps.refuseWs(CLOSE.rateLimited, "rate limited");
    return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
  }

  // fail closed: a deployed build with no secret, or with the dev one, serves nothing
  const misconfigured = !secret || (env.BUILD !== "dev" && secret === DEV_TOKEN_SECRET);

  if (url.pathname === "/health" && req.method === "GET") {
    const accepting = !misconfigured && (await kill.accepting(env.LIVE_FLAGS, env.ACCEPT_NEW_GAMES, now)) && !(await fuse.tripped(env.FUSE, budget, now, NEW_GAME_SHARE, ipCap));
    const origin = req.headers.get("origin");
    const cors: Record<string, string> = originAllowed(origin, env.ALLOWED_ORIGINS) ? { "access-control-allow-origin": origin!, vary: "Origin" } : {};
    return json({ ok: !misconfigured, v: PROTOCOL_V, build: env.BUILD ?? "dev", accepting }, misconfigured ? 503 : 200, cors);
  }

  // 2.
  if (!m) return json({ error: "not_found" }, 404);
  if (req.method !== "GET") return json({ error: "method" }, 405);
  if (!originAllowed(req.headers.get("origin"), env.ALLOWED_ORIGINS)) return json({ error: "origin" }, 403);
  if (!isUpgrade) return json({ error: "upgrade_required" }, 426);
  if (misconfigured) return deps.refuseWs(CLOSE.break, "taking a break");

  let raw: string;
  try {
    raw = decodeURIComponent(m[1]);
  } catch {
    return deps.refuseWs(CLOSE.gone, "not found");
  }
  const code = normalizeCode(raw);
  if (!code) return deps.refuseWs(CLOSE.gone, "not found");

  // 3.
  if (!(await allow("join", env.RL_JOIN_IP, ip, limitOf(env.RL_JOIN_PER_MIN, RL_JOIN_DEFAULT)))) return deps.refuseWs(CLOSE.rateLimited, "rate limited");

  // 4. the ticket BEFORE anything shared: a bad ticket must not spend the global limiter
  const t = await verifyTicket(url.searchParams.get("token"), secret!, code, now);
  if (!t.ok) return deps.refuseWs(CLOSE.token, `ticket ${t.reason}`);

  // 5. daily fuse: HARD = refuse every new socket; SOFT (or kill switch) = no new open houses.
  //    Then this address's daily share: one client can't spend the day for everyone.
  if (await fuse.tripped(env.FUSE, budget, now, 1, ipCap)) return deps.refuseWs(CLOSE.break, "taking a break");
  const ipb = await ipBucket(secret!, utcDay(now), ip);
  if (fuse.ipOver(ipb, ipCap, now)) return deps.refuseWs(CLOSE.rateLimited, "daily limit");

  // 6.
  if (!(await allow("ws-all", env.RL_SOCKET_GLOBAL, "all", limitOf(env.RL_SOCKET_GLOBAL_PER_MIN, RL_SOCKET_GLOBAL_DEFAULT)))) return deps.refuseWs(CLOSE.rateLimited, "rate limited");

  const acceptNew = (await kill.accepting(env.LIVE_FLAGS, env.ACCEPT_NEW_GAMES, now)) && !(await fuse.tripped(env.FUSE, budget, now, NEW_GAME_SHARE, ipCap));
  // this request + the Durable Object request it makes, charged to this address too
  fuse.count(2, ipb);

  const stub = env.OPEN_HOUSE.get(env.OPEN_HOUSE.idFromName(code));
  const headers = new Headers(req.headers);
  headers.set("x-oh-player", JSON.stringify(t.player satisfies Player));
  headers.set("x-oh-accept-new", acceptNew ? "1" : "0");
  headers.set("x-oh-ipb", ipb);
  const res = await stub.fetch(new Request("https://open-house/ws", { method: "GET", headers }));
  // the object refused before accepting (refusal.ts): the client's socket is closed here
  const refused = await readRefusal(res);
  if (refused) return deps.refuseWs(refused.code, refused.reason, refused.frames);
  return res;
}
