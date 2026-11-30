-- Daily-7 D2 (spec daily-7-and-distribution): hardening for D1 review items
-- 7a and 7b. Owner-gated; see docs/daily-d2-migration-runbook.md.
--
-- Purely additive: ONE check constraint. No column, index, FK or data change,
-- and nothing in prisma/schema.prisma changes (Prisma does not model CHECK
-- constraints), so the generated client is identical and D2 code runs the
-- same with or without this migration applied.
--
--   7a  @@unique([dailyNumber, playerKey]) can't stop duplicate
--       (dailyNumber, NULL) rows: Postgres NULLs never collide. Clause 1
--       makes a daily row always carry a playerKey, so the unique index
--       always applies. (A playerKey without a dailyNumber stays allowed,
--       for Open House later.)
--   7b  Game.dailyNumber's FK is ON DELETE SET NULL, so deleting a DailySet
--       would silently orphan its attempts. Clause 2 forbids a daily game
--       without a dailyNumber, so that SET NULL now fails the CHECK and the
--       DELETE is refused (de facto RESTRICT) while the FK is left untouched.
--
-- Every existing row passes: all are gameType 'freeplay' with NULL
-- dailyNumber/playerKey (prod: 181 Game rows on 2026-11-29). The ADD
-- validates under an ACCESS EXCLUSIVE lock on "Game" (milliseconds at this
-- size); lock_timeout makes it fail fast instead of queueing reads.

SET lock_timeout = '5s';

ALTER TABLE "Game" ADD CONSTRAINT "Game_daily_identity_check" CHECK (
  ("dailyNumber" IS NULL OR "playerKey" IS NOT NULL)
  AND ("gameType" <> 'daily' OR "dailyNumber" IS NOT NULL)
);
