/**
 * Multi-client integration over real WebSockets (wrangler dev locally, or LIVE_URL = staging):
 * three clients play a 3-round game to the end. Round 1 reveals early (everyone locked), round 2
 * has a client drop mid-round and reconnect to the snapshot (its locked guess kept), round 3 is
 * revealed by the Durable Object alarm when the 10 s timer expires. Every frame on the wire is
 * validated against the protocol, and no frame before a reveal carries that round's answer.
 */
import { afterAll, describe, expect, inject, it } from "vitest";
import WebSocket from "ws";
import { ServerMsg, CLOSE } from "../../src/protocol";
import { signTicket } from "../../src/ticket";
import { generateCode } from "../../src/codes";

const BASE = inject("liveUrl");
const SECRET = inject("tokenSecret");
const LOCAL = inject("local");
const WS_BASE = BASE.replace(/^http/, "ws");
const ORIGIN = "http://localhost:3000";

type Msg = ServerMsg;
const open: Client[] = [];

class Client {
  ws!: WebSocket;
  frames: { at: number; msg: Msg; raw: string }[] = [];
  heartbeats = 0;
  closed: { code: number; reason: string } | null = null;
  invalid: string[] = [];
  private waiters: (() => void)[] = [];

  static async connect(code: string, pk: string, name: string, opts: { host?: boolean; token?: string; origin?: string } = {}): Promise<Client> {
    const c = new Client();
    const now = Math.floor(Date.now() / 1000);
    const token = opts.token ?? (await signTicket({ v: 1, code, pk, name, si: pk.startsWith("u:"), host: opts.host, iat: now, exp: now + 600 }, SECRET));
    c.ws = new WebSocket(`${WS_BASE}/parties/open-house/${code}?token=${encodeURIComponent(token)}`, { headers: { origin: opts.origin ?? ORIGIN } });
    c.ws.on("message", (d) => {
      const raw = d.toString();
      if (raw === "h") {
        c.heartbeats++;
        c.wake();
        return;
      }
      const parsed = ServerMsg.safeParse(JSON.parse(raw));
      if (!parsed.success) c.invalid.push(raw);
      c.frames.push({ at: Date.now(), msg: JSON.parse(raw) as Msg, raw });
      c.wake();
    });
    c.ws.on("close", (code, reason) => {
      c.closed = { code, reason: reason.toString() };
      c.wake();
    });
    c.ws.on("error", () => c.wake());
    open.push(c);
    return c;
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }

  async until<T>(pick: () => T | undefined | null | false, what: string, ms = 20_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout waiting for ${what}; last frames: ${this.frames.slice(-4).map((f) => f.raw.slice(0, 160)).join(" | ")}; closed=${JSON.stringify(this.closed)}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 250);
      });
    }
  }

  next<T extends Msg["type"]>(type: T, pred: (m: Extract<Msg, { type: T }>) => boolean = () => true, ms?: number) {
    return this.until(() => this.frames.map((f) => f.msg).find((m): m is Extract<Msg, { type: T }> => m.type === type && pred(m as Extract<Msg, { type: T }>)), type, ms);
  }

  closeWait() {
    return this.until(() => this.closed, "close");
  }
}

afterAll(() => {
  for (const c of open) if (c.ws.readyState === WebSocket.OPEN) c.ws.close();
});

