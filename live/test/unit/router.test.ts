import { describe, expect, it } from "vitest";
import { DEV_TOKEN_SECRET, FixedWindowLimiter, ipKey, originAllowed, route, type RouterEnv } from "../../src/router";
import { signTicket, verifyTicket, type TicketClaims } from "../../src/ticket";
import { FuseClient, FuseCounter, type FuseStubNs } from "../../src/fuse";
import { KillSwitch } from "../../src/killswitch";
import { CLOSE } from "../../src/protocol";
import { generateCode, normalizeCode, CODE_ALPHABET } from "../../src/codes";
import { T0 } from "../helpers";

const SECRET = "unit-test-secret";
const ORIGIN = "https://pricetag-9gjyeu5sn-foralice.vercel.app";

const claims = (over: Partial<TicketClaims> = {}): TicketClaims => ({
  v: 1,
  code: "K7Q4XM",
  pk: "a:pid-1",
  name: "Blake",
  si: false,
  iat: Math.floor(T0 / 1000),
  exp: Math.floor(T0 / 1000) + 600,
  ...over,
});

function harness(envOver: Partial<RouterEnv> = {}) {
  const forwarded: Request[] = [];
  const env: RouterEnv = {
    OPEN_HOUSE: {
      idFromName: (n) => `id:${n}`,
      get: (id) => ({
        fetch: async (req) => {
          forwarded.push(req);
          return new Response(`ok ${String(id)}`, { status: 200 });
        },
      }),
    },
    BUILD: "staging",
    ALLOWED_ORIGINS: "https://pricetag-*-foralice.vercel.app,http://localhost:*",
    OPEN_HOUSE_TOKEN_SECRET: SECRET,
    ...envOver,
  };
  const deps = {
    now: () => T0,
    refuseWs: (code: number, reason: string) => new Response(null, { status: 299, headers: { "x-close": String(code), "x-reason": reason } }),
    fuse: new FuseClient(),
    kill: new KillSwitch(),
    limiter: new FixedWindowLimiter(),
  };
  const ws = async (path: string, token?: string, headers: Record<string, string> = {}) =>
    route(
      new Request(`https://gtp-live-staging.kai-lab.workers.dev${path}${token ? `?token=${encodeURIComponent(token)}` : ""}`, {
        headers: { upgrade: "websocket", origin: ORIGIN, "cf-connecting-ip": "203.0.113.9", ...headers },
      }),
      env,
      deps,
    );
  return { env, deps, forwarded, ws };
}

