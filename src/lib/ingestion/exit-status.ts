import type { IngestionStats } from "./types";

/**
 * Why a finished `ingest:full` run must exit non-zero, or null when it may
 * exit 0. Pure, so the CLI's exit policy is unit-tested
 * (scripts/ingest.ts only maps the answer to process.exit).
 *
 * - found = 0: the API rejected us (lapsed subscription, bad key, quota).
 * - found > 0 but ingested = 0 (not a dry run): every persist failed. runPersist
 *   logs and swallows per-listing errors, so e.g. a merged-but-unapplied
 *   migration (P2022 missing column) would otherwise spend the RapidAPI quota
 *   and still exit 0.
 */
export function ingestFailureReason(
  stats: Pick<IngestionStats, "listingsFound" | "listingsIngested">,
  opts: { dryRun: boolean },
): string | null {
  if (stats.listingsFound === 0) {
    return (
      "Ingestion fetched 0 listings across all markets — treating as failure. " +
      "Check the fetch-stage errors above (e.g. RapidAPI 403 'not subscribed')."
    );
  }
  if (!opts.dryRun && stats.listingsIngested === 0) {
    return (
      `Ingestion found ${stats.listingsFound} listings but persisted 0 — treating as failure. ` +
      "Check the persist-stage errors above (e.g. a Prisma P2022 missing column means a migration " +
      "was merged but not applied to this database)."
    );
  }
  return null;
}
