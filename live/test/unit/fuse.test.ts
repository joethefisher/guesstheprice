import { describe, expect, it } from "vitest";
import { FuseClient, FuseCounter, secondsToUtcMidnight, utcDay, type FuseStubNs } from "../../src/fuse";
import { KillSwitch } from "../../src/killswitch";

const DAY1 = Date.UTC(2026, 10, 29, 23, 59, 0);
const DAY2 = Date.UTC(2026, 10, 30, 0, 0, 1);

function memCounter() {
  const store = new Map<string, unknown>();
  const counter = new FuseCounter({ get: async <T,>(k: string) => store.get(k) as T | undefined, put: async (k, v) => void store.set(k, v) });
  let calls = 0;
  let clock = DAY1;
  const ns: FuseStubNs = {
    idFromName: () => "g",
    get: () => ({
      fetch: async (r) => {
        calls++;
        return counter.fetch(r, clock);
      },
    }),
  };
  return { counter, ns, calls: () => calls, setClock: (t: number) => (clock = t) };
}

describe("daily fuse", () => {
  it("counts per UTC day and resets at 00:00 UTC (the free allowance's reset)", async () => {
    const { counter } = memCounter();
    expect(await counter.add(10, DAY1)).toBe(11); // +1 for its own row write
    expect(await counter.add(5, DAY1)).toBe(17);
    expect(await counter.add(1, DAY2)).toBe(2);
    expect(utcDay(DAY2)).toBe("2026-11-30");
    expect(secondsToUtcMidnight(DAY1)).toBe(60);
  });

  it("batches: one fuse request per 25 units; soft and hard levels", async () => {
    const m = memCounter();
    const f = new FuseClient();
    expect(await f.tripped(m.ns, 100, DAY1)).toBe(false); // first call always flushes
    expect(m.calls()).toBe(1);
    f.count(24);
    expect(await f.tripped(m.ns, 100, DAY1)).toBe(false);
    expect(m.calls()).toBe(1); // not due yet
    f.count(1);
    await f.tripped(m.ns, 100, DAY1);
    expect(m.calls()).toBe(2);
    f.count(60);
    expect(await f.tripped(m.ns, 100, DAY1, 0.8)).toBe(true); // soft
    expect(await f.tripped(m.ns, 100, DAY1, 1)).toBe(false); // hard not yet (≈ 91)
    f.count(25);
    expect(await f.tripped(m.ns, 100, DAY1, 1)).toBe(true);
  });

  it("fails open when the fuse object is unreachable, keeping the batch", async () => {
    const ns: FuseStubNs = { idFromName: () => "g", get: () => ({ fetch: async () => Promise.reject(new Error("down")) }) };
    const f = new FuseClient();
    f.count(30);
    expect(await f.tripped(ns, 10, DAY1)).toBe(false);
    const m = memCounter();
    f.count(1);
    expect(await f.tripped(m.ns, 10, DAY1)).toBe(true); // the kept batch landed on the next flush
  });
});

/**
 * drain() is what a reset awaits before ctx.abort() (shell.ts lateFrame): every unit batched before
 * the call (the reset's reserve) must have REACHED the fuse object, whether it was still in memory
 * or already handed to a flush in flight. PR #20 review, MAJOR 1.
 */
