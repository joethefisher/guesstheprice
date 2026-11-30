import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import {
  PID_COOKIE,
  PID_MAX_AGE_SECONDS,
  ensurePid,
  mintPid,
  playerKeyFor,
  readPid,
  signPid,
  verifyPidCookie,
} from "@/lib/identity";

const SECRET = "test-auth-secret-0123456789abcdef";

function reqWith(cookieValue?: string) {
  const headers = new Headers();
  if (cookieValue !== undefined) headers.set("cookie", `${PID_COOKIE}=${cookieValue}`);
  return new NextRequest("http://localhost/api/daily/attempt", { method: "POST", headers });
}

/** Simulates the browser: echo back whatever Set-Cookie the response wrote. */
function cookieFrom(res: NextResponse): string | undefined {
  return res.cookies.get(PID_COOKIE)?.value;
}

describe("gtp_pid identity", () => {
  beforeEach(() => vi.stubEnv("AUTH_SECRET", SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it("mints 128-bit hex pids", () => {
    const a = mintPid();
    const b = mintPid();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  it("mints a cookie when none is present: httpOnly, SameSite=Lax, path /, 400 days", () => {
    const res = NextResponse.json({});
    const { pid, minted } = ensurePid(reqWith(), res);
    expect(minted).toBe(true);
    expect(pid).toMatch(/^[0-9a-f]{32}$/);

    const c = res.cookies.get(PID_COOKIE)!;
    expect(c.value).toBe(signPid(pid));
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe("lax");
    expect(c.path).toBe("/");
    expect(c.maxAge).toBe(PID_MAX_AGE_SECONDS);

    const header = res.headers.get("set-cookie")!;
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=lax/i);
    expect(header).toContain(`Max-Age=${400 * 24 * 60 * 60}`);
  });

  it("is Secure in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = NextResponse.json({});
    ensurePid(reqWith(), res);
    expect(res.cookies.get(PID_COOKIE)!.secure).toBe(true);
    expect(res.headers.get("set-cookie")!).toMatch(/Secure/);
  });

  it("is minted once and stays stable: the returned cookie yields the same pid, no new Set-Cookie", () => {
    const first = NextResponse.json({});
    const { pid } = ensurePid(reqWith(), first);
    const cookie = cookieFrom(first)!;

    for (let i = 0; i < 3; i++) {
      const res = NextResponse.json({});
      const again = ensurePid(reqWith(cookie), res);
      expect(again).toEqual({ pid, minted: false });
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(readPid(reqWith(cookie))).toBe(pid);
  });

  it("rejects forged, unsigned and malformed cookies and re-issues a fresh pid", () => {
    const pid = mintPid();
    const good = signPid(pid);
    const sig = good.split(".")[1];
    const otherPid = mintPid();
    const forged = [
      pid, // unsigned
      `${pid}.`, // empty signature
      `${pid}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, // signature edited
      `${otherPid}.${sig}`, // pid swapped, old signature
      signPid(pid, "some-other-secret"), // signed with a different key
      `${pid.toUpperCase()}.${sig}`, // not lowercase hex
      `${pid}00.${sig}`, // wrong length
      `.${sig}`,
      "garbage",
    ];
    for (const value of forged) {
      expect(verifyPidCookie(value), value).toBeNull();
      const res = NextResponse.json({});
      const out = ensurePid(reqWith(value), res);
      expect(out.minted, value).toBe(true);
      expect(out.pid).not.toBe(pid);
      expect(verifyPidCookie(cookieFrom(res))).toBe(out.pid);
    }
  });

  it("fails closed without AUTH_SECRET: nothing verifies, and minting throws", () => {
    const value = signPid(mintPid());
    vi.stubEnv("AUTH_SECRET", "");
    expect(verifyPidCookie(value)).toBeNull();
    expect(() => ensurePid(reqWith(), NextResponse.json({}))).toThrow(/AUTH_SECRET/);
  });

  it("a rotated AUTH_SECRET invalidates old pids", () => {
    const value = signPid(mintPid());
    vi.stubEnv("AUTH_SECRET", "rotated-secret-abcdefabcdefabcdef");
    expect(verifyPidCookie(value)).toBeNull();
  });
});

describe("playerKeyFor", () => {
  it("signed-in users key by user id, even with a pid cookie", () => {
    expect(playerKeyFor({ userId: "cuid123", pid: "a".repeat(32) })).toBe("u:cuid123");
  });

  it("anonymous players key by pid", () => {
    expect(playerKeyFor({ userId: null, pid: "b".repeat(32) })).toBe(`a:${"b".repeat(32)}`);
  });

  it("no identity → null", () => {
    expect(playerKeyFor({})).toBeNull();
    expect(playerKeyFor({ userId: "", pid: "" })).toBeNull();
  });
});
