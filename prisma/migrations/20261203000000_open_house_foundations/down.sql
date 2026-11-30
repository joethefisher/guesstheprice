-- Rollback for 20261203000000_open_house_foundations (Open House P1).
-- Owner-gated; see docs/open-house-p1-migration-runbook.md ("Rollback").
-- `prisma migrate deploy` only runs migration.sql; this file is never applied
-- automatically. Run it by hand, AFTER the code revert is live:
--
--   psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/migrations/20261203000000_open_house_foundations/down.sql
--
-- One transaction. The preflight RAISEs (and so rolls back everything) if
-- any Open House data exists, because dropping it would lose player results:
--   * any "OpenHouse" row
--   * any "OpenHouseGame" row
--   * any "Game" with "openHouseGameId" set, or with gameType 'openhouse'
-- The three tables are locked first, so no writer can add such a row between
-- the check and the drops.
--
-- Touches nothing the daily migrations created: D2's "Game_daily_identity_check"
-- (if applied) stays in place either way.

\set ON_ERROR_STOP on
SET lock_timeout = '5s';

BEGIN;

LOCK TABLE "Game", "OpenHouse", "OpenHouseGame" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  open_houses bigint;
  oh_games    bigint;
  oh_rows     bigint;
BEGIN
  SELECT count(*) INTO open_houses FROM "OpenHouse";
  SELECT count(*) INTO oh_games    FROM "OpenHouseGame";
  SELECT count(*) INTO oh_rows     FROM "Game" WHERE "openHouseGameId" IS NOT NULL OR "gameType" = 'openhouse';
  IF open_houses > 0 OR oh_games > 0 OR oh_rows > 0 THEN
    RAISE EXCEPTION 'Open House P1 rollback preflight failed: OpenHouse rows=%, OpenHouseGame rows=%, Open House Game rows=%. Nothing was changed. Roll back by unsetting FEATURE_OPEN_HOUSE instead.',
      open_houses, oh_games, oh_rows;
  END IF;
  RAISE NOTICE 'Open House P1 rollback preflight passed (0 / 0 / 0)';
END
$$;

ALTER TABLE "Game" DROP CONSTRAINT "Game_openHouseGameId_fkey";
DROP INDEX "Game_openHouseGameId_playerKey_key";
ALTER TABLE "Game" DROP COLUMN "openHouseGameId";
DROP TABLE "OpenHouseGame";
DROP TABLE "OpenHouse";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261203000000_open_house_foundations';

COMMIT;
