/**
 * Shared fixtures for the daily-7 route tests. Each test file still owns its
 * vi.mock() calls (they are hoisted per file).
 */
import { vi } from "vitest";
import { NextRequest } from "next/server";
import { PID_COOKIE, signPid } from "@/lib/identity";
import { STAFF_COOKIE, signStaffCookie } from "@/lib/flags";

/** Fixed instants (America/New_York is EST, UTC-5, in December). */
export const T = {
  /** 2026-12-07 12:00 ET: daily #212. */
  NOON: Date.parse("2026-12-07T17:00:00Z"),
  /** 2026-12-08 00:10 ET: daily #213, still inside #212's 15-min grace. */
  GRACE: Date.parse("2026-12-08T05:10:00Z"),
  /** 2026-12-08 00:15:01 ET: #212's grace is over. */
  AFTER_GRACE: Date.parse("2026-12-08T05:15:01Z"),
  /** 2026-12-08 12:00 ET: daily #213. */
  NEXT_NOON: Date.parse("2026-12-08T17:00:00Z"),
};
export const DAY = 212;
export const DATE_ET = "2026-12-07";

export const SECRETS = {
  AUTH_SECRET: "test-auth-secret-0123456789abcdef0123456789",
  DAILY_SEED_SECRET: "seed-secret-0123456789abcdef0123456789abcdef",
  IP_HASH_SALT: "ip-salt-0123456789abcdef",
  STAFF_FLAG_TOKEN: "staff-token-0123456789abcdef0123456789abcdef",
  E2E_SECRET: "e2e-secret-0123456789abcdef0123456789abcdef",
};

/** Daily flags fully on (seven-house from #200), plus every secret. */
export function stubSevenEnv(overrides: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = {
    DAILY7_START_NUMBER: "200",
    ...SECRETS,
    ...overrides,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
}

/** Every daily-related env var absent (production today), AUTH_SECRET set as in prod. */
export function stubFlagsOffEnv() {
  for (const k of ["DAILY7_START_NUMBER", "DAILY_SEED_SECRET", "IP_HASH_SALT", "STAFF_FLAG_TOKEN", "E2E_SECRET", "FEATURE_FREE_ENDLESS"]) {
    vi.stubEnv(k, undefined as unknown as string);
  }
  vi.stubEnv("AUTH_SECRET", SECRETS.AUTH_SECRET);
}

export function setNow(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
}

export interface ReqOpts {
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  method?: string;
}

export function req(url: string, body?: unknown, opts: ReqOpts = {}): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json", ...(opts.headers ?? {}) };
  if (opts.cookies && Object.keys(opts.cookies).length > 0) {
    headers.cookie = Object.entries(opts.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  }
  return new NextRequest(`http://localhost${url}`, {
    method: opts.method ?? (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

export function pidCookie(pid = "0123456789abcdef0123456789abcdef"): Record<string, string> {
  return { [PID_COOKIE]: signPid(pid, SECRETS.AUTH_SECRET) };
}

export function staffCookie(): Record<string, string> {
  const s = signStaffCookie(Date.now(), { STAFF_FLAG_TOKEN: SECRETS.STAFF_FLAG_TOKEN });
  if (!s) throw new Error("staff cookie: token not configured");
  return { [STAFF_COOKIE]: s.value };
}

/** The value a response sets for cookie `name`, or null. */
export function setCookie(res: Response, name: string): string | null {
  const all = res.headers.getSetCookie?.() ?? [];
  for (const c of all) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    if (kv.slice(0, i) === name) return decodeURIComponent(kv.slice(i + 1));
  }
  return null;
}

/** Recursively collect every key in a JSON value. */
export function allKeys(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => allKeys(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      allKeys(x, out);
    }
  }
  return out;
}
