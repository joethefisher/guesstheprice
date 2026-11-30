-- Market modes M2 (spec market-modes §6): Listing.metro + Listing.lastSeenAt
-- + an index on metro, and Game.market.
-- Owner-gated; see docs/market-m2-migration-runbook.md.
--
-- Additive only: three nullable columns with NO default (metadata-only on
-- any PG version: no table rewrite, no row touched) and one plain b-tree
-- index. Nothing is dropped, renamed, rewritten or backfilled here; the
-- metro values come from scripts/backfill-metro.ts (owner-gated --apply)
-- after the merge. Existing rows: all three columns NULL.
--
-- Independent of 20261202000000_daily_identity_check (#16: one CHECK on
-- "Game" over dailyNumber/playerKey/gameType) and
-- 20261203000000_open_house_foundations (#18: OpenHouse tables,
-- Game.openHouseGameId + its unique index/FK). Neither touches what this
-- creates and this touches nothing they create, so the three apply in any
-- order.
--
-- Prisma runs the file as one transaction, so both ACCESS EXCLUSIVE locks are
-- held until COMMIT (milliseconds at prod size: 8,068 Listing / 229 Game rows
-- on 2026-11-30). "Listing" goes first: the index build is the only step that
-- scans rows. lock_timeout makes it fail fast (nothing applied) instead of
-- queueing behind a long-running query, which would block every read behind
-- it.
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Listing" ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "metro" TEXT;

-- CreateIndex
CREATE INDEX "Listing_metro_idx" ON "Listing"("metro");

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "market" TEXT;
