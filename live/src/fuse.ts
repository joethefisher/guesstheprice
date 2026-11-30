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
 *
 * Per-IP share (IP_DAILY_SHARE of the budget): the units one client address causes (its socket
 * opens, its incoming messages, the rows its own events write) are also counted per IP BUCKET, so
 * one address can never spend the whole day for everyone. A bucket is 20 bits of a keyed daily
 * HMAC of the address (router.ipBucket): ~1M buckets, each covering ~4,000 IPv4 addresses, so a
 * stored bucket can't be mapped back to an address (spec §9.7: no IPs stored). The buckets ride in
 * the same fuse row and reset with it at 00:00 UTC.
 */

export const FUSE_DEFAULT = 5_000;
/** Soft trip: refuse new open houses from this share of the day's budget. */
export const NEW_GAME_SHARE = 0.8;
export const FLUSH_EVERY = 25;
export const FLUSH_MS = 15_000;
export const FUSE_TIMEOUT_MS = 1_000;
export const BILLED_MSGS_PER_REQUEST = 20;
/** One IP bucket may spend this share of the daily budget (5 maxed-out addresses = the budget). */
export const IP_DAILY_SHARE = 0.2;
/** IP buckets tracked per day in the fuse row (~12 bytes each); beyond it new buckets fail open. */
export const IP_BUCKETS_MAX = 20_000;
/** Over-share buckets returned per flush. */
export const IP_OVER_MAX = 1_000;
/** IP buckets an isolate remembers (memory only). */
const IP_KNOWN_MAX = 5_000;

export interface FuseReply {
  n: number;
  day: string;
  /** today's total for every bucket the flush reported */
  ip?: Record<string, number>;
  /** every bucket at or over the cap the flush named */
  over?: string[];
}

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

/** The fuse Durable Object's body: one row, { day, n, ip: { bucket: units } }. */
export class FuseCounter {
  private day = "";
  private n = 0;
  private ip: Record<string, number> = {};
  private ipSize = 0;
  private loaded = false;
  constructor(private storage: FuseStorageLike) {}

  async add(add: number, now: number, ip: Record<string, number> = {}): Promise<number> {
    const day = utcDay(now);
    if (!this.loaded) {
      const s = await this.storage.get<{ day: string; n: number; ip?: Record<string, number> }>("count");
      if (s && typeof s.n === "number") {
        this.day = s.day;
        this.n = s.n;
        this.ip = s.ip && typeof s.ip === "object" ? s.ip : {};
        this.ipSize = Object.keys(this.ip).length;
      }
      this.loaded = true;
    }
    if (this.day !== day) {
      this.day = day;
      this.n = 0;
      this.ip = {};
      this.ipSize = 0;
    }
    for (const [b, u] of Object.entries(ip)) {
      if (!/^[0-9a-f]{5}$/.test(b) || !(u > 0)) continue;
      if (this.ip[b] === undefined) {
        if (this.ipSize >= IP_BUCKETS_MAX) continue; // full: this bucket fails open (the budget still holds)
        this.ipSize++;
        this.ip[b] = 0;
      }
      this.ip[b] += Math.min(u, 100_000);
    }
    if (add > 0) {
      // the put itself is a row written: count it
      this.n += add + 1;
      await this.storage.put("count", { day: this.day, n: this.n, ip: this.ip });
    }
    return this.n;
  }

  /** Today's total for one bucket. */
  ipUnits(bucket: string): number {
    return this.ip[bucket] ?? 0;
  }

  /** Buckets at or over `cap` today (largest first, at most IP_OVER_MAX). */
  over(cap: number): string[] {
    if (!(cap > 0) || !Number.isFinite(cap)) return [];
    return Object.entries(this.ip)
      .filter(([, u]) => u >= cap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, IP_OVER_MAX)
      .map(([b]) => b);
  }

  async fetch(req: Request, now: number): Promise<Response> {
    const q = new URL(req.url).searchParams;
    const add = Math.max(0, Math.min(100_000, Math.floor(Number(q.get("n")) || 0)));
    const cap = Number(q.get("cap"));
    let ip: Record<string, number> = {};
    try {
      const body = req.method === "POST" ? await req.text() : "";
      if (body) ip = (JSON.parse(body) as { ip?: Record<string, number> }).ip ?? {};
    } catch {
      ip = {};
    }
    const n = await this.add(add, now, ip);
    const reply: FuseReply = { n, day: utcDay(now), ip: Object.fromEntries(Object.keys(ip).map((b) => [b, this.ipUnits(b)])), over: this.over(cap) };
    return new Response(JSON.stringify(reply), { headers: { "content-type": "application/json" } });
  }
}

export interface FuseStubNs {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}

/**
 * One flush in flight: the oldest batch generation it carries, the batch itself (to put back if it
 * never arrives), and the Durable Object instance whose code started it (`owner`, index.ts).
 */