describe("router", () => {
  it("health reports accepting + the protocol version", async () => {
    const h = harness();
    const r = await route(new Request("https://x/health"), h.env, h.deps);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, v: 1, build: "staging", accepting: true });
  });

  it("a valid ticket is forwarded to the code's Durable Object with the verified player", async () => {
    const h = harness();
    const r = await h.ws("/parties/open-house/k7q4xm", await signTicket(claims({ host: true }), SECRET));
    expect(await r.text()).toBe("ok id:K7Q4XM");
    const fwd = h.forwarded[0];
    expect(new URL(fwd.url).pathname).toBe("/ws");
    expect(JSON.parse(fwd.headers.get("x-oh-player")!)).toEqual({ code: "K7Q4XM", pk: "a:pid-1", name: "Blake", si: false, host: true });
    expect(fwd.headers.get("x-oh-accept-new")).toBe("1");
    expect(fwd.headers.get("upgrade")).toBe("websocket");
  });

  it("a forged x-oh-player header from the client is overwritten", async () => {
    const h = harness();
    await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET), { "x-oh-player": JSON.stringify({ pk: "u:admin" }) });
    expect(JSON.parse(h.forwarded[0].headers.get("x-oh-player")!).pk).toBe("a:pid-1");
  });

  it("refusals: bad/expired/other-code ticket → 4001, bad code → 4004, before any DO", async () => {
    const h = harness();
    const expect4001 = async (token: string | undefined) => expect((await h.ws("/parties/open-house/K7Q4XM", token)).headers.get("x-close")).toBe(String(CLOSE.token));
    await expect4001(undefined);
    await expect4001("not.a.jwt");
    await expect4001(await signTicket(claims(), "wrong-secret"));
    await expect4001(await signTicket(claims({ exp: Math.floor(T0 / 1000) - 1 }), SECRET));
    await expect4001(await signTicket(claims({ code: "ABCDEF" }), SECRET));
    await expect4001(await signTicket(claims({ exp: Math.floor(T0 / 1000) + 601 }), SECRET)); // > 10 min lifetime
    const bad = await h.ws("/parties/open-house/K0Q4XM", await signTicket(claims(), SECRET)); // 0 is not in the alphabet
    expect(bad.headers.get("x-close")).toBe(String(CLOSE.gone));
    expect(h.forwarded).toHaveLength(0);
  });

  it("alg=none and tampered payloads are refused", async () => {
    const good = await signTicket(claims(), SECRET);
    const [, p, s] = good.split(".");
    const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    expect((await verifyTicket(`${none}.${p}.`, SECRET, "K7Q4XM", T0)).ok).toBe(false);
    const tampered = Buffer.from(JSON.stringify({ ...claims(), pk: "u:someone-else" })).toString("base64url");
    expect(await verifyTicket(`${good.split(".")[0]}.${tampered}.${s}`, SECRET, "K7Q4XM", T0)).toEqual({ ok: false, reason: "signature" });
    expect((await verifyTicket(good, SECRET, "K7Q4XM", T0)).ok).toBe(true);
  });

  it("Origin allowlist (CSWSH): wrong or missing Origin → 403", async () => {
    const h = harness();
    const t = await signTicket(claims(), SECRET);
    expect((await h.ws("/parties/open-house/K7Q4XM", t, { origin: "https://evil.example" })).status).toBe(403);
    expect((await h.ws("/parties/open-house/K7Q4XM", t, { origin: "https://pricetag-x-otherteam.vercel.app" })).status).toBe(403);
    expect(originAllowed("http://localhost:3000", "http://localhost:*")).toBe(true);
    expect(originAllowed("http://localhost:3000.evil.com", "http://localhost:*")).toBe(false);
    expect(originAllowed("https://pricetag-9gjyeu5sn-foralice.vercel.app", "https://pricetag-*-foralice.vercel.app")).toBe(true);
    expect(originAllowed("https://pricetag-a.b-foralice.vercel.app", "https://pricetag-*-foralice.vercel.app")).toBe(false);
    // `*` is one hyphen-free fragment: no multi-label project names, no branch aliases
    expect(originAllowed("https://pricetag-evil-x-foralice.vercel.app", "https://pricetag-*-foralice.vercel.app")).toBe(false);
    expect(originAllowed("https://pricetag-git-feat-x-foralice.vercel.app", "https://pricetag-*-foralice.vercel.app")).toBe(false);
    expect(originAllowed(null, "http://localhost:*")).toBe(false);
  });

  it("non-upgrade → 426, unknown path → 404", async () => {
    const h = harness();
    expect((await route(new Request("https://x/parties/open-house/K7Q4XM", { headers: { origin: ORIGIN } }), h.env, h.deps)).status).toBe(426);
    expect((await route(new Request("https://x/nope"), h.env, h.deps)).status).toBe(404);
  });

  it("per-IP socket rate limit → 4029 (in-isolate fallback when no binding)", async () => {
    const h = harness({ RL_JOIN_PER_MIN: "3" });
    const t = await signTicket(claims(), SECRET);
    for (let i = 0; i < 3; i++) expect((await h.ws("/parties/open-house/K7Q4XM", t)).status).toBe(200);
    expect((await h.ws("/parties/open-house/K7Q4XM", t)).headers.get("x-close")).toBe(String(CLOSE.rateLimited));
  });

  it("a rate limiting binding is used when present", async () => {
    const h = harness({ RL_JOIN_IP: { limit: async ({ key }) => ({ success: key !== "203.0.113.9" }) } });
    const r = await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET));
    expect(r.headers.get("x-close")).toBe(String(CLOSE.rateLimited));
  });

  it("kill switch ACCEPT_NEW_GAMES=0 → the DO is told not to create new open houses", async () => {
    const h = harness({ ACCEPT_NEW_GAMES: "0" });
    await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET));
    expect(h.forwarded[0].headers.get("x-oh-accept-new")).toBe("0");
    const health = await (await route(new Request("https://x/health"), h.env, h.deps)).json();
    expect(health).toMatchObject({ accepting: false });
  });

  it("kill switch via KV key accept_new_games=0", async () => {
    const h = harness({ LIVE_FLAGS: { get: async (k) => (k === "accept_new_games" ? "0" : null) } });
    await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET));
    expect(h.forwarded[0].headers.get("x-oh-accept-new")).toBe("0");
  });

  it("daily fuse: soft trip (80 %) = no new open houses; hard trip (100 %) = 4503 before any DO", async () => {
    let n = 0;
    const counter = new FuseCounter({ get: async <T,>() => (n ? { day: "2026-11-29", n } : undefined) as T | undefined, put: async (_k, v) => void (n = (v as { n: number }).n) });
    const ns: FuseStubNs = { idFromName: () => "g", get: () => ({ fetch: (r) => counter.fetch(r, T0) }) };
    n = 850; // 85 % of 1000
    const h = harness({ FUSE: ns, FUSE_DAILY_BUDGET: "1000" });
    await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET));
    expect(h.forwarded[0].headers.get("x-oh-accept-new")).toBe("0");
    const h2 = harness({ FUSE: ns, FUSE_DAILY_BUDGET: "800" });
    const r = await h2.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), SECRET));
    expect(r.headers.get("x-close")).toBe(String(CLOSE.break));
    expect(h2.forwarded).toHaveLength(0);
  });

  it("fails closed when deployed with no secret or with the dev secret", async () => {
    for (const env of [{ OPEN_HOUSE_TOKEN_SECRET: undefined }, { OPEN_HOUSE_TOKEN_SECRET: DEV_TOKEN_SECRET }]) {
      const h = harness(env);
      const r = await h.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), DEV_TOKEN_SECRET));
      expect(r.headers.get("x-close")).toBe(String(CLOSE.break));
      expect((await route(new Request("https://x/health"), h.env, h.deps)).status).toBe(503);
    }
    // the dev build may use the dev secret
    const dev = harness({ BUILD: "dev", OPEN_HOUSE_TOKEN_SECRET: DEV_TOKEN_SECRET });
    expect((await dev.ws("/parties/open-house/K7Q4XM", await signTicket(claims(), DEV_TOKEN_SECRET))).status).toBe(200);
  });
});

describe("codes + ip keys", () => {
  it("31-symbol alphabet without 0 O 1 I L; case-insensitive", () => {
    expect(CODE_ALPHABET).toHaveLength(31);
    expect(CODE_ALPHABET).not.toMatch(/[0O1IL]/);
    expect(normalizeCode(" k7q4xm ")).toBe("K7Q4XM");
    expect(normalizeCode("K7Q4X")).toBeNull();
    expect(normalizeCode("K7Q4XO")).toBeNull();
    for (let i = 0; i < 200; i++) expect(normalizeCode(generateCode())).not.toBeNull();
  });

  it("IPv6 keys collapse to the /64", () => {
    expect(ipKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:db8:1:2:bbbb::9")).toBe("2001:db8:1:2::/64");
    expect(ipKey("203.0.113.9")).toBe("203.0.113.9");
  });
});
