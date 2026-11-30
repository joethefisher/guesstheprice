/**
 * Open House public routes (spec §8): create, preview, ticket. Flag gating (off / staff / on),
 * identity (session vs gtp_pid), name rules, tickets (signed, 10 min, unique jti; single-use is P2, #19), and that no
 * browser-facing response ever carries an answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeRepo, type FakeRepo } from "../../../../../test/open-house-fake";
import { jsonReq, jwtClaims, signedReq, stubOpenHouseEnv, TOKEN_SECRET } from "../../../../../test/open-house-harness";
import { memoryStore } from "@/lib/open-house/store";
import { DEFAULT_SETTINGS } from "@/lib/open-house/protocol";
import { PID_COOKIE, signPid } from "@/lib/identity";
import { signStaffCookie, STAFF_COOKIE } from "@/lib/flags";
import { CODE_ALPHABET } from "@/lib/open-house/codes";

const h = vi.hoisted(() => ({ deps: null as unknown, session: null as null | { user: { id: string } } }));
vi.mock("@/lib/open-house/deps", () => ({ openHouseDeps: () => h.deps }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => h.session) }));

import { POST as createPOST } from "../route";
import { GET as previewGET } from "../[code]/route";
import { POST as ticketPOST } from "../[code]/ticket/route";
import { POST as dealPOST } from "../../internal/open-house/deal/route";

let f: FakeRepo;
let clock = Date.now();
const PID = "a".repeat(32);
const pidCookie = () => `${PID_COOKIE}=${signPid(PID)}`;
const params = (code: string) => ({ params: Promise.resolve({ code }) });

const create = (body?: unknown, cookie?: string) => createPOST(jsonReq("/api/open-house", "POST", body, cookie));
const preview = (code: string, cookie?: string) => previewGET(jsonReq(`/api/open-house/${code}`, "GET", undefined, cookie), params(code));
const ticket = (code: string, body?: unknown, cookie?: string) => ticketPOST(jsonReq(`/api/open-house/${code}/ticket`, "POST", body, cookie), params(code));

beforeEach(() => {
  clock = Date.now();
  stubOpenHouseEnv();
  h.session = null;
  f = fakeRepo({ users: { usr_1: "alice_99" } });
  h.deps = { repo: f.repo, store: memoryStore(() => clock), now: () => clock };
});
afterEach(() => vi.unstubAllEnvs());

describe("flag", () => {
  it("FEATURE_OPEN_HOUSE unset: every public route 404s, staff cookie or not, and touches nothing", async () => {
    stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: undefined, STAFF_FLAG_TOKEN: "s".repeat(40) });
    const staff = `${STAFF_COOKIE}=${signStaffCookie(clock)!.value}`;
    for (const cookie of [undefined, staff]) {
      expect((await create({}, cookie)).status).toBe(404);
      expect((await preview("K7Q4XM", cookie)).status).toBe(404);
      expect((await ticket("K7Q4XM", { name: "Bo" }, cookie)).status).toBe(404);
    }
    expect(f.calls.createOpenHouse).toBe(0);
  });

  it("FEATURE_OPEN_HOUSE=staff: 404 without a valid staff cookie, open with one", async () => {
    stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: "staff", STAFF_FLAG_TOKEN: "s".repeat(40) });
    expect((await create({})).status).toBe(404);
    expect((await create({}, `${STAFF_COOKIE}=v1.9999999999.forged`)).status).toBe(404);
    const staff = `${STAFF_COOKIE}=${signStaffCookie(clock)!.value}`;
    expect((await create({}, staff)).status).toBe(201);
  });

  it("other values are off", async () => {
    for (const v of ["0", "true", "yes", "on", ""]) {
      stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: v });
      expect((await create({})).status).toBe(404);
    }
  });
});

describe("POST /api/open-house (create)", () => {
  it("anonymous: mints gtp_pid, stores hostKey a:<pid>, returns { code, joinUrl } only", async () => {
    const res = await create();
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["code", "joinUrl"]);
    expect(body.code).toMatch(new RegExp(`^[${CODE_ALPHABET}]{6}$`));
    expect(body.joinUrl).toBe(`http://localhost/join/${body.code}`);
    const set = res.cookies.get(PID_COOKIE)!;
    expect(set.httpOnly).toBe(true);
    const pid = set.value.split(".")[0];
    const row = f.openHouses.get(body.code)!;
    expect(row.hostKey).toBe(`a:${pid}`);
    expect(row.createdByUserId).toBeNull();
    expect(row.settings).toEqual({ ...DEFAULT_SETTINGS, env: "production" });
    expect(row.expiresAt.getTime()).toBe(clock + 24 * 3600_000);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("an existing gtp_pid is reused (no new cookie); a session wins over it", async () => {
    const a = await create({}, pidCookie());
    expect(a.cookies.get(PID_COOKIE)).toBeUndefined();
    expect(f.openHouses.get((await a.json()).code)!.hostKey).toBe(`a:${PID}`);
    h.session = { user: { id: "usr_1" } };
    const b = await create({}, pidCookie());
    const row = f.openHouses.get((await b.json()).code)!;
    expect(row).toMatchObject({ hostKey: "u:usr_1", createdByUserId: "usr_1" });
  });

  it("merges settings over the defaults; refuses invalid settings and teams (until P5)", async () => {
    const ok = await create({ settings: { rounds: 10, timerSec: null } });
    expect(f.openHouses.get((await ok.json()).code)!.settings).toEqual({ ...DEFAULT_SETTINGS, rounds: 10, timerSec: null, env: "production" });
    for (const settings of [{ rounds: 0 }, { rounds: 21 }, { timerSec: 12 }, { timerSec: 305 }, { emotes: "yes" }, { bogus: 1 }]) {
      expect((await create({ settings })).status).toBe(400);
    }
    expect(await (await create({ settings: { mode: "teams" } })).json()).toEqual({ error: "teams_unavailable" });
    expect((await create({ other: 1 })).status).toBe(400);
  });

  it("a non-production deployment stamps env: staging (swept after 24 h)", async () => {
    stubOpenHouseEnv({ VERCEL_ENV: "preview" });
    expect(f.openHouses.get((await (await create()).json()).code)!.settings).toMatchObject({ env: "staging" });
  });

  it("retries a code collision, gives up after 5", async () => {
    f.failNextCodes(2);
    expect((await create()).status).toBe(201);
    f.failNextCodes(5);
    expect((await create()).status).toBe(503);
  });

  it("503 when the anonymous cookie can't be signed (AUTH_SECRET unset)", async () => {
    stubOpenHouseEnv({ AUTH_SECRET: undefined });
    expect((await create()).status).toBe(503);
  });
});

describe("GET /api/open-house/[code] (preview)", () => {
  it("returns status, maxPlayers and the signed-in host's username, nothing else", async () => {
    h.session = { user: { id: "usr_1" } };
    const { code } = await (await create()).json();
    h.session = null;
    const res = await preview(code.toLowerCase()); // typing is case-insensitive
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ code, status: "lobby", playerCount: null, maxPlayers: 12, hostName: "alice_99" });
    expect(JSON.stringify(body)).not.toContain("usr_1");
  });

  it("anonymous host → hostName null; unknown/invalid → 404 not_found; expired → 404 ended", async () => {
    const { code } = await (await create()).json();
    expect((await (await preview(code)).json()).hostName).toBeNull();
    expect(await (await preview("ZZZZZZ")).json()).toEqual({ error: "not_found" });
    expect((await preview("O0O0O0")).status).toBe(404);
    f.openHouses.get(code)!.status = "expired";
    expect(await (await preview(code)).json()).toEqual({ error: "ended" });
    const { code: c2 } = await (await create()).json();
    clock += 24 * 3600_000;
    expect((await preview(c2)).status).toBe(404);
  });
});

describe("POST /api/open-house/[code]/ticket", () => {
  let code: string;
  beforeEach(async () => {
    code = (await (await create({}, pidCookie())).json()).code;
  });

  it("anonymous with a name: a 10-minute HS256 ticket bound to {code, playerKey}, host flag for the creator", async () => {
    const res = await ticket(code, { name: "  Bo   Jo " }, pidCookie());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "name", "token", "wsUrl"]);
    expect(body.wsUrl).toBe(`wss://live.example.test/parties/open-house/${code}`);
    expect(body.name).toBe("Bo Jo");
    const c = jwtClaims(body.token);
    expect(c).toMatchObject({ v: 1, code, pk: `a:${PID}`, name: "Bo Jo", si: false, host: true });
    expect((c.exp as number) - (c.iat as number)).toBe(600);
    expect(body.expiresAt).toBe((c.exp as number) * 1000);
    expect(c.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(JSON.parse(Buffer.from(body.token.split(".")[0], "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
  });

  it("every ticket has a fresh jti (for P2 single-use, #19; today only signature + 10 min TTL)", async () => {
    const jtis = new Set<string>();
    for (let i = 0; i < 20; i++) jtis.add(jwtClaims((await (await ticket(code, { name: "Bo" }, pidCookie())).json()).token).jti as string);
    expect(jtis.size).toBe(20);
  });

  it("a guest is not host; a new anonymous visitor gets a gtp_pid cookie", async () => {
    const res = await ticket(code, { name: "Guest" });
    const c = jwtClaims((await res.json()).token);
    expect(c.host).toBeUndefined();
    expect(c.pk).toMatch(/^a:[0-9a-f]{32}$/);
    expect(c.pk).not.toBe(`a:${PID}`);
    expect(res.cookies.get(PID_COOKIE)).toBeDefined();
  });

  it("signed in: defaults to the username, may pick another valid name", async () => {
    h.session = { user: { id: "usr_1" } };
    const a = jwtClaims((await (await ticket(code)).json()).token);
    expect(a).toMatchObject({ pk: "u:usr_1", name: "alice_99", si: true });
    expect(jwtClaims((await (await ticket(code, { name: "Al" })).json()).token).name).toBe("Al");
  });

  it("signed in with a username the name rules refuse: asked for a name (name_required), not refused", async () => {
    f.users.set("usr_2", "admin");
    h.session = { user: { id: "usr_2" } };
    expect(await (await ticket(code)).json()).toEqual({ error: "name_required" });
    expect(jwtClaims((await (await ticket(code, { name: "Ada" })).json()).token)).toMatchObject({ pk: "u:usr_2", name: "Ada" });
    expect(await (await ticket(code, { name: "admin" })).json()).toEqual({ error: "invalid_name", reason: "reserved" });
  });

  it("name rules: required when anonymous, 2–20 allowed chars, blocklist, reserved", async () => {
    expect(await (await ticket(code, {})).json()).toEqual({ error: "name_required" });
    for (const [name, reason] of [["B", "invalid"], ["x".repeat(21), "invalid"], ["<script>", "invalid"], ["Bo😀", "invalid"], ["admin", "reserved"], ["Host", "reserved"], ["sh1thead", "blocked"], ["big ass", "blocked"]] as const) {
      expect(await (await ticket(code, { name })).json()).toEqual({ error: "invalid_name", reason });
    }
    expect((await ticket(code, { name: 7 })).status).toBe(400);
    expect((await ticket(code, { name: "Bo", extra: 1 })).status).toBe(400);
  });

  it("unknown → 404, expired → 404 ended, misconfigured → 503", async () => {
    expect((await ticket("ZZZZZZ", { name: "Bo" })).status).toBe(404);
    f.openHouses.get(code)!.status = "expired";
    expect(await (await ticket(code, { name: "Bo" })).json()).toEqual({ error: "ended" });
    stubOpenHouseEnv({ OPEN_HOUSE_TOKEN_SECRET: undefined });
    expect((await ticket(code, { name: "Bo" })).status).toBe(503);
    stubOpenHouseEnv({ OPEN_HOUSE_TOKEN_SECRET: "too-short" });
    expect((await ticket(code, { name: "Bo" })).status).toBe(503);
    stubOpenHouseEnv({ OPEN_HOUSE_WS_URL: "https://not-a-socket.example" });
    expect((await ticket(code, { name: "Bo" })).status).toBe(503);
  });

  it("TOKEN_SECRET signs the ticket (HMAC-SHA256 over header.payload)", async () => {
    const { token } = await (await ticket(code, { name: "Bo" })).json();
    const [hd, pl, sg] = token.split(".");
    const { createHmac } = await import("node:crypto");
    expect(createHmac("sha256", TOKEN_SECRET).update(`${hd}.${pl}`).digest("base64url")).toBe(sg);
  });
});

describe("no answer in any browser-facing response", () => {
  it("after a deal exists, create / preview / ticket bodies and headers carry no price, address, pin or dealt id", async () => {
    const { code } = await (await create({}, pidCookie())).json();
    const d = await (await dealPOST(signedReq("/api/internal/open-house/deal", { code, seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS }, { nowMs: clock }))).json();
    expect(d.answers).toHaveLength(5);
    const secrets = [
      ...d.answers.map(String),
      ...d.reveal.map((r: { streetAddress: string }) => r.streetAddress),
      ...d.reveal.map((r: { exact: { lat: number } }) => String(r.exact.lat)),
      ...d.listings.map((l: { id: string }) => l.id),
    ];
    const responses = [await create({}, pidCookie()), await preview(code), await ticket(code, { name: "Bo" }, pidCookie()), await ticket(code, {}), await preview("ZZZZZZ")];
    for (const r of responses) {
      const text = (await r.text()) + JSON.stringify([...r.headers.entries()]);
      for (const s of secrets) expect(text).not.toContain(s);
    }
  });
});