interface Flight {
  from: number;
  add: number;
  ip: Record<string, number>;
  owner?: object;
  /** its batch is back in the open batch already (put back at most once) */
  back?: boolean;
}

/** The isolate side: a batch in front of the fuse object. */
export class FuseClient {
  private pending = 0;
  private lastFlush = -Infinity;
  private lastN = 0;
  private lastNDay = "";
  /** this isolate's per-bucket batch, and what the fuse object last said (today only) */
  private pendingIp = new Map<string, number>();
  private ipKnown = new Map<string, number>();
  private ipOverSet = new Set<string>();
  private ipDay = "";
  /**
   * Batch generations (drain): `gen` numbers the open batch, and each flush takes it as one
   * generation. A flush that fails puts its units back into the open batch, which then also holds
   * that older generation's units: `openFrom` is the oldest generation the open batch holds.
   */
  private gen = 0;
  private openFrom = 0;
  /**
   * Flushes in flight: their units are out of memory until the fuse answers. The batch is the
   * isolate's, but each flush belongs to the instance that started it: workerd runs its fetch and
   * every continuation in that instance's context, so when the instance resets (ctx.abort()) the
   * flush is cut and never settles, and awaiting it from another instance throws ("This promise
   * was created by a request that has since ended, so it can never settle"). `abandon` drops them.
   */
  private inflight = new Map<Promise<number | null>, Flight>();
  constructor(readonly flushEvery = FLUSH_EVERY, readonly flushMs = FLUSH_MS, readonly timeoutMs = FUSE_TIMEOUT_MS, readonly name = "global") {}

  /** Today's count as of the last flush. */
  get known(): number {
    return this.lastN;
  }

  private rollDay(now: number): void {
    const day = utcDay(now);
    if (this.ipDay === day) return;
    if (this.ipDay !== "") {
      // a new UTC day: yesterday's per-bucket counts are void (the fuse object resets too)
      this.ipKnown.clear();
      this.ipOverSet.clear();
      this.pendingIp.clear();
    }
    this.ipDay = day;
  }

  /**
   * True when this IP bucket has spent `cap` units today: the fuse object's total at the last
   * flush plus this isolate's unflushed batch. Answered from memory (no request).
   */
  ipOver(bucket: string, cap: number, now: number): boolean {
    this.rollDay(now);
    if (!(cap > 0) || !Number.isFinite(cap)) return false;
    return this.ipOverSet.has(bucket) || (this.ipKnown.get(bucket) ?? 0) + (this.pendingIp.get(bucket) ?? 0) >= cap;
  }

  /**
   * True when today's count has reached `share` of the budget. Flushes the batch when one is due
   * (or never was, or `force` and there is one); otherwise answers from memory.
   */
  async tripped(ns: FuseStubNs | undefined, budget: number, now: number, share = 1, ipCap = Math.floor(budget * IP_DAILY_SHARE), force = false, owner?: object): Promise<boolean> {
    const day = utcDay(now);
    this.rollDay(now);
    const limit = Math.max(1, Math.floor(budget * share));
    if (this.lastNDay === day && this.lastN >= limit) return true;
    if (!ns) return false;
    const due = this.lastFlush === -Infinity || this.pending >= this.flushEvery || (this.pending > 0 && now - this.lastFlush >= this.flushMs) || (force && (this.pending > 0 || this.pendingIp.size > 0));
    if (!due) return false;
    const n = await this.flush(ns, now, ipCap, owner);
    return n !== null && n >= limit;
  }

  /**
   * Everything batched BEFORE this call has reached the fuse object when it resolves true: the
   * flushes in flight that carry any of it are awaited (their units are out of memory), and what is
   * still in the open batch is sent. Units batched during the call don't hold it up (a zombie keeps
   * sending while the reset waits). Each round waits for one fetch (FUSE_TIMEOUT_MS at most); after
   * `tries` + 1 rounds the fuse is unreachable and it resolves false (fail open).
   *
   * For the reset (shell.ts lateFrame): ctx.abort() cuts every fetch still in flight, so the reserve
   * must have arrived before it (PR #20 review, MAJOR 1). The flushes started meanwhile are cut
   * anyway: the reset abandons them first, and their units go out again with the next flush.
   *
   * A flush another instance started that can never settle (that instance was reset without
   * `abandon`) doesn't hold a drain up (PR #20 review 2): awaiting it throws on workerd, so it's
   * dropped and its batch put back to go out again; and a round never waits longer than a live
   * flush can take (its own timeout), in case one simply never answers.
   */
  async drain(ns: FuseStubNs | undefined, now: number, ipCap: number, tries = 2, owner?: object): Promise<boolean> {
    if (!ns) return false;
    this.rollDay(now);
    const upTo = this.gen; // everything batched so far is in generations <= upTo
    for (let round = 0; ; round++) {
      if (this.oldestUnsent() > upTo) return true;
      if (round > tries) return false;
      const carrying = [...this.inflight].filter(([, f]) => f.from <= upTo);
      if (carrying.length) await this.settled(carrying.map(([p, f]) => p.then(() => undefined, () => this.drop(p, f))));
      else await this.flush(ns, now, ipCap, owner);
    }
  }

