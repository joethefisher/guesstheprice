/**
 * TEST-ONLY Worker entry: never deployed (wrangler.toml's `main` is src/index.ts, and nothing in
 * src/ imports this). The live server exactly as src/index.ts exports it, except that the fuse
 * object answers FUSE_TEST_DELAY_MS late: the fuse "N ms away", as it can be in production (another
 * location, or busy). PR #20 review 2's probe patch, as a test knob instead of a code path in src/.
 * fuse-latency.test.ts runs it under its own `wrangler dev`.
 */
import { Fuse as LiveFuse } from "../../src/index";

export { OpenHouseServer, default } from "../../src/index";

export class Fuse extends LiveFuse {
  async fetch(req: Request): Promise<Response> {
    const ms = Number((this.env as { FUSE_TEST_DELAY_MS?: string }).FUSE_TEST_DELAY_MS ?? 0);
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
    return super.fetch(req);
  }
}