describe("FuseClient.drain (before a reset's abort)", () => {
  /** a fuse object whose answers the test releases one by one; `fail` makes the next one fail */
  function gated() {
    const m = memCounter();
    const gates: { release: () => void; fail: boolean }[] = [];
    const landed: number[] = [];
    const ns: FuseStubNs = {
      idFromName: () => "g",
      get: () => ({
        fetch: async (r) => {
          const g = { release: () => {}, fail: false };
          const wait = new Promise<void>((res) => (g.release = res));
          gates.push(g);
          await wait;
          if (g.fail) throw new Error("fuse unreachable");
          const res = await m.counter.fetch(r, DAY1);
          landed.push(m.counter.ipUnits("0bbbb"));
          return res;
        },
      }),
    };
    return { m, ns, gates, landed, ip: () => m.counter.ipUnits("0bbbb") };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("the reserve is in a flush already in flight (a message's count took the batch): drain waits for that flush", async () => {
    const g = gated();
    const f = new FuseClient(10, 5_000);
    f.reserve(33, "0bbbb");
    f.count(10); // due: the next count's flush takes the batch, reserve included
    const inFlight = f.tripped(g.ns, 5_000, DAY1);
    await tick();
    let done = false;
    const d = f.drain(g.ns, DAY1, 1_000).then((ok) => ((done = true), ok));
    await tick();
    expect(done).toBe(false); // the batch is out of memory: "nothing pending" is not "delivered"
    expect(g.gates).toHaveLength(1); // and it sends nothing of its own: the batch is already on its way
    g.gates[0].release();
    expect(await d).toBe(true);
    expect(g.ip()).toBe(33);
    await inFlight;
  });

  it("that flush fails: its batch is back in memory and drain sends it", async () => {
    const g = gated();
    const f = new FuseClient(10, 5_000);
    f.reserve(33, "0bbbb");
    f.count(10);
    void f.tripped(g.ns, 5_000, DAY1);
    await tick();
    const d = f.drain(g.ns, DAY1, 1_000);
    g.gates[0].fail = true;
    g.gates[0].release();
    for (let i = 0; i < 20 && g.gates.length < 2; i++) await tick();
    expect(g.gates).toHaveLength(2);
    g.gates[1].release();
    expect(await d).toBe(true);
    expect(g.ip()).toBe(33);
  });

  it("units batched during the drain (a zombie still sending) don't hold it up: one flush, true", async () => {
    const g = gated();
    const f = new FuseClient(10, 5_000);
    void f.tripped(g.ns, 5_000, DAY1); // the first flush of the isolate
    await tick();
    g.gates[0].release();
    await tick();
    f.reserve(33, "0bbbb");
    const d = f.drain(g.ns, DAY1, 1_000);
    await tick();
    for (let i = 0; i < 100; i++) f.count(1 / 20, "0bbbb"); // late frames keep arriving
    g.gates[1].release();
    expect(await d).toBe(true);
    expect(g.gates).toHaveLength(2);
    expect(g.landed[1]).toBe(33);
  });

  it("the fuse can't be reached: it gives up after tries + 1 fetches and says so (fail open)", async () => {
    const ns: FuseStubNs = { idFromName: () => "g", get: () => ({ fetch: async () => Promise.reject(new Error("down")) }) };
    let calls = 0;
    const counting: FuseStubNs = { idFromName: () => "g", get: () => ({ fetch: (r) => (calls++, ns.get("g").fetch(r)) }) };
    const f = new FuseClient(10, 5_000);
    f.reserve(33, "0bbbb");
    expect(await f.drain(counting, DAY1, 1_000, 2)).toBe(false);
    expect(calls).toBe(3);
    // the batch is kept: the next flush that gets through carries it
    const m = memCounter();
    expect(await f.drain(m.ns, DAY1, 1_000)).toBe(true);
    expect(m.counter.ipUnits("0bbbb")).toBe(33);
  });

  it("nothing batched: true at once, no request", async () => {
    const m = memCounter();
    const f = new FuseClient(10, 5_000);
    expect(await f.drain(m.ns, DAY1, 1_000)).toBe(true);
    expect(m.calls()).toBe(0);
  });
});

/**
 * The batch is the isolate's and outlives every instance (index.ts doFuse); a flush belongs to the
 * instance that started it, and that instance's reset (ctx.abort()) cuts it: it never settles, and
 * on workerd awaiting it from another instance throws. Every later drain in the isolate used to
 * wait on such a flush and give up at once: PR #20 review 2, MAJOR.
 */
describe("FuseClient.abandon and dead flushes (an instance reset with a flush in flight)", () => {
  /** workerd's answer to awaiting a promise whose request was reset */
  const DEAD = "This promise was created by a request that has since ended, so it can never settle.";
  /** a fuse stub for one instance: answers while `live`, never once its instance is reset */
  function instance(m: ReturnType<typeof memCounter>) {
    const s = { live: true, owner: {}, ns: null as unknown as FuseStubNs };
    s.ns = { idFromName: () => "g", get: () => ({ fetch: (r) => (s.live ? m.ns.get("g").fetch(r) : new Promise<Response>(() => {})) }) };
    return s;
  }
  const inflight = (f: FuseClient) => (f as unknown as { inflight: Map<Promise<unknown>, { from: number; add: number; ip: Record<string, number> }> }).inflight;

  it("an instance reset with its flush in flight: abandon puts the batch back, the next instance's drain sends it once and doesn't wait", async () => {
    const m = memCounter();
    // timeout never fires (as on workerd, where the reset instance's timers die with it)
    const f = new FuseClient(10, 5_000, 2 ** 31 - 1);
    const a = instance(m);
    const b = instance(m);
    f.count(12, "0bbbb"); // due: A's next check flushes it
    a.live = false; // A is reset while that flush is on its way: it never lands, never settles
    void f.tripped(a.ns, 5_000, DAY1, 1, 1_000, false, a.owner);
    expect(inflight(f).size).toBe(1);
    f.abandon(a.owner); // right before A's ctx.abort()
    expect(inflight(f).size).toBe(0);
    f.reserve(33, "0bbbb"); // B's reset
    const t = Date.now();
    expect(await f.drain(b.ns, DAY1, 1_000, 2, b.owner)).toBe(true);
    expect(Date.now() - t).toBeLessThan(200);
    expect(m.calls()).toBe(1); // A's units and B's reserve, in one flush
    expect(m.counter.ipUnits("0bbbb")).toBe(12 + 33);
  });

  it("abandon drops only that instance's flushes: another instance's still count, and are awaited", async () => {
    const m = memCounter();
    const f = new FuseClient(10, 5_000, 2 ** 31 - 1);
    const a = instance(m);
    const b = instance(m);
    f.count(12, "0aaaa");
    const pb = f.tripped(b.ns, 5_000, DAY1, 1, 1_000, false, b.owner); // B's flush, in flight
    f.abandon(a.owner);
    expect(inflight(f).size).toBe(1);
    await pb;
    expect(m.counter.ipUnits("0aaaa")).toBe(12);
    expect(await f.drain(a.ns, DAY1, 1_000)).toBe(true); // nothing left: no request
    expect(m.calls()).toBe(1);
  });

  it("a dead flush nobody abandoned (workerd: awaiting it throws): drain drops it, sends its batch again, true", async () => {
    const m = memCounter();
    const f = new FuseClient(10, 5_000);
    // as an instance reset some other way (an uncaught error, a deploy) leaves it: generation 0,
    // 12 units and 33 reserved, in flight forever; the open batch (generation 1) empty
    const dead = Promise.reject(new Error(DEAD));
    dead.catch(() => {});
    inflight(f).set(dead, { from: 0, add: 13, ip: { "0bbbb": 45 } });
    Object.assign(f as unknown as { gen: number; openFrom: number }, { gen: 1, openFrom: 1 });
    expect(await f.drain(m.ns, DAY1, 1_000)).toBe(true);
    expect(inflight(f).size).toBe(0);
    expect(m.calls()).toBe(1);
    expect(m.counter.ipUnits("0bbbb")).toBe(45);
  });

  it("a flush that never answers at all doesn't hang drain: each round waits a live flush's timeout at most", async () => {
    const m = memCounter();
    const f = new FuseClient(10, 5_000, 50);
    inflight(f).set(new Promise(() => {}), { from: 0, add: 1, ip: {} });
    Object.assign(f as unknown as { gen: number; openFrom: number }, { gen: 1, openFrom: 1 });
    const t = Date.now();
    expect(await f.drain(m.ns, DAY1, 1_000, 2)).toBe(false); // fail open, bounded
    expect(Date.now() - t).toBeLessThan(1_000);
  });
});

describe("kill switch", () => {
  it("var ACCEPT_NEW_GAMES=0, or KV key accept_new_games=0, stops new games; KV reads are cached", async () => {
    let reads = 0;
    let value: string | null = null;
    const kv = { get: async () => (reads++, value) };
    const k = new KillSwitch(30_000);
    expect(await k.accepting(undefined, "0", DAY1)).toBe(false);
    expect(await k.accepting(undefined, "1", DAY1)).toBe(true);
    expect(await k.accepting(kv, "1", DAY1)).toBe(true);
    value = "0";
    expect(await k.accepting(kv, "1", DAY1 + 1_000)).toBe(true); // cached
    expect(await k.accepting(kv, "1", DAY1 + 31_000)).toBe(false);
    expect(reads).toBe(2);
  });

  it("a failing KV keeps the last value; never read = fail open", async () => {
    const k = new KillSwitch(0);
    const bad = { get: async () => Promise.reject(new Error("kv down")) };
    expect(await k.accepting(bad, undefined, DAY1)).toBe(true);
    await k.accepting({ get: async () => "0" }, undefined, DAY1 + 1);
    expect(await k.accepting(bad, undefined, DAY1 + 2)).toBe(false);
  });
});
