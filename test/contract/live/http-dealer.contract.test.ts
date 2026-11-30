/**
 * CONTRACT: the live worker's own client code, run against this app's routes over real HTTP.
 *
 *  - `HttpDealer` (dealer.ts) → POST /api/internal/open-house/{deal,results,status}: its HMAC
 *    signer, its request shapes, and its zod `DealResponse` parse of what the deal returns.
 *  - `verifyTicket` (ticket.ts) on tickets minted by POST /api/open-house/[code]/ticket.
 *
 *  - The status enum: the app's StatusBody must equal the worker's StatusPayload union exactly,
 *    and every member must round-trip through postStatus.
 *
 * The files next to this test are verbatim copies of `live/src/*.ts` (on main since #14);
 * drift.test.ts keeps them equal to `live/src`, so a contract change on either side fails CI here.
 */
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DealerHttpError, HttpDealer, signInternal as workerSign, verifyInternalHmac, type DealRequest, type ResultsPayload, type StatusPayload } from "./dealer";
import { verifyTicket } from "./ticket";
import { DEFAULT_SETTINGS } from "./protocol";
import { fakeRepo, type FakeRepo } from "../../open-house-fake";
import { INTERNAL_SECRET, stubOpenHouseEnv, TOKEN_SECRET } from "../../open-house-harness";
import { memoryStore } from "@/lib/open-house/store";
import { signInternal as appSign, verifyInternalSignature } from "@/lib/open-house/internal-auth";
import { StatusBody } from "@/lib/open-house/results";

const h = vi.hoisted(() => ({ deps: null as unknown, session: null as null | { user: { id: string } } }));
vi.mock("@/lib/open-house/deps", () => ({ openHouseDeps: () => h.deps }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => h.session) }));

import { POST as dealPOST } from "@/app/api/internal/open-house/deal/route";
import { POST as resultsPOST } from "@/app/api/internal/open-house/results/route";
import { POST as statusPOST } from "@/app/api/internal/open-house/status/route";
import { POST as createPOST } from "@/app/api/open-house/route";
import { POST as ticketPOST } from "@/app/api/open-house/[code]/ticket/route";

const ROUTES: Record<string, (r: NextRequest) => Promise<Response>> = {
  "/api/internal/open-house/deal": dealPOST,
  "/api/internal/open-house/results": resultsPOST,
  "/api/internal/open-house/status": statusPOST,
};

let server: Server;
let base = "";
let f: FakeRepo;
let store: ReturnType<typeof memoryStore>;
let CODE = "";

const read = (req: IncomingMessage) =>
  new Promise<string>((res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => res(b));
  });

