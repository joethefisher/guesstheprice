import { describe, it, expect, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "../route";
import { STAFF_COOKIE, getRequestFlags, verifyStaffCookie } from "@/lib/flags";

const TOKEN = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

function get(query = "") {
  return GET(new NextRequest(`http://localhost/api/flags/staff${query}`));
}

describe("GET /api/flags/staff", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is disabled (404) when STAFF_FLAG_TOKEN is unset, even with a token", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", undefined);
    for (const q of ["", "?token=", `?token=${TOKEN}`]) {
      const res = await get(q);
      expect(res.status, q).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });

  it("is disabled (404) when STAFF_FLAG_TOKEN is too short to be safe", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", "letmein");
    const res = await get("?token=letmein");
    expect(res.status).toBe(404);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("403 for a missing or wrong token, with no cookie", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", TOKEN);
    for (const q of ["", "?token=", "?token=nope", `?token=${TOKEN.slice(0, -1)}`, `?token=${TOKEN}x`, `?tok=${TOKEN}`]) {
      const res = await get(q);
      expect(res.status, q).toBe(403);
      expect(res.headers.get("set-cookie"), q).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("good token → 200 + signed 30-day httpOnly cookie", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", TOKEN);
    const res = await get(`?token=${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.staff).toBe(true);

    const c = res.cookies.get(STAFF_COOKIE)!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe("lax");
    expect(c.path).toBe("/");
    expect(c.maxAge).toBe(30 * 24 * 60 * 60);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(c.value).not.toContain(TOKEN); // the token itself never goes into the cookie
    expect(verifyStaffCookie(c.value)).toBe(true);
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    // The browser sends it back: staff flags turn on.
    const next = new NextRequest("http://localhost/play", {
      headers: { cookie: `${STAFF_COOKIE}=${c.value}` },
    });
    expect(getRequestFlags(next)).toMatchObject({ staff: true, freeEndless: true, dailyPreview: true });
  });

  it("Secure in production", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", TOKEN);
    vi.stubEnv("NODE_ENV", "production");
    const res = await get(`?token=${TOKEN}`);
    expect(res.cookies.get(STAFF_COOKIE)!.secure).toBe(true);
  });

  it("a tampered cookie from the route is rejected", async () => {
    vi.stubEnv("STAFF_FLAG_TOKEN", TOKEN);
    const res = await get(`?token=${TOKEN}`);
    const value = res.cookies.get(STAFF_COOKIE)!.value;
    const [v, exp, sig] = value.split(".");
    const tampered = [
      `${v}.${Number(exp) + 86_400 * 365}.${sig}`, // extend expiry, keep old sig
      `${v}.${exp}.${sig.split("").reverse().join("")}`, // scrambled sig
      `${v}.${exp}`, // sig stripped
    ];
    for (const t of tampered) {
      expect(verifyStaffCookie(t), t).toBe(false);
      const next = new NextRequest("http://localhost/play", {
        headers: { cookie: `${STAFF_COOKIE}=${t}` },
      });
      expect(getRequestFlags(next).staff, t).toBe(false);
    }
  });
});
