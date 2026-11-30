/**
 * PR #20 review 2, MAJOR, on real workerd. The Durable Object side's fuse batch (index.ts doFuse)
 * is one per isolate and outlives every reset. Here the fuse object answers FUSE_TEST_DELAY_MS
 * late (a test-only entry, fuse-latency-worker.ts, under its own `wrangler dev`), so the flushes a
 * burst starts while its reset waits for the fuse are still in flight at the abort, and cut. Every
 * later drain() in the isolate used to wait on them and fail at once ("can never settle"): later
 * resets were `unreachable` 53/53, their reserves late or lost. Now each reset abandons its own
 * flushes right before ctx.abort(): every reset says `delivered`, and each reserve is in the fuse
 * object (read from workerd's own storage) when the sockets are cut.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateCode } from "../../src/codes";
import { CLOSE, MAX_PLAYERS } from "../../src/protocol";
import { RESET_RESERVE_PER_SOCKET } from "../../src/shell";
import { Client, LOCAL, closeAll } from "./client";
import { readFuseRow } from "./fuse-row";
import { startWranglerDev, type WranglerDev } from "./wrangler-dev";
import { Zombie } from "./zombie";

const DELAY_MS = 30;
const RESETS = 3;
/** late frames in one TCP write: thousands, so the burst's own flushes are in flight at each abort */
const BURST = 3_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[fuse-latency] ${s}`);

describe.runIf(LOCAL)(`PR #20 review 2: ${RESETS} burst resets in one isolate, the fuse object ${DELAY_MS} ms away`, () => {
  let dev: WranglerDev | null = null;
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gtp-live-latency-"));
    // next to the suite's own wrangler dev (global-setup.ts), on the test-only entry
    dev = await startWranglerDev({
      entry: "test/integration/fuse-latency-worker.ts",
      port: Number(process.env.LIVE_PORT ?? 8790) + 5,
      inspector: Number(process.env.LIVE_INSPECTOR_PORT ?? 9230) + 5,
      persistDir: dir,
      vars: { FUSE_TEST_DELAY_MS: String(DELAY_MS) },
      logLevel: "log", // the Worker's console.log lines (the `reset` events)
    });
  });
  afterAll(async () => {
    closeAll();
    await dev?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("every reset says `delivered`, and each reset's reserve is in the fuse object when its sockets are cut", async () => {
    const base = dev!.url;
    const reserve = RESET_RESERVE_PER_SOCKET * (MAX_PLAYERS - 1);
    const total = () => Object.values(readFuseRow(dir)?.ip ?? {}).reduce((t, u) => t + u, 0); // one address: wrangler dev
    const rows: string[] = [];
    for (let run = 1; run <= RESETS; run++) {
      // a new open house each time, in the same isolate (one wrangler dev)
      const code = generateCode();
      const players = [await Client.connect(code, `u:fl-host-${run}`, "Avery", { host: true, base })];
      await players[0].next("welcome");
      for (let i = 1; i < MAX_PLAYERS - 1; i++) {
        const c = await Client.connect(code, `a:fl-g${run}-${i}`, `G${i}`, { base });
        await c.next("welcome");
        players.push(c);
      }
      const z = await Zombie.connect(code, `a:fl-zed-${run}`, "Zed", base);
      await z.until(() => z.you, "welcome");
      for (let i = 0; i < 15; i++) z.send({ type: "ping", t: i });
      expect((await z.until(() => z.closeFrame, "close frame")).code).toBe(CLOSE.rateLimited);
      // the object's batch goes out (index.ts doFuse: every 5 s), so the row read next holds
      // everything batched so far: from here on, only the reset adds to it
      await sleep(5_200);
      players[0].send({ type: "ping", t: 1 });
      await players[0].next("pong", (m) => m.t === 1, 5_000);
      await sleep(500);
      const before = total();
      const t0 = Date.now();
      z.burst(BURST, (i) => ({ type: "ping", t: i }));
      await z.until(() => z.tcpClosedAt, "the reset cutting the zombie's TCP", 15_000);
      for (const p of players) await p.until(() => p.closed, "player cut by the reset", 10_000);
      await sleep(300);
      const atCut = +(total() - before).toFixed(2);
      rows.push(`reset ${run}: ${BURST} frames in one write; TCP cut after ${z.tcpClosedAt! - t0} ms; ${players.length} players cut; the address's fuse units at the cut +${atCut} (one reserve = ${reserve})`);
      expect(atCut, `reset ${run}: the reserve in the fuse at the cut`).toBeGreaterThanOrEqual(reserve);
    }
    const resets = [...dev!.log().matchAll(/\{"event":"reset",[^}]*\}/g)].map((m) => JSON.parse(m[0]) as Record<string, unknown>);
    for (const r of rows) log(r);
    log(`the Worker's reset events: ${JSON.stringify(resets)}`);
    // one reset, one reserve each, and no drain found a flush it could never get an answer from
    expect(resets).toEqual(Array(RESETS).fill({ event: "reset", reserved: reserve, fuse: "delivered" }));
  }, 180_000);
});
