-- Rollback for 20261201000000_daily_seven_foundations (Daily-7 D1).
-- Owner-gated; see docs/daily-d1-migration-runbook.md ("Rollback").
-- `prisma migrate deploy` only runs migration.sql; this file is never applied
-- automatically. Run it by hand, AFTER the code revert is live:
--
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/migrations/20261201000000_daily_seven_foundations/down.sql
--
-- One transaction. The preflight RAISEs (and so rolls back everything) if
-- any daily data exists, because dropping it would lose player results:
--   * any "DailySet" row
--   * any "Game" with "dailyNumber" or "playerKey" set
--   * any "Game" with "totalRounds" NULL (endless free games)
-- It also refuses while the D2 migration 20261202000000_daily_identity_check
-- is applied: roll that one back first (its own down.sql), so
-- _prisma_migrations never lists D2 without D1.
-- Both tables are locked first, so no writer can add such a row between
-- the check and the drops.

\set ON_ERROR_STOP on
SET lock_timeout = '5s';

BEGIN;

LOCK TABLE "Game", "DailySet" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  daily_sets  bigint;
  daily_games bigint;
  null_rounds bigint;
BEGIN
  SELECT count(*) INTO daily_sets  FROM "DailySet";
  SELECT count(*) INTO daily_games FROM "Game" WHERE "dailyNumber" IS NOT NULL OR "playerKey" IS NOT NULL;
  SELECT count(*) INTO null_rounds FROM "Game" WHERE "totalRounds" IS NULL;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Game_daily_identity_check' AND conrelid = '"Game"'::regclass) THEN
    RAISE EXCEPTION 'D1 rollback preflight failed: roll back 20261202000000_daily_identity_check first (prisma/migrations/20261202000000_daily_identity_check/down.sql). Nothing was changed.';
  END IF;
  IF daily_sets > 0 OR daily_games > 0 OR null_rounds > 0 THEN
    RAISE EXCEPTION 'D1 rollback preflight failed: DailySet rows=%, daily Game rows=%, Game rows with NULL totalRounds=%. Nothing was changed. Roll back by unsetting DAILY7_START_NUMBER instead (spec 4.2 step 4).',
      daily_sets, daily_games, null_rounds;
  END IF;
  RAISE NOTICE 'D1 rollback preflight passed (0 / 0 / 0)';
END
$$;

ALTER TABLE "Game" DROP CONSTRAINT "Game_dailyNumber_fkey";
DROP INDEX "Game_dailyNumber_playerKey_key";
DROP INDEX "Game_dailyNumber_counted_completedAt_totalScore_idx";
DROP TABLE "DailySet";
ALTER TABLE "Game"
  DROP COLUMN "counted",
  DROP COLUMN "dailyNumber",
  DROP COLUMN "excludeReason",
  DROP COLUMN "ipHash",
  DROP COLUMN "percentileAtFinish",
  DROP COLUMN "playerKey",
  ALTER COLUMN "totalRounds" SET NOT NULL;
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261201000000_daily_seven_foundations';

COMMIT;
