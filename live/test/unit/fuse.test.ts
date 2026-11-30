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
