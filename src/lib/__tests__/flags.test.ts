import { describe, it, expect, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  STAFF_COOKIE,
  STAFF_COOKIE_MAX_AGE_SECONDS,
  getFlags,
  getRequestFlags,
  isSevenHouseDay,
  parseDaily7StartNumber,
  signStaffCookie,
  staffToken,
  verifyStaffCookie,
} from "@/lib/flags";

const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef"; // 48 chars
const NOW = Date.UTC(2026, 10, 29, 20, 0, 0);
const DAY_MS = 86_400_000;

describe("flags defaults (every env var absent)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("everything is off with an empty env", () => {
    expect(getFlags({ env: {} })).toEqual({
      daily7StartNumber: null,
      freeEndless: false,
      staff: false,
      dailyPreview: false,
    });
  });

  it("everything is off with the real process.env when the flag vars are unset", () => {
    vi.stubEnv("DAILY7_START_NUMBER", undefined);
    vi.stubEnv("FEATURE_FREE_ENDLESS", undefined);
    vi.stubEnv("STAFF_FLAG_TOKEN", undefined);
    expect(process.env.DAILY7_START_NUMBER).toBeUndefined();
    expect(getFlags()).toEqual({
      daily7StartNumber: null,
      freeEndless: false,
      staff: false,
      dailyPreview: false,
    });
  });

  it("no day is seven-house while DAILY7_START_NUMBER is unset (today is #204)", () => {
    const flags = getFlags({ env: {} });
    for (const n of [1, 204, 205, 999_999, 1_000_204]) {
      expect(isSevenHouseDay(n, flags)).toBe(false);
    }
  });

  it("a staff cookie is ignored while STAFF_FLAG_TOKEN is unset", () => {
    const signed = signStaffCookie(NOW, { STAFF_FLAG_TOKEN: TOKEN })!;
    expect(getFlags({ env: {}, staffCookie: signed.value, nowMs: NOW }).staff).toBe(false);
    expect(signStaffCookie(NOW, {})).toBeNull();
  });
});

describe("DAILY7_START_NUMBER", () => {
  it.each([
    ["210", 210],
    [" 210 ", 210],
    ["1", 1],
    ["999999", 999_999],
  ])("parses %j as %i", (raw, n) => {
    expect(parseDaily7StartNumber(raw)).toBe(n);
  });

  it.each(["", "0", "-5", "1.5", "2e3", "abc", "210abc", "1000000", "0210"])(
    "treats %j as unset (never)",
    (raw) => {
      expect(parseDaily7StartNumber(raw)).toBeNull();
    },
  );

  it("is global per day: days >= start run seven-house", () => {
    const flags = getFlags({ env: { DAILY7_START_NUMBER: "210" } });
    expect(isSevenHouseDay(209, flags)).toBe(false);
    expect(isSevenHouseDay(210, flags)).toBe(true);
    expect(isSevenHouseDay(211, flags)).toBe(true);
  });
});

describe("FEATURE_FREE_ENDLESS", () => {
  it.each([
    ["1", true],
    ["0", false],
    ["true", false],
    ["", false],
  ])("%j → freeEndless %s", (raw, on) => {
    expect(getFlags({ env: { FEATURE_FREE_ENDLESS: raw } }).freeEndless).toBe(on);
  });
});

describe("staff cookie", () => {
  const env = { STAFF_FLAG_TOKEN: TOKEN };

  it("a fresh cookie verifies and turns on staff, preview and free endless", () => {
    const signed = signStaffCookie(NOW, env)!;
    expect(signed.expiresAt.getTime()).toBe(NOW + STAFF_COOKIE_MAX_AGE_SECONDS * 1000);
    expect(verifyStaffCookie(signed.value, NOW, env)).toBe(true);
    expect(getFlags({ env, staffCookie: signed.value, nowMs: NOW })).toEqual({
      daily7StartNumber: null,
      freeEndless: true,
      staff: true,
      dailyPreview: true,
    });
  });

  it("expires after 30 days", () => {
    const signed = signStaffCookie(NOW, env)!;
    expect(verifyStaffCookie(signed.value, NOW + 29 * DAY_MS, env)).toBe(true);
    expect(verifyStaffCookie(signed.value, NOW + 30 * DAY_MS, env)).toBe(false);
  });

  it("rejects tampered cookies", () => {
    const { value } = signStaffCookie(NOW, env)!;
    const [v, exp, sig] = value.split(".");
    const flip = (s: string) => s.slice(0, -1) + (s.endsWith("A") ? "B" : "A");
    const tampered = [
      `${v}.${exp}.${flip(sig)}`, // signature edited
      `${v}.${Number(exp) - 1}.${sig}`, // expiry edited, old signature
      `v2.${exp}.${sig}`, // version edited
      `${v}.${exp}`, // signature stripped
      `${v}.${exp}.${sig}.x`, // extra segment
      `${v}.${exp}.`, // empty signature
      "staff", // unsigned
      "",
    ];
    for (const t of tampered) {
      expect(verifyStaffCookie(t, NOW, env), t).toBe(false);
      expect(getFlags({ env, staffCookie: t, nowMs: NOW }).staff, t).toBe(false);
    }
  });

  it("rejects a far-future expiry even if it were signed (defence in depth)", () => {
    const forged = signStaffCookie(NOW + 365 * DAY_MS, env)!;
    expect(verifyStaffCookie(forged.value, NOW, env)).toBe(false);
  });

  it("rotating STAFF_FLAG_TOKEN revokes existing cookies", () => {
    const { value } = signStaffCookie(NOW, env)!;
    const rotated = { STAFF_FLAG_TOKEN: "f".repeat(48) };
    expect(verifyStaffCookie(value, NOW, rotated)).toBe(false);
  });

  it("a token shorter than 32 chars counts as unset", () => {
    expect(staffToken({ STAFF_FLAG_TOKEN: "short-token" })).toBeNull();
    expect(staffToken({ STAFF_FLAG_TOKEN: "x".repeat(31) })).toBeNull();
    expect(staffToken({ STAFF_FLAG_TOKEN: "x".repeat(32) })).toBe("x".repeat(32));
    expect(staffToken({ STAFF_FLAG_TOKEN: `  ${TOKEN}\n` })).toBe(TOKEN);
  });

  it("getRequestFlags reads the gtp_staff cookie from the request", () => {
    const { value } = signStaffCookie(Date.now(), env)!;
    const withCookie = new NextRequest("http://localhost/play", {
      headers: { cookie: `${STAFF_COOKIE}=${value}` },
    });
    const without = new NextRequest("http://localhost/play");
    expect(getRequestFlags(withCookie, env).staff).toBe(true);
    expect(getRequestFlags(without, env).staff).toBe(false);
  });
});