  /**
   * The instance `owner` is about to reset (shell.ts lateFrame, right before ctx.abort()): the
   * flushes it started will be cut and never settle. Forget them and put their batches back (to go
   * out with the next flush; one that had already reached the fuse counts twice: the safe side), so
   * the next drain in this isolate starts clean instead of waiting on them (PR #20 review 2).
   */
  abandon(owner: object): void {
    for (const [p, f] of this.inflight) if (f.owner === owner) this.drop(p, f);
  }

  /** All of `ps`, or the longest a live flush can take (its own timeout), whichever is first. */
  private async settled(ps: Promise<void>[]): Promise<void> {
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(ps), new Promise<void>((r) => (t = setTimeout(r, this.timeoutMs)))]);
    clearTimeout(t);
  }

  /** A flush that will never answer: out of `inflight`, its batch back in the open batch. */
  private drop(p: Promise<number | null>, f: Flight): void {
    if (this.inflight.get(p) === f) this.inflight.delete(p);
    this.putBack(f);
  }

  /** A flush's batch back into the open batch, once (it failed, or it never will answer). */
  private putBack(f: Flight): void {
    if (f.back) return;
    f.back = true;
    this.pending += f.add - 1;
    for (const [b, u] of Object.entries(f.ip)) this.pendingIp.set(b, (this.pendingIp.get(b) ?? 0) + u);
    this.openFrom = Math.min(this.openFrom, f.from);
  }

  /** The oldest generation whose units haven't reached the fuse object yet (Infinity: none). */
  private oldestUnsent(): number {
    let m = this.pending > 0 || this.pendingIp.size > 0 ? this.openFrom : Infinity;
    for (const f of this.inflight.values()) m = Math.min(m, f.from);
    return m;
  }

  /**
   * Send this isolate's batch: today's count, or null (the fuse couldn't be reached: the batch is
   * kept). `owner`: the Durable Object instance whose code runs it (abandon).
   */
  private flush(ns: FuseStubNs, now: number, ipCap: number, owner?: object): Promise<number | null> {
    const day = utcDay(now);
    const add = Math.ceil(this.pending) + 1; // +1: the flush is itself a Durable Object request
    const ip: Record<string, number> = {};
    for (const [b, u] of this.pendingIp) ip[b] = Math.ceil(u * 1000) / 1000;
    const flight: Flight = { from: this.openFrom, add, ip, owner };
    this.gen++;
    this.openFrom = this.gen;
    this.pending = 0;
    this.pendingIp.clear();
    this.lastFlush = now;
    // never rejects: a fuse that can't be reached fails open
    const send = async (): Promise<number | null> => {
      try {
        const r = await withTimeout(
          ns
            .get(ns.idFromName(this.name))
            .fetch(new Request(`https://fuse/add?n=${add}&cap=${ipCap}`, { method: "POST", body: JSON.stringify({ ip }) }))
            .then((x) => x.json() as Promise<FuseReply>),
          this.timeoutMs,
        );
        if (typeof r.n !== "number") return null;
        this.lastN = r.n;
        this.lastNDay = day;
        if (this.ipKnown.size > IP_KNOWN_MAX) this.ipKnown.clear();
        for (const [b, u] of Object.entries(r.ip ?? {})) if (typeof u === "number") this.ipKnown.set(b, u);
        this.ipOverSet = new Set(Array.isArray(r.over) ? r.over.filter((b) => typeof b === "string") : []);
        return r.n;
      } catch {
        // fail open, keep the batch for the next flush (counted twice at worst: the safe side)
        this.putBack(flight);
        return null;
      }
    };
    const p: Promise<number | null> = send().finally(() => this.inflight.delete(p));
    this.inflight.set(p, flight);
    return p;
  }

  /** Billable units; `bucket` = the IP bucket that caused them (router.ipBucket), if one did. */
  count(n = 1, bucket?: string): void {
    if (!(n > 0)) return;
    this.pending += n;
    this.reserve(n, bucket);
  }

  /**
   * Units charged to one bucket only, not to the day's total: spend an address has committed but
   * that Cloudflare bills later (a new open house's alarm wakes, shell.ts NEW_HOUSE_RESERVE). The
   * total counts them when they happen; the bucket counts them now, so its share runs out first.
   */
  reserve(n: number, bucket?: string): void {
    if (!(n > 0) || !bucket) return;
    if (this.pendingIp.has(bucket) || this.pendingIp.size < IP_KNOWN_MAX) this.pendingIp.set(bucket, (this.pendingIp.get(bucket) ?? 0) + n);
  }
}