describe(`live game server @ ${BASE}`, () => {
  it("health", async () => {
    const r = await fetch(`${BASE}/health`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, v: 1, accepting: true });
  });

  it("3 clients play a 3-round game to the end; a client drops mid-round and reconnects to the snapshot", async () => {
    const code = generateCode();
    const t0 = Date.now();
    const a = await Client.connect(code, "u:it-host", "Avery", { host: true });
    const wa = await a.next("welcome");
    const b = await Client.connect(code, "a:it-b", "Blake");
    const wb = await b.next("welcome");
    let c = await Client.connect(code, "a:it-c", "Casey");
    const wc = await c.next("welcome");
    expect(wa.snapshot.code).toBe(code);
    expect(wa.snapshot.hostId).toBe(wa.you);
    await a.next("players", (m) => m.players.length === 3);

    // heartbeat: the literal "h" is answered "h" by the edge (setWebSocketAutoResponse)
    a.ws.send("h");
    await a.until(() => a.heartbeats > 0, "heartbeat echo");

    // RTT (ping/pong through the Durable Object shell)
    const rtts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = Date.now();
      a.send({ type: "ping", t });
      await a.next("pong", (m) => m.t === t);
      rtts.push(Date.now() - t);
    }
    rtts.sort((x, y) => x - y);
    console.log(`[it] ${BASE} ping RTT ms: min ${rtts[0]}, median ${rtts[2]}, max ${rtts[4]}`);

    a.send({ type: "set_settings", settings: { rounds: 3, timerSec: 10 } });
    await b.next("settings", (m) => m.settings.rounds === 3 && m.settings.timerSec === 10);
    a.send({ type: "start" });
    await c.next("countdown");

    // ---- round 1: everyone locks → early reveal
    const r1 = await b.next("round_start", (m) => m.n === 1);
    expect(r1.total).toBe(3);
    expect(r1.listing).not.toHaveProperty("id");
    a.send({ type: "guess", n: 1, value: 450_000 });
    b.send({ type: "guess", n: 1, value: 900_000 });
    c.send({ type: "guess", n: 1, value: 1_350_000 });
    const v1 = await a.next("reveal", (m) => m.n === 1);
    expect(Date.now()).toBeLessThan(r1.endsAt! + 500); // before the timer
    expect(v1.results.map((x) => x.guess).sort()).toEqual([1_350_000, 450_000, 900_000].sort());
    a.send({ type: "next" });

    // ---- round 2: A and C lock, C drops and reconnects, then B locks
    await c.next("round_start", (m) => m.n === 2);
    a.send({ type: "guess", n: 2, value: 610_000 });
    c.send({ type: "guess", n: 2, value: 720_000 });
    await a.next("locked", (m) => m.n === 2 && m.playerId === wc.you);
    c.ws.terminate(); // an abrupt drop, no close frame
    await a.next("players", (m) => m.players.some((p) => p.id === wc.you && !p.connected));
    c = await Client.connect(code, "a:it-c", "Casey");
    const back = await c.next("welcome");
    expect(back.you).toBe(wc.you);
    expect(back.snapshot.phase).toBe("round");
    expect(back.snapshot.round).toMatchObject({ n: 2, myGuess: 720_000 });
    expect(back.snapshot.round!.lockedIds.sort()).toEqual([wa.you, wc.you].sort());
    expect(back.snapshot.standings.find((s) => s.playerId === wc.you)!.roundScores).toHaveLength(1);
    b.send({ type: "guess", n: 2, value: 830_000 });
    const v2 = await c.next("reveal", (m) => m.n === 2);
    expect(v2.results.find((x) => x.playerId === wc.you)!.guess).toBe(720_000);
    a.send({ type: "next" });

    // ---- round 3: B never guesses → the alarm reveals at endsAt (+500 ms grace)
    const r3 = await b.next("round_start", (m) => m.n === 3);
    a.send({ type: "guess", n: 3, value: 500_000 });
    c.send({ type: "guess", n: 3, value: 2_000_000 });
    const v3 = await b.next("reveal", (m) => m.n === 3, 30_000);
    const v3at = b.frames.find((f) => f.msg.type === "reveal" && f.msg.n === 3)!.at;
    expect(v3at).toBeGreaterThanOrEqual(r3.endsAt! - 1_000); // timer-driven (allowing clock skew vs the edge)
    expect(v3.results.find((x) => x.playerId === wb.you)).toMatchObject({ guess: null, score: 0, tier: null });

    // ---- final
    a.send({ type: "next" });
    const fin = await c.next("final");
    expect(fin.rounds).toHaveLength(3);
    expect(fin.standings).toHaveLength(3);
    for (const s of fin.standings) expect(s.total).toBe(s.roundScores.reduce<number>((t, x) => t + (x ?? 0), 0));
    expect(new Set(fin.rounds.map((r) => r.listingId)).size).toBe(3);

    // ---- on the wire: protocol-valid, and no answer before its reveal
    for (const cl of [a, b, c]) expect(cl.invalid).toEqual([]);
    for (const [n, v] of [v1, v2, v3].entries()) {
      const re = new RegExp(`(?<![\\d.])${v.actualPrice}(?![\\d])`);
      for (const cl of [a, b]) {
        const idx = cl.frames.findIndex((f) => f.msg.type === "reveal" && f.msg.n === n + 1);
        const before = cl.frames.slice(0, idx);
        expect(before.filter((f) => re.test(f.raw) || f.raw.includes(v.listingId) || f.raw.includes(v.streetAddress))).toEqual([]);
      }
    }
    console.log(`[it] 3-round game finished in ${((Date.now() - t0) / 1000).toFixed(1)} s; standings ${JSON.stringify(fin.standings.map((s) => [s.rank, s.total]))}`);
  });

  it("refusals: bad ticket → 4001, ticket for another code → 4001, malformed code → 4004, wrong Origin → 403", async () => {
    const code = generateCode();
    const t = Date.now();
    const bad = await Client.connect(code, "a:x", "Xavi", { token: "nope.nope.nope" });
    expect((await bad.closeWait()).code).toBe(CLOSE.token);
    console.log(`[it] bad ticket → close ${bad.closed!.code} in ${Date.now() - t} ms`);
    const now = Math.floor(Date.now() / 1000);
    const other = await signTicket({ v: 1, code: "ABCDEF", pk: "a:x", name: "Xavi", si: false, iat: now, exp: now + 60 }, SECRET);
    const wrong = await Client.connect(code, "a:x", "Xavi", { token: other });
    expect((await wrong.closeWait()).code).toBe(CLOSE.token);
    const mal = await Client.connect("BAD-CODE", "a:x", "Xavi");
    expect((await mal.closeWait()).code).toBe(CLOSE.gone);
    const status = await new Promise<number>((res) => {
      const ws = new WebSocket(`${WS_BASE}/parties/open-house/${code}?token=x`, { headers: { origin: "https://evil.example" } });
      ws.on("unexpected-response", (_req, r) => res(r.statusCode ?? 0));
      ws.on("open", () => res(101));
      ws.on("error", () => {});
    });
    expect(status).toBe(403);
  });

  it.runIf(LOCAL)("the 13th player is refused with 4003", async () => {
    const code = generateCode();
    const cs: Client[] = [];
    for (let i = 0; i < 12; i++) {
      const cl = await Client.connect(code, `a:cap${i}`, `Player ${i}`, { host: i === 0 });
      await cl.next("welcome");
      cs.push(cl);
    }
    const t = Date.now();
    const extra = await Client.connect(code, "a:cap13", "Thirteen");
    // the error frame lands right away; the TCP close can trail (see README "Close latency")
    await extra.next("error", (m) => m.code === "full");
    const tMsg = Date.now() - t;
    expect((await extra.closeWait()).code).toBe(CLOSE.full);
    console.log(`[it] 12 joined; the 13th got error "full" in ${tMsg} ms and close ${extra.closed!.code} in ${Date.now() - t} ms`);
  });
});
