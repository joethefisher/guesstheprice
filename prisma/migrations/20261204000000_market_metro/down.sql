-- Rollback for 20261204000000_market_metro (market modes M2).
-- Owner-gated; see docs/market-m2-migration-runbook.md ("Rollback").
-- `prisma migrate deploy` only runs migration.sql; this file is never applied
-- automatically. Run it by hand, AFTER the code revert is live:
--
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/migrations/20261204000000_market_metro/down.sql
--
-- One transaction. Both tables are locked first, so no writer can add a row
-- between the check and the drops. The preflight RAISEs (and so rolls back
-- everything, nothing changed) if dropping would lose data that can't be
-- recomputed, or would silently take later work with it:
--   * any "Game" with "market" set           (player runs in a market mode)
--   * any "Listing" with "lastSeenAt" set    (ingest freshness history)
--   * any index, constraint, view or other object that depends on
--     Listing.metro / Listing.lastSeenAt / Game.market, other than this
--     migration's own "Listing_metro_idx"   (a later migration built on them)
-- Listing.metro values do NOT block: they are derived from the map and
-- scripts/backfill-metro.ts recomputes them after a re-apply.
-- No IF EXISTS anywhere: a second run, or a run on an unmigrated DB, also
-- aborts with nothing changed.

\set ON_ERROR_STOP on
SET lock_timeout = '5s';

BEGIN;

LOCK TABLE "Listing", "Game" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  market_games bigint;
  seen_rows    bigint;
  metro_rows   bigint;
  dependents   bigint;
BEGIN
  SELECT count(*) INTO market_games FROM "Game" WHERE "market" IS NOT NULL;
  SELECT count(*) INTO seen_rows    FROM "Listing" WHERE "lastSeenAt" IS NOT NULL;
  SELECT count(*) INTO metro_rows   FROM "Listing" WHERE "metro" IS NOT NULL;
  SELECT count(*) INTO dependents
  FROM pg_depend d
  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
  WHERE ((d.refobjid = '"Listing"'::regclass AND a.attname IN ('metro', 'lastSeenAt'))
      OR (d.refobjid = '"Game"'::regclass AND a.attname = 'market'))
    AND NOT (d.classid = 'pg_class'::regclass AND d.objid = '"Listing_metro_idx"'::regclass);
  IF market_games > 0 OR seen_rows > 0 OR dependents > 0 THEN
    RAISE EXCEPTION 'M2 rollback preflight failed: Game rows with market=%, Listing rows with lastSeenAt=%, other objects depending on the columns=%. Nothing was changed. Roll back by reverting the code instead: the columns are inert (spec market-modes 6, Rollback).',
      market_games, seen_rows, dependents;
  END IF;
  RAISE NOTICE 'M2 rollback preflight passed (0 / 0 / 0); dropping % recomputable Listing.metro values', metro_rows;
END
$$;

DROP INDEX "Listing_metro_idx";
ALTER TABLE "Listing"
  DROP COLUMN "lastSeenAt",
  DROP COLUMN "metro";
ALTER TABLE "Game" DROP COLUMN "market";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261204000000_market_metro';

COMMIT;