beforeAll(async () => {
  // A tiny HTTP front for the Next route handlers, so the worker's fetch() really goes over the wire.
  server = createServer(async (req, res) => {
    const body = await read(req);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const route = ROUTES[req.url ?? ""];
    const r = route ? await route(new NextRequest(`http://127.0.0.1${req.url}`, { method: req.method, headers, body })) : new Response(null, { status: 404 });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(async () => {
  stubOpenHouseEnv();
  h.session = null;
  f = fakeRepo({ users: { usr_1: "alice" } });
  store = memoryStore();
  h.deps = { repo: f.repo, store, now: () => Date.now() };
  const res = await createPOST(new NextRequest("http://localhost/api/open-house", { method: "POST" }));
  CODE = (await res.json()).code;
});
afterEach(() => vi.unstubAllEnvs());

/**
 * The dealer's transport: a plain node:http POST. Node's global fetch honours HTTP(S)_PROXY when
 * NODE_USE_ENV_PROXY is set (some dev shells), which breaks loopback calls; everything the
 * worker controls (URL, method, headers, signed body, status handling) is unchanged.
 */
const httpFetch = ((url: string, init: { method: string; headers: Record<string, string>; body: string }) =>
  new Promise((resolve, reject) => {
    const r = httpRequest(url, { method: init.method, headers: init.headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve(new Response(text || null, { status: res.statusCode ?? 0 })));
    });
    r.on("error", reject);
    r.end(init.body);
  })) as unknown as typeof fetch;

const dealer = (o: Partial<ConstructorParameters<typeof HttpDealer>[0]> = {}) => new HttpDealer({ baseUrl: base, secret: INTERNAL_SECRET, fetch: httpFetch, ...o });
const dealReq = (over: Partial<DealRequest> = {}): DealRequest => ({ code: CODE, seq: 1, rounds: 5, excludeListingIds: [], settings: DEFAULT_SETTINGS, ...over });

describe("HMAC parity", () => {
  it("the app's signer and verifier agree byte for byte with the worker's WebCrypto ones", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const body = JSON.stringify(dealReq());
    const w = await workerSign(INTERNAL_SECRET, ts, body);
    expect(appSign(INTERNAL_SECRET, ts, body)).toBe(w);
    expect(verifyInternalSignature(INTERNAL_SECRET, String(ts), w, body, Date.now())).toBe(true);
    expect(await verifyInternalHmac(INTERNAL_SECRET, String(ts), appSign(INTERNAL_SECRET, ts, body), body, Date.now())).toBe(true);
  });
});

describe("HttpDealer → Next internal routes", () => {
  it("deal: the worker's DealResponse parse accepts it; houses, answers and reveal line up", async () => {
    const exclude = ["lst_000", "lst_001"];
    const d = await dealer({ vercelBypass: "bypass" }).deal(dealReq({ excludeListingIds: exclude }));
    expect(d.listings).toHaveLength(5);
    expect(d.listings.map((l) => l.id)).not.toEqual(expect.arrayContaining(exclude));
    const row = f.deals.get(d.openHouseGameId)!;
    expect(d.answers).toEqual(row.answers);
    d.listings.forEach((l, i) => {
      const src = f.listings.get(l.id)!;
      expect(d.reveal[i]).toEqual({ streetAddress: src.streetAddress, exact: { lat: src.lat, lng: src.lng } });
    });
  });

  it("a retried deal for the same seq (new timestamp) returns the same game", async () => {
    const a = await dealer().deal(dealReq());
    const b = await dealer({ now: () => Date.now() + 1_500 }).deal(dealReq());
    expect(b).toEqual(a);
  });

  it("rematch: seq 2 with the used houses excluded passes the worker's own exclusion check", async () => {
    const a = await dealer().deal(dealReq());
    const b = await dealer().deal(dealReq({ seq: 2, excludeListingIds: a.listings.map((l) => l.id) }));
    expect(b.openHouseGameId).not.toBe(a.openHouseGameId);
  });

  it("postResults and postStatus: accepted, persisted, idempotent", async () => {
    const d = await dealer().deal(dealReq({ rounds: 2 }));
    const payload: ResultsPayload = {
      code: CODE,
      seq: 1,
      openHouseGameId: d.openHouseGameId,
      completedAt: Date.now(),
      settings: DEFAULT_SETTINGS,
      players: [
        { playerId: "p1", playerKey: "u:usr_1", name: "alice", signedIn: true, left: false, total: 150, rank: 1, roundScores: [100, 50] },
        { playerId: "p2", playerKey: "a:" + "e".repeat(32), name: "Eve", signedIn: false, left: false, total: 0, rank: 2, roundScores: [0, 0] },
      ],
      rounds: d.listings.map((l, i) => ({
        n: i + 1,
        listingId: l.id,
        actualPrice: d.answers[i],
        results: [
          { playerId: "p1", playerKey: "u:usr_1", guess: i === 0 ? d.answers[0] : Math.round(d.answers[1] * 1.5), score: i === 0 ? 100 : 50, tier: i === 0 ? "expert" : "off", errorPct: i === 0 ? 0 : 0.5, lockMs: 1200 },
          { playerId: "p2", playerKey: "a:" + "e".repeat(32), guess: null, score: 0, tier: null, errorPct: null, lockMs: null },
        ],
      })),
    };
    await dealer().postResults(payload);
    await dealer({ now: () => Date.now() + 1_000 }).postResults(payload);
    expect(f.games).toHaveLength(1); // Eve never guessed
    expect(f.games[0]).toMatchObject({ playerKey: "u:usr_1", userId: "usr_1", totalScore: 150, gameType: "openhouse" });
    await dealer().postStatus({ code: CODE, status: "expired", at: Date.now() });
    expect(f.openHouses.get(CODE)!.status).toBe("expired");
  });

  it("refusals surface as DealerHttpError: wrong secret 401, stale clock 401, dark 404", async () => {
    await expect(dealer({ secret: "w".repeat(40) }).deal(dealReq())).rejects.toMatchObject({ status: 401 });
    await expect(dealer({ now: () => Date.now() - 120_000 }).deal(dealReq())).rejects.toBeInstanceOf(DealerHttpError);
    stubOpenHouseEnv({ FEATURE_OPEN_HOUSE: undefined });
    await expect(dealer().deal(dealReq())).rejects.toMatchObject({ status: 404 });
  });
});

/**
 * The worker's status union, read from its source on main (live/src/dealer.ts `StatusPayload`;
 * it's a TS type, not a zod schema, so there's no runtime value to import). drift.test.ts keeps
 * the vendored dealer.ts equal to this file.
 */
function workerStatuses(): StatusPayload["status"][] {
  const src = readFileSync(path.resolve(__dirname, "../../../live/src/dealer.ts"), "utf8");
  const m = src.match(/export interface StatusPayload \{[^}]*?\bstatus:\s*([^;]+);/);
  if (!m) throw new Error("StatusPayload.status not found in live/src/dealer.ts");
  return m[1].split("|").map((t) => {
    const lit = t.trim().match(/^"([a-z_]+)"$/);
    if (!lit) throw new Error(`unexpected StatusPayload.status member: ${t.trim()}`);
    return lit[1] as StatusPayload["status"];
  });
}

describe("status enum: the app accepts exactly the worker's statuses", () => {
  it("StatusBody.status equals live/src/dealer.ts StatusPayload.status, member for member", () => {
    const worker = workerStatuses();
    expect(worker).toEqual(["lobby", "playing", "finished", "expired"]); // the parse itself works
    expect([...StatusBody.shape.status.options].sort()).toEqual([...worker].sort());
  });

  it("HttpDealer.postStatus: every worker status is accepted and persisted, in lifecycle order", async () => {
    for (const status of workerStatuses()) {
      await dealer().postStatus({ code: CODE, status, at: Date.now() });
      expect(f.openHouses.get(CODE)!.status).toBe(status);
    }
    // expired is terminal: a late update is accepted (200) and ignored
    await dealer().postStatus({ code: CODE, status: "playing", at: Date.now() - 5_000 });
    expect(f.openHouses.get(CODE)!.status).toBe("expired");
  });
});

describe("tickets → the worker's verifyTicket", () => {
  const mint = async (body: unknown, cookie?: string) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cookie) headers.cookie = cookie;
    const res = await ticketPOST(new NextRequest(`http://localhost/api/open-house/${CODE}/ticket`, { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ code: CODE }) });
    return res.json() as Promise<{ token: string; wsUrl: string }>;
  };

  it("accepts our ticket for the code and yields the player the DO will seat", async () => {
    h.session = { user: { id: "usr_1" } };
    const { token, wsUrl } = await mint({});
    expect(new URL(wsUrl).pathname).toBe(`/parties/open-house/${CODE}`);
    const now = Date.now();
    const r = await verifyTicket(token, TOKEN_SECRET, CODE, now);
    expect(r).toEqual({ ok: true, player: { code: CODE, pk: "u:usr_1", name: "alice", si: true, host: false } });
  });

  it("the creator is seated as host", async () => {
    const created = await createPOST(new NextRequest("http://localhost/api/open-house", { method: "POST" }));
    const cookie = created.headers.get("set-cookie")!.split(";")[0];
    const code = (await created.json()).code;
    const res = await ticketPOST(
      new NextRequest(`http://localhost/api/open-house/${code}/ticket`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ name: "Hosty" }) }),
      { params: Promise.resolve({ code }) },
    );
    const r = await verifyTicket((await res.json()).token, TOKEN_SECRET, code, Date.now());
    expect(r).toMatchObject({ ok: true, player: { host: true, si: false, name: "Hosty" } });
  });

  it("is refused for another code, after 10 minutes, with another secret, or tampered", async () => {
    const { token } = await mint({ name: "Bo" });
    const now = Date.now();
    expect(await verifyTicket(token, TOKEN_SECRET, "ABCDEF", now)).toEqual({ ok: false, reason: "code" });
    expect(await verifyTicket(token, TOKEN_SECRET, CODE, now + 601_000)).toEqual({ ok: false, reason: "expired" });
    expect(await verifyTicket(token, "z".repeat(40), CODE, now)).toEqual({ ok: false, reason: "signature" });
    const [hd, pl, sg] = token.split(".");
    const forged = JSON.parse(Buffer.from(pl, "base64url").toString());
    forged.host = true;
    expect(await verifyTicket(`${hd}.${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sg}`, TOKEN_SECRET, CODE, now)).toEqual({ ok: false, reason: "signature" });
  });
});
