/**
 * Staging sweep (spec §9.8). Previews share the prod DB, and the staging worker runs with
 * PERSIST_RESULTS=0 (no results, no status calls), so everything a non-production deployment
 * creates (`settings.env = "staging"` on OpenHouse and OpenHouseGame) would stay forever:
 * rows in the prod DB (which also make the migration's down.sql preflight abort) and
 * `oh:active` claims in a shared Upstash. Run daily by Vercel Cron on the production deployment
 * (GET /api/cron/open-house-sweep). Rows older than 24 h are deleted, claims released first
 * (compare-and-delete: a key now held by another game is left alone).
 *
 * Staging results never write Game/Round rows (results.ts), so nothing else references them.
 */
import { MAX_AGE_MS } from "@/lib/open-house/protocol";
import type { OpenHouseRepo } from "@/lib/open-house/repo";
import type { OpenHouseStore } from "@/lib/open-house/store";

export const SWEEP_BATCH = 200;

export async function sweepStaging(deps: { repo: OpenHouseRepo; store: OpenHouseStore | null; nowMs: number }) {
  const before = new Date(deps.nowMs - MAX_AGE_MS);
  const deals = await deps.repo.staleStagingDeals(before, SWEEP_BATCH);
  let released = 0;
  if (deps.store) {
    for (const d of deals) if (!d.completedAt) released += await deps.store.releaseListings(d.listingIds, d.id);
  }
  const dealsDeleted = await deps.repo.deleteDeals(deals.map((d) => d.id));
  const openHousesDeleted = await deps.repo.deleteStaleStagingOpenHouses(before, SWEEP_BATCH);
  return { dealsDeleted, openHousesDeleted, released, more: deals.length === SWEEP_BATCH };
}
