import { describe, it, expect, vi, afterEach } from "vitest";
import { CODE_ALPHABET, generateCode, normalizeCode } from "../codes";
import { isBlockedName, validateDisplayName } from "../names";
import { internalSecret, liveWsOrigin, openHouseFlag, openHousePublicOn, tokenSecret } from "../config";
import { JtiLedger, mintTicket, signTicket, TICKET_LIFETIME_S } from "../ticket";
import { activeKey, memoryStore, upstashStore, type RedisLike } from "../store";
import { capPerState, dailyDatesAround, dateETAtMs } from "../deal";
import { signStaffCookie, STAFF_COOKIE } from "@/lib/flags";

afterEach(() => vi.unstubAllEnvs());

describe("codes", () => {
  it("6 chars from the 31-symbol alphabet without 0 O 1 I L; normalize is case-insensitive", () => {
    expect(CODE_ALPHABET).toHaveLength(31);
    for (const ch of "0O1IL") expect(CODE_ALPHABET).not.toContain(ch);
    for (let i = 0; i < 200; i++) expect(generateCode()).toMatch(new RegExp(`^[${CODE_ALPHABET}]{6}$`));
    expect(normalizeCode(" k7q4xm ")).toBe("K7Q4XM");
    expect(normalizeCode("K7Q4X")).toBeNull();
    expect(normalizeCode("K7Q4X0")).toBeNull();
    expect(normalizeCode(null)).toBeNull();
  });
});

