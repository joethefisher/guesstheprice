-- Rollback for 20261202000000_daily_identity_check (Daily-7 D2).
-- Owner-gated; see docs/daily-d2-migration-runbook.md ("Rollback").
-- `prisma migrate deploy` only runs migration.sql; this file is never applied
-- automatically. Run it by hand:
--
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/migrations/20261202000000_daily_identity_check/down.sql
--
-- Dropping a CHECK loses no data, and D2 code doesn't depend on it, so this
-- can run at any time. The preflight RAISEs (rolling back everything) unless
-- the database is exactly in the state this migration leaves it in: the
-- constraint exists with the expected definition and the migration is
-- recorded as finished. Roll this back BEFORE the D1 rollback (D1's down.sql
-- refuses to run while this constraint exists).

\set ON_ERROR_STOP on
SET lock_timeout = '5s';

BEGIN;

LOCK TABLE "Game" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  def text;
  recorded bigint;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def
    FROM pg_constraint
   WHERE conname = 'Game_daily_identity_check' AND conrelid = '"Game"'::regclass;
  SELECT count(*) INTO recorded
    FROM "_prisma_migrations"
   WHERE migration_name = '20261202000000_daily_identity_check' AND finished_at IS NOT NULL AND rolled_back_at IS NULL;
  IF def IS NULL OR recorded <> 1
     OR position('"playerKey" IS NOT NULL' in def) = 0
     OR position('"gameType" <> ''daily''' in def) = 0 THEN
    RAISE EXCEPTION 'D2 rollback preflight failed: constraint=%, recorded migration rows=%. Nothing was changed.',
      coalesce(def, '<missing>'), recorded;
  END IF;
  RAISE NOTICE 'D2 rollback preflight passed: %', def;
END
$$;

ALTER TABLE "Game" DROP CONSTRAINT "Game_daily_identity_check";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261202000000_daily_identity_check';

COMMIT;
