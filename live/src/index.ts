/**
 * gtp-live: the Open House live game server (spec §5). Entry point for workerd only; the logic
 * lives in router.ts (edge checks), shell.ts (the Durable Object body) and engine.ts (the rules),
 * all Node-testable. Deployed as `gtp-live-staging` (workers.dev) only; see README.md.
 */
import { DurableObject } from "cloudflare:workers";
import { ipDailyCap, route, type RouterEnv } from "./router";
import { OpenHouseShell, type CtxLike, type WsLike } from "./shell";
import { FixtureDealer, HttpDealer, type Dealer, type FixtureHouse } from "./dealer";
import { FUSE_DEFAULT, FuseClient, FuseCounter, type FuseStorageLike } from "./fuse";
import { CLOSE, HEARTBEAT, type ServerMsg } from "./protocol";
import { refusalResponse } from "./refusal";
import { randomId } from "./codes";
import type { Player } from "./ticket";
import fixtures from "../fixtures/listings.json";

export interface Env extends RouterEnv {
  /** "fixture" (default; dev, tests, staging until P1) | "http" (the Next internal endpoints) */
  DEALER?: string;
  /** HttpDealer: the Next app origin and the shared HMAC secret (spec §8). */
  DEAL_URL?: string;
  OPEN_HOUSE_INTERNAL_SECRET?: string;
  VERCEL_BYPASS?: string;
  /** "1" posts results/status to the dealer; staging runs "0" (spec §9.8). */
  PERSIST_RESULTS?: string;
}

function makeDealer(env: Env): Dealer {
  if (env.DEALER === "http") {
    if (!env.DEAL_URL || !env.OPEN_HOUSE_INTERNAL_SECRET) throw new Error("DEALER=http needs DEAL_URL and OPEN_HOUSE_INTERNAL_SECRET");
    return new HttpDealer({ baseUrl: env.DEAL_URL, secret: env.OPEN_HOUSE_INTERNAL_SECRET, vercelBypass: env.VERCEL_BYPASS });
  }
  return new FixtureDealer(fixtures as FixtureHouse[]);
}

const budgetOf = (v: string | undefined) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : FUSE_DEFAULT;
};

/**
 * One fuse batch per isolate for the Durable Object side (the router has its own). Small batch
 * and short interval: a batch still pending when the isolate is evicted is lost, so at most
 * 10 units (or 5 s of traffic) per evicted isolate go uncounted. It outlives every instance in the
 * isolate, so each instance tags the flushes it starts (`fuseOwner`) and abandons them before its
 * ctx.abort() (fuse.ts FuseClient.abandon, PR #20 review 2).
 */
const doFuse = new FuseClient(10, 5_000);

export class OpenHouseServer extends DurableObject<Env> {
  private shell: OpenHouseShell;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // this instance's flushes of the isolate's batch: cut by its ctx.abort(), so abandoned before it
    const fuseOwner = {};
    this.shell = new OpenHouseShell(ctx as unknown as CtxLike, {
      now: () => Date.now(),
      id: () => randomId(12),
      dealer: makeDealer(env),
      persistResults: env.PERSIST_RESULTS === "1",
      env: env.BUILD ?? "dev",
      count: (n, ipb) => {
        doFuse.count(n, ipb);
        // flushes only when a batch is due (fuse.ts); never blocks the game
        ctx.waitUntil(doFuse.tripped(env.FUSE, budgetOf(env.FUSE_DAILY_BUDGET), Date.now(), 1, ipDailyCap(env), false, fuseOwner).then(() => undefined, () => undefined));
      },
      reserve: (n, ipb) => doFuse.reserve(n, ipb),
      // answered from memory unless a flush is due
      hardTripped: () => doFuse.tripped(env.FUSE, budgetOf(env.FUSE_DAILY_BUDGET), Date.now(), 1, ipDailyCap(env), false, fuseOwner),
      // memory only: the per-bucket totals the last flush brought back
      ipOver: (ipb) => doFuse.ipOver(ipb, ipDailyCap(env), Date.now()),
      // before a reset's ctx.abort(): the flushes in flight, then the rest (fuse.ts drain)
      flushFuse: () => doFuse.drain(env.FUSE, Date.now(), ipDailyCap(env), 2, fuseOwner).catch(() => false),
      // right before it: this instance's flushes still in flight are about to be cut (fuse.ts abandon)
      abandonFuse: () => doFuse.abandon(fuseOwner),
      log: (event, data) => console.log(JSON.stringify({ event, ...data })),
    });
    // heartbeats are answered by the edge without waking (or billing) the object; the answer's
    // timestamp is the shell's liveness signal (shell.sweep)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT, HEARTBEAT));
    void ctx.blockConcurrencyWhile(() => this.shell.load());
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== "/ws" || req.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("not found", { status: 404 });
    let player: Player;
    try {
      player = JSON.parse(req.headers.get("x-oh-player") ?? "") as Player;
    } catch {
      return new Response("bad request", { status: 400 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const ipb = req.headers.get("x-oh-ipb");
    const refused = await this.shell.connect(server as unknown as WsLike, player, req.headers.get("x-oh-accept-new") === "1", ipb && /^[0-9a-f]{5}$/.test(ipb) ? ipb : undefined);
    // refused before it was accepted: no socket here (the pair is dropped); the Worker closes the
    // client's socket itself (router.ts, refusal.ts)
    if (refused) return refusalResponse(refused);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    await this.shell.message(ws as unknown as WsLike, data);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    await this.shell.close(ws as unknown as WsLike);
    // complete the closing handshake (Cloudflare's hibernation example); a socket we closed
    // ourselves is already closed and throws, which is fine
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.shell.close(ws as unknown as WsLike);
  }

  async alarm(): Promise<void> {
    await this.shell.alarm();
  }
}

/** The daily budget fuse (fuse.ts): one instance, name "global". */
export class Fuse extends DurableObject<Env> {
  private counter: FuseCounter;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.counter = new FuseCounter(ctx.storage as unknown as FuseStorageLike);
  }
  async fetch(req: Request): Promise<Response> {
    return this.counter.fetch(req, Date.now());
  }
}

/** A refused upgrade, answered in the Worker: frames, then the close (no Durable Object holds it). */
function refuseWs(code: number, reason: string, frames: readonly ServerMsg[] = []): Response {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  for (const f of frames) server.send(JSON.stringify(f));
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env, { refuseWs });
    } catch (err) {
      console.log(JSON.stringify({ event: "route_error", err: String(err) }));
      if (req.headers.get("upgrade")?.toLowerCase() === "websocket") return refuseWs(CLOSE.break, "taking a break");
      return new Response(JSON.stringify({ error: "internal" }), { status: 500, headers: { "content-type": "application/json" } });
    }
  },
} satisfies ExportedHandler<Env>;