describe("names", () => {
  it("accepts 2–20 letters/digits/space/._-, collapses whitespace", () => {
    expect(validateDisplayName("  Zoë  O'Neil")).toEqual({ ok: false, reason: "invalid" }); // apostrophe not allowed
    expect(validateDisplayName("  Zoë   Q.  ")).toEqual({ ok: true, name: "Zoë Q." });
    expect(validateDisplayName("李小龙")).toEqual({ ok: true, name: "李小龙" });
    expect(validateDisplayName("x")).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateDisplayName("x".repeat(21))).toMatchObject({ ok: false });
    expect(validateDisplayName(42)).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("blocks slurs/profanity incl. leetspeak and spacing, not innocent words that contain them", () => {
    for (const bad of ["fuck", "Fu_ck", "f u c k", "sh1t", "b1tch face", "big ass", "a.s.s", "N4zi", "c0ck", "Scunthorpe cunt"]) {
      expect(isBlockedName(bad), bad).toBe(true);
    }
    for (const ok of ["Cassandra", "Grape Ape", "Peacock", "Essex", "Torpedo", "Scunthorpe", "Dick", "Hancock", "Shiitake", "The therapist"]) {
      expect(isBlockedName(ok), ok).toBe(false);
    }
  });

  it("reserves names that impersonate the site or the host role", () => {
    for (const r of ["admin", "Host", "GuessThePrice", "staff", "SYSTEM"]) expect(validateDisplayName(r)).toMatchObject({ ok: false, reason: "reserved" });
  });
});

describe("flag and secrets", () => {
  it("FEATURE_OPEN_HOUSE: only '1' and 'staff' turn it on", () => {
    expect(openHouseFlag({})).toBe("off");
    expect(openHouseFlag({ FEATURE_OPEN_HOUSE: "1" })).toBe("on");
    expect(openHouseFlag({ FEATURE_OPEN_HOUSE: " staff " })).toBe("staff");
    for (const v of ["0", "true", "on", "STAFF", ""]) expect(openHouseFlag({ FEATURE_OPEN_HOUSE: v })).toBe("off");
  });

  it("staff mode needs a valid staff cookie for the public routes", () => {
    const env = { FEATURE_OPEN_HOUSE: "staff", STAFF_FLAG_TOKEN: "s".repeat(40) };
    const now = Date.now();
    const cookie = signStaffCookie(now, env)!.value;
    const req = (v?: string) => ({ cookies: { get: (n: string) => (n === STAFF_COOKIE && v ? { value: v } : undefined) } });
    expect(openHousePublicOn(req(), env, now)).toBe(false);
    expect(openHousePublicOn(req(cookie), env, now)).toBe(true);
    expect(openHousePublicOn(req(cookie), { ...env, FEATURE_OPEN_HOUSE: undefined }, now)).toBe(false);
  });

  it("secrets shorter than 32 chars count as unset; the ws URL must be ws(s)", () => {
    expect(internalSecret({ OPEN_HOUSE_INTERNAL_SECRET: "x".repeat(31) })).toBeNull();
    expect(internalSecret({ OPEN_HOUSE_INTERNAL_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
    expect(tokenSecret({})).toBeNull();
    expect(liveWsOrigin({ OPEN_HOUSE_WS_URL: "wss://live.guesstheprice.ai/" })).toBe("wss://live.guesstheprice.ai");
    expect(liveWsOrigin({ OPEN_HOUSE_WS_URL: "https://live.guesstheprice.ai" })).toBeNull();
    expect(liveWsOrigin({ OPEN_HOUSE_WS_URL: "nope" })).toBeNull();
  });
});

describe("tickets", () => {
  const S = "t".repeat(40);
  it("10-minute lifetime, unique jti, host only when set, rejects a malformed playerKey", () => {
    const now = 1_800_000_000_000;
    const a = mintTicket({ code: "K7Q4XM", pk: "a:" + "f".repeat(32), name: "Bo", signedIn: false, host: false }, S, now);
    const b = mintTicket({ code: "K7Q4XM", pk: "u:abc", name: "Al", signedIn: true, host: true }, S, now);
    expect(a.claims.exp - a.claims.iat).toBe(TICKET_LIFETIME_S);
    expect(a.claims.jti).not.toBe(b.claims.jti);
    expect("host" in a.claims).toBe(false);
    expect(b.claims.host).toBe(true);
    expect(() => signTicket({ ...a.claims, pk: "x:bad" }, S)).toThrow();
    expect(() => signTicket({ ...a.claims, pk: "u:has space" }, S)).toThrow();
  });

  it("JtiLedger: a ticket is accepted once; entries expire with the ticket; survives JSON", () => {
    const l = new JtiLedger();
    expect(l.use("j1", 1_000, 900)).toBe(true);
    expect(l.use("j1", 1_000, 901)).toBe(false); // replay
    expect(l.use("j2", 950, 901)).toBe(true);
    const restored = new JtiLedger(JSON.parse(JSON.stringify(l)));
    expect(restored.use("j1", 1_000, 902)).toBe(false); // still spent after a hibernation round-trip
    restored.prune(1_001);
    expect(restored.size).toBe(0);
    expect(restored.use("", 2_000, 1_001)).toBe(false);
  });
});

describe("store semantics (memory; the Upstash adapter runs the same rules as Lua)", () => {
  it("claims are exclusive per listing, idempotent for the holder, released only by the holder, and expire", async () => {
    let t = 0;
    const s = memoryStore(() => t);
    expect(await s.claimListings(["a", "b", "c"], "g1", 2)).toEqual(["a", "b"]);
    expect(await s.claimListings(["a", "b", "c", "d"], "g2", 3)).toEqual(["c", "d"]);
    expect(await s.claimListings(["a", "b"], "g1", 2)).toEqual(["a", "b"]); // re-deal refresh
    expect(await s.releaseListings(["a", "b", "c"], "g1")).toBe(2); // c belongs to g2
    expect([...(await s.activeListings(["a", "b", "c", "d"]))]).toEqual(["c", "d"]);
    t += 6 * 3600_000;
    expect((await s.activeListings(["c", "d"])).size).toBe(0);
  });

  it("firstUse is true once per key within its TTL", async () => {
    let t = 0;
    const s = memoryStore(() => t);
    expect(await s.firstUse("k", 10)).toBe(true);
    expect(await s.firstUse("k", 10)).toBe(false);
    t += 10_001;
    expect(await s.firstUse("k", 10)).toBe(true);
  });

  it("the Upstash adapter sends the oh:active keys and maps the claimed indexes back", async () => {
    const calls: unknown[][] = [];
    const redis: RedisLike = {
      async eval(script, keys, args) {
        calls.push([script.includes("table.insert") ? "claim" : "release", keys, args]);
        return script.includes("table.insert") ? [1, 3] : 2;
      },
      async mget(...keys) {
        calls.push(["mget", keys]);
        return [null, "g1"];
      },
      async set(key, value, opts) {
        calls.push(["set", key, value, opts]);
        return "OK";
      },
    };
    const s = upstashStore(redis);
    expect(await s.claimListings(["a", "b", "c"], "g1", 2, 60)).toEqual(["a", "c"]);
    expect(await s.releaseListings(["a", "c"], "g1")).toBe(2);
    expect([...(await s.activeListings(["a", "b"]))]).toEqual(["b"]);
    expect(await s.firstUse("oh:sig:x", 180)).toBe(true);
    expect(calls).toEqual([
      ["claim", [activeKey("a"), activeKey("b"), activeKey("c")], ["g1", "60", "2"]],
      ["release", [activeKey("a"), activeKey("c")], ["g1"]],
      ["mget", [activeKey("a"), activeKey("b")]],
      ["set", "oh:sig:x", "1", { nx: true, ex: 180 }],
    ]);
    expect(await s.claimListings([], "g1", 2)).toEqual([]);
  });
});

describe("deal helpers", () => {
  it("caps houses per state, keeping order", () => {
    const pool = ["TX", "TX", "CA", "TX", "CA", "CA", "NY"].map((state, i) => ({ id: `l${i}`, state }));
    expect(capPerState(pool).map((p) => p.id)).toEqual(["l0", "l1", "l2", "l4", "l6"]);
  });

  it("daily dates are yesterday/today/tomorrow in America/New_York", () => {
    // 2026-12-01 03:30 UTC = 2026-11-30 22:30 ET
    const ms = Date.UTC(2026, 11, 1, 3, 30);
    expect(dateETAtMs(ms)).toBe("2026-11-30");
    expect(dailyDatesAround(ms)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
  });
});
