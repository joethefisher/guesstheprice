/** Daily secrets: absent = off (D1 review item 7c: IP_HASH_SALT is a real env var). */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { dailySeedSecret, e2eSecret, ipHashFor, ipHashSalt, isTestRequest } from "../env";
import { clientIpFromHeaders, knownClientIp } from "@/lib/client-ip";

const SALT = "ip-salt-0123456789abcdef";

describe("ipHashFor", () => {
  it("sha256(ip|dailyNumber|salt): stable per day, unlinkable across days", () => {
    const h = ipHashFor("203.0.113.9", 212, { IP_HASH_SALT: SALT });
    expect(h).toBe(createHash("sha256").update(`203.0.113.9|212|${SALT}`).digest("hex"));
    expect(ipHashFor("203.0.113.9", 212, { IP_HASH_SALT: SALT })).toBe(h);
    expect(ipHashFor("203.0.113.9", 213, { IP_HASH_SALT: SALT })).not.toBe(h);
    expect(h).not.toContain("203.0.113.9");
  });

  it("absent or short salt, or unknown IP = no hash (don't store ipHash)", () => {
    expect(ipHashSalt({})).toBeNull();
    expect(ipHashFor("203.0.113.9", 212, {})).toBeNull();
    expect(ipHashFor("203.0.113.9", 212, { IP_HASH_SALT: "short" })).toBeNull();
    expect(ipHashFor(null, 212, { IP_HASH_SALT: SALT })).toBeNull();
  });
});

describe("secrets", () => {
  it("DAILY_SEED_SECRET and E2E_SECRET need >= 32 chars", () => {
    expect(dailySeedSecret({})).toBeNull();
    expect(dailySeedSecret({ DAILY_SEED_SECRET: "x".repeat(31) })).toBeNull();
    expect(dailySeedSecret({ DAILY_SEED_SECRET: ` ${"x".repeat(32)} ` })).toBe("x".repeat(32));
    expect(e2eSecret({ E2E_SECRET: "y".repeat(31) })).toBeNull();
  });

  it("the e2e header counts only with a configured secret and an exact match", () => {
    const env = { E2E_SECRET: "e".repeat(40) };
    expect(isTestRequest("e".repeat(40), env)).toBe(true);
    expect(isTestRequest("e".repeat(39), env)).toBe(false);
    expect(isTestRequest(null, env)).toBe(false);
    expect(isTestRequest("e".repeat(40), {})).toBe(false);
  });
});

describe("client IP", () => {
  const hdrs = (h: Record<string, string>) => new Headers(h);
  it("first x-forwarded-for entry, then x-real-ip, else unknown", () => {
    expect(clientIpFromHeaders(hdrs({ "x-forwarded-for": " 198.51.100.1 , 10.0.0.1" }), {})).toBe("198.51.100.1");
    expect(clientIpFromHeaders(hdrs({ "x-real-ip": "198.51.100.2" }), {})).toBe("198.51.100.2");
    expect(clientIpFromHeaders(hdrs({}), {})).toBe("anonymous");
    expect(knownClientIp(hdrs({}), {})).toBeNull();
    expect(knownClientIp(hdrs({ "x-forwarded-for": "198.51.100.1" }), { RATE_LIMIT_TRUST_FORWARDED: "0" })).toBeNull();
  });
});
