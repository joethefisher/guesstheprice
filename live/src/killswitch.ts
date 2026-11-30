/**
 * Kill switch `ACCEPT_NEW_GAMES` (spec §9.5, §12; adapted from voiceracer worker/src/killswitch.ts).
 * Off → no NEW open houses: the DO refuses a code it has no state for (close 4503, "taking a
 * break") and GET /health reports accepting=false so the Next create route (P1) can say so
 * before it creates a row. Games already running, and reconnects to them, carry on.
 *
 * Two ways to flip it:
 *  - the var ACCEPT_NEW_GAMES = "0" (wrangler.toml; needs a deploy), the spec's name;
 *  - the KV key `accept_new_games` = "0" in the LIVE_FLAGS namespace, no deploy:
 *      npx wrangler kv key put accept_new_games 0 --binding LIVE_FLAGS --env staging --remote
 *      npx wrangler kv key delete accept_new_games --binding LIVE_FLAGS --env staging --remote
 *
 * Free plan KV: 100,000 reads and 1,000 writes a day. Each isolate reads the key at most once per
 * KILL_CACHE_MS with KV's 30 s edge cache, so a flip lands within about a minute. A failed read
 * keeps the last value; an isolate that never read it fails open (the switch never takes the
 * game down by itself).
 */
import { withTimeout } from "./fuse";

export const KILL_CACHE_MS = 30_000;
export const KV_CACHE_TTL_S = 30;
export const KV_TIMEOUT_MS = 1_000;
export const ACCEPT_KEY = "accept_new_games";

export interface FlagsKv {
  get(key: string, opts?: { cacheTtl?: number }): Promise<string | null>;
}

export const isOff = (v: string | null | undefined): boolean => {
  const s = (v ?? "").trim().toLowerCase();
  return s === "0" || s === "false" || s === "off";
};

export class KillSwitch {
  private off = false;
  private readAt = -Infinity;
  private everRead = false;
  constructor(readonly cacheMs = KILL_CACHE_MS) {}

  async accepting(kv: FlagsKv | undefined, varValue: string | undefined, now: number): Promise<boolean> {
    if (isOff(varValue)) return false;
    if (!kv) return true;
    if (now - this.readAt < this.cacheMs) return !this.off;
    this.readAt = now;
    try {
      this.off = isOff(await withTimeout(kv.get(ACCEPT_KEY, { cacheTtl: KV_CACHE_TTL_S }), KV_TIMEOUT_MS));
      this.everRead = true;
    } catch {
      if (!this.everRead) this.off = false;
    }
    return !this.off;
  }
}
