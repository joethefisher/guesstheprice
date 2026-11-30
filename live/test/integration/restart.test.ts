/**
 * A real restart on workerd (review 3, finding 1a). `wrangler dev` reloads the worker when a
 * source file changes: every Durable Object instance is reset and every WebSocket dropped, with no
 * close event delivered to the new instance; storage and the alarm persist. That is what a deploy
 * (or a runtime update) does in production.
 *
 *  X: the host refreshed once, 70 s before the restart (a drop and its reconnect, both written).
 *  Y: control, the same lobby without the refresh.
 * After the restart the GUEST reconnects first, then the host: in both the host must get their own
 * seat back and still be the host. Before the presence invariant (shell.ts persist()), X's
 * reconnect was not written, so the restart found the host's 70 s old drop: the guest became host
 * and the host was pruned (a new seat).
 *
 * Local `wrangler dev` only: it appends a comment to src/index.ts to trigger the reload, then puts
 * the file back and waits for that second reload before the next file runs. If the run is killed
 * in between, `git checkout live/src/index.ts` undoes the comment.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { generateCode } from "../../src/codes";
import { BASE, Client, LOCAL, closeAll } from "./client";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => console.log(`[restart] ${s}`);
const SRC = new URL("../../src/index.ts", import.meta.url).pathname;
const original = readFileSync(SRC, "utf8");

const restore = () => {
  if (readFileSync(SRC, "utf8") !== original) writeFileSync(SRC, original);
};
afterAll(() => {
  restore();
  closeAll();
});

async function healthy(): Promise<void> {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {
      /* reloading */
    }
    await sleep(200);
  }
  throw new Error("worker did not come back");
}

/** change the source, wait until the reload has dropped `watch` (every socket goes with it) */
async function reload(change: () => void, watch: Client): Promise<number> {
  const t0 = Date.now();
  change();
  await watch.until(() => watch.closed, "socket dropped by the reload", 60_000);
  await healthy();
  return Date.now() - t0;
}

async function lobby(tag: string, refresh: boolean) {
  const code = generateCode();
  let a = await Client.connect(code, `u:${tag}-host`, "Avery", { host: true });
  const wa = await a.next("welcome");
  const b = await Client.connect(code, `a:${tag}-guest`, "Blake");
  const wb = await b.next("welcome");
  b.startHeartbeat();
  await a.next("players", (m) => m.players.length === 2);
  if (refresh) {
    a.ws.close();
    await a.closeWait();
    a = await Client.connect(code, `u:${tag}-host`, "Avery", { host: true });
    expect((await a.next("welcome")).you).toBe(wa.you);
  }
  a.startHeartbeat();
  return { code, tag, a, b, hostId: wa.you, guestId: wb.you };
}

describe.runIf(LOCAL)(`a real restart @ ${BASE}`, () => {
  it("lobby, restart 70 s after the host's one refresh, the guest back first: the host keeps the seat and the host role (as in the control)", async () => {
    const X = await lobby("rsx", true);
    const Y = await lobby("rsy", false);
    await sleep(70_000);
    const took = await reload(() => writeFileSync(SRC, `${original}\n// restart.test.ts reload ${Date.now()}\n`), X.a);
    for (const L of [X, Y]) await L.b.until(() => L.b.closed, "guest dropped by the restart", 10_000);
    log(`sockets dropped by the reload, worker back ${took} ms after the source change (close ${X.a.closed?.code})`);
    const out: Record<string, { guestSeat: boolean; hostSeat: boolean; isHost: boolean; roster: string }> = {};
    const keep: Client[] = [];
    for (const L of [X, Y]) {
      const b2 = await Client.connect(L.code, `a:${L.tag}-guest`, "Blake");
      const wb2 = await b2.next("welcome");
      await sleep(1_000);
      const a2 = await Client.connect(L.code, `u:${L.tag}-host`, "Avery", { host: true });
      const wa2 = await a2.next("welcome");
      keep.push(a2, b2);
      const roster = wa2.snapshot.players.map((p) => `${p.name}${p.isHost ? "*" : ""}${p.connected ? "" : "(off)"}`).join(",");
      out[L.tag] = { guestSeat: wb2.you === L.guestId, hostSeat: wa2.you === L.hostId, isHost: wa2.snapshot.hostId === L.hostId, roster };
      log(`${L.tag} (${L === X ? "host refreshed once before" : "control"}): guest back first (same seat=${wb2.you === L.guestId}), then host: same seat=${wa2.you === L.hostId}, is host=${wa2.snapshot.hostId === L.hostId}, roster=[${roster}]`);
    }
    // put the source back; that reloads the worker once more: wait for it before the next file
    const back = await reload(restore, keep[0]);
    log(`source restored, worker reloaded again in ${back} ms`);
    expect(out.rsy).toMatchObject({ guestSeat: true, hostSeat: true, isHost: true, roster: "Avery*,Blake" });
    expect(out.rsx).toMatchObject({ guestSeat: true, hostSeat: true, isHost: true, roster: "Avery*,Blake" });
  }, 240_000);
});
