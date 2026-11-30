/**
 * Dealer contract. HttpDealer is exercised against a real local HTTP server that plays the
 * Next side of spec §8 (P1): it checks the HMAC with `verifyInternalHmac` (the reference the
 * Next routes must match) and answers like the deal/results/status routes will.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DealResponse, HttpDealer, signInternal, verifyInternalHmac, type DealRequest, type ResultsPayload } from "../../src/dealer";
import { HOUSES, fixtureDealer, dealFrom } from "../helpers";
import { DEFAULT_SETTINGS } from "../../src/protocol";

const SECRET = "internal-test-secret";
let server: Server;
let base = "";
const seen: { path: string; ok: boolean; body: unknown; bypass?: string }[] = [];
let mode: "ok" | "bad-shape" | "excluded" | "500" = "ok";

const read = (req: IncomingMessage) =>
  new Promise<string>((res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => res(b));
  });

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await read(req);
    const ok = await verifyInternalHmac(SECRET, req.headers["x-oh-timestamp"] as string, req.headers["x-oh-signature"] as string, body, Date.now());
    seen.push({ path: req.url!, ok, body: JSON.parse(body || "null"), bypass: req.headers["x-vercel-protection-bypass"] as string | undefined });
    if (!ok) {
      res.writeHead(401).end();
      return;
    }
    if (mode === "500") {
      res.writeHead(500).end();
      return;
    }
    if (req.url === "/api/internal/open-house/deal") {
      const r = JSON.parse(body) as DealRequest;
      const d = dealFrom(HOUSES, { rounds: r.rounds, excludeListingIds: mode === "excluded" ? [] : r.excludeListingIds }, "ohg_http");
      const out = mode === "bad-shape" ? { ...d, reveal: undefined } : d;
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const req = (over: Partial<DealRequest> = {}): DealRequest => ({ code: "K7Q4XM", seq: 1, rounds: 3, excludeListingIds: [], settings: DEFAULT_SETTINGS, ...over });

describe("HMAC", () => {
  it("signs timestamp.body; verifies within ±60 s, constant-time, rejects tampering", async () => {
    const now = Date.now();
    const ts = Math.floor(now / 1000);
    const body = JSON.stringify({ a: 1 });
    const sig = await signInternal(SECRET, ts, body);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifyInternalHmac(SECRET, String(ts), sig, body, now)).toBe(true);
    expect(await verifyInternalHmac(SECRET, String(ts), sig, body + " ", now)).toBe(false);
    expect(await verifyInternalHmac("other", String(ts), sig, body, now)).toBe(false);
    expect(await verifyInternalHmac(SECRET, String(ts), sig, body, now + 61_000)).toBe(false);
    expect(await verifyInternalHmac(SECRET, String(ts), sig, body, now - 61_000)).toBe(false);
    expect(await verifyInternalHmac(SECRET, null, sig, body, now)).toBe(false);
    expect(await verifyInternalHmac(SECRET, String(ts), "zz", body, now)).toBe(false);
  });
});

describe("HttpDealer against a mock Next server", () => {
  it("deal: signed POST to /api/internal/open-house/deal, validated response", async () => {
    mode = "ok";
    const d = new HttpDealer({ baseUrl: base, secret: SECRET, vercelBypass: "bypass-token" });
    const exclude = [HOUSES[0].listing.id];
    const deal = await d.deal(req({ excludeListingIds: exclude }));
    expect(deal.listings).toHaveLength(3);
    expect(deal.answers).toHaveLength(3);
    expect(deal.listings.map((l) => l.id)).not.toContain(exclude[0]);
    const last = seen[seen.length - 1];
    expect(last).toMatchObject({ path: "/api/internal/open-house/deal", ok: true, bypass: "bypass-token", body: { code: "K7Q4XM", seq: 1, rounds: 3, excludeListingIds: exclude } });
  });

  it("results and status are signed POSTs too", async () => {
    mode = "ok";
    const d = new HttpDealer({ baseUrl: base, secret: SECRET });
    const payload: ResultsPayload = { code: "K7Q4XM", seq: 1, openHouseGameId: "ohg", completedAt: 1, settings: DEFAULT_SETTINGS, players: [], rounds: [], env: "staging" };
    await d.postResults(payload);
    await d.postStatus({ code: "K7Q4XM", status: "expired", at: 1 });
    expect(seen.slice(-2).map((s) => [s.path, s.ok])).toEqual([
      ["/api/internal/open-house/results", true],
      ["/api/internal/open-house/status", true],
    ]);
  });

  it("a wrong secret is refused by the receiver (401 → DealerHttpError)", async () => {
    mode = "ok";
    const d = new HttpDealer({ baseUrl: base, secret: "not-the-secret" });
    await expect(d.deal(req())).rejects.toThrow(/401/);
    expect(seen[seen.length - 1].ok).toBe(false);
  });

  it("a stale clock (> 60 s) is refused", async () => {
    mode = "ok";
    const d = new HttpDealer({ baseUrl: base, secret: SECRET, now: () => Date.now() - 120_000 });
    await expect(d.deal(req())).rejects.toThrow(/401/);
  });

  it("refuses malformed deals, excluded listings, server errors", async () => {
    const d = new HttpDealer({ baseUrl: base, secret: SECRET });
    mode = "bad-shape";
    await expect(d.deal(req())).rejects.toThrow();
    mode = "excluded";
    await expect(d.deal(req({ excludeListingIds: [HOUSES[0].listing.id] }))).rejects.toThrow(/excluded/);
    mode = "500";
    await expect(d.deal(req())).rejects.toThrow(/500/);
    mode = "ok";
  });
});

describe("FixtureDealer", () => {
  it("deals N distinct houses, honours exclusions, never repeats on rematch", async () => {
    const d = fixtureDealer();
    const first = await d.deal(req({ rounds: 5 }));
    expect(DealResponse.safeParse(first).success).toBe(true);
    expect(new Set(first.listings.map((l) => l.id)).size).toBe(5);
    const second = await d.deal(req({ seq: 2, rounds: 5, excludeListingIds: first.listings.map((l) => l.id) }));
    expect(second.listings.some((l) => first.listings.some((f) => f.id === l.id))).toBe(false);
  });

  it("answers match the fixture houses (server-only data)", async () => {
    const d = fixtureDealer();
    const deal = await d.deal(req({ rounds: 4 }));
    deal.listings.forEach((l, i) => {
      const h = HOUSES.find((x) => x.listing.id === l.id)!;
      expect(deal.answers[i]).toBe(h.answer);
      expect(deal.reveal[i].streetAddress).toBe(h.streetAddress);
    });
  });
});
