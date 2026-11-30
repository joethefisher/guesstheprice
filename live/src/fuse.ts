/**
 * Daily budget fuse (adapted from voiceracer worker/src/fuse.ts). One Durable Object (`FUSE`,
 * name "global") counts billable UNITS per UTC day; each isolate batches its count in memory and
 * flushes every FLUSH_EVERY units or FLUSH_MS.
 *
 * A unit is one thing Cloudflare's free plan meters (docs, verified 2026-11-29):
 *   - a Worker request (100,000/day, workers/platform/limits)
 *   - a Durable Object request: WebSocket upgrade, alarm invocation, 20 incoming WebSocket
 *     messages (billed 20:1), a fuse flush (100,000/day, durable-objects/platform/pricing)
 *   - a SQLite row written: storage.put, setAlarm, deleteAlarm, deleteAll (100,000/day)
 * Counting them all into one number over-counts on purpose: the fuse trips early, never late.
 *
 * Two levels (router.ts, shell.ts):
 *   - SOFT at NEW_GAME_SHARE of the budget: no NEW open houses (the DO refuses a code it has no
 *     state for with close 4503). Games in progress, and reconnects to them, carry on.
 *   - HARD at the full budget: every new WebSocket is refused with 4503 before any DO wakes.
 * Daily free limits reset at 00:00 UTC, so the fuse does too. A fuse that can't be reached fails
 * open (the rate limits still apply): it must never take the game down by itself.
 */

export const FUSE_DEFAULT = 5_000;
/** Soft trip: refuse new open houses from this share of the day's budget. */
export const NEW_GAME_SHARE = 0.8;
export const FLUSH_EVERY = 25;
export const FLUSH_MS = 15_000;
export const FUSE_TIMEOUT_MS = 1_000;
export const BILLED_MSGS_PER_REQUEST = 20;

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

export function secondsToUtcMidnight(now: number): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now) / 1000));
}

export interface FuseStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

/** The fuse Durable Object's body: one row, { day, n }. */
export class FuseCounter {
  private day = "";
  private n = 0;
  private loaded = false;
  constructor(private storage: FuseStorageLike) {}

  async add(add: number, now: number): Promise<number> {
    const day = utcDay(now);
    if (!this.loaded) {
      const s = await this.storage.get<{ day: string; n: number }>("count");
      if (s && typeof s.n === "number") {
        this.day = s.day;
        this.n = s.n;
      }
      this.loaded = true;
    }
    if (this.day !== day) {
      this.day = day;
      this.n = 0;
    }
    if (add > 0) {
      // the put itself is a row written: count it
      this.n += add + 1;
      await this.storage.put("count", { day: this.day, n: this.n });
    }
    return this.n;
  }

  async fetch(req: Request, now: number): Promise<Response> {
    const add = Math.max(0, Math.min(100_000, Math.floor(Number(new URL(req.url).searchParams.get("n")) || 0)));
    return new Response(JSON.stringify({ n: await this.add(add, now), day: utcDay(now) }), { headers: { "content-type": "application/json" } });
  }
}

export interface FuseStubNs {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}

/** The isolate side: a batch in front of the fuse object. */
export class FuseClient {
  private pending = 0;
  private lastFlush = -Infinity;
  private lastN = 0;
  private lastNDay = "";
  constructor(readonly flushEvery = FLUSH_EVERY, readonly flushMs = FLUSH_MS, readonly timeoutMs = FUSE_TIMEOUT_MS, readonly name = "global") {}

  /** Today's count as of the last flush. */
  get known(): number {
    return this.lastN;
  }

  /**
   * True when today's count has reached `share` of the budget. Flushes the batch when one is due
   * (or never was); otherwise answers from memory.
   */
  async tripped(ns: FuseStubNs | undefined, budget: number, now: number, share = 1): Promise<boolean> {
    const day = utcDay(now);
    const limit = Math.max(1, Math.floor(budget * share));
    if (this.lastNDay === day && this.lastN >= limit) return true;
    if (!ns) return false;
    const due = this.lastFlush === -Infinity || this.pending >= this.flushEvery || (this.pending > 0 && now - this.lastFlush >= this.flushMs);
    if (!due) return false;
    const add = Math.ceil(this.pending) + 1; // +1: the flush is itself a Durable Object request
    this.pending = 0;
    this.lastFlush = now;
    try {
      const r = await withTimeout(
        ns.get(ns.idFromName(this.name)).fetch(new Request(`https://fuse/add?n=${add}`, { method: "POST" })).then((x) => x.json() as Promise<{ n: number }>),
        this.timeoutMs,
      );
      if (typeof r.n === "number") {
        this.lastN = r.n;
        this.lastNDay = day;
        return r.n >= limit;
      }
    } catch {
      // fail open, keep the batch for the next flush (counted twice at worst: the safe side)
      this.pending += add - 1;
    }
    return false;
  }

  count(n = 1): void {
    if (n > 0) this.pending += n;
  }
}
