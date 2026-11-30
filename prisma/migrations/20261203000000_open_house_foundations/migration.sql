-- Open House foundations (spec multiplayer §7, milestone P1).
-- Owner-gated; see docs/open-house-p1-migration-runbook.md.
--
-- Additive only: two new tables, one nullable column on "Game", one unique
-- index on "Game" and two FKs. Nothing is dropped, renamed, rewritten or
-- backfilled. Existing rows: "openHouseGameId" NULL; Postgres NULLs never
-- collide, so the new unique index can't reject any existing or future
-- non-Open-House row.
--
-- Independent of the daily D2 migration 20261202000000_daily_identity_check
-- (one CHECK on "Game" over dailyNumber/playerKey/gameType): neither touches
-- what the other creates, so they apply in either order.
--
-- The new tables come first, so the ACCESS EXCLUSIVE lock on "Game" (taken
-- by the ALTER below and held to COMMIT) covers only the Game statements.
-- Fail fast instead of queueing behind a long-running query on "Game".
SET lock_timeout = '5s';

-- CreateTable
CREATE TABLE "OpenHouse" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "hostKey" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "settings" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'lobby',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OpenHouse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OpenHouseGame" (
    "id" TEXT NOT NULL,
    "openHouseId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "settings" JSONB NOT NULL,
    "listingIds" TEXT[],
    "answers" INTEGER[],
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "standings" JSONB,

    CONSTRAINT "OpenHouseGame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OpenHouse_code_key" ON "OpenHouse"("code");

-- CreateIndex
CREATE INDEX "OpenHouse_expiresAt_idx" ON "OpenHouse"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "OpenHouseGame_openHouseId_seq_key" ON "OpenHouseGame"("openHouseId", "seq");

-- AddForeignKey
ALTER TABLE "OpenHouseGame" ADD CONSTRAINT "OpenHouseGame_openHouseId_fkey" FOREIGN KEY ("openHouseId") REFERENCES "OpenHouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "openHouseGameId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Game_openHouseGameId_playerKey_key" ON "Game"("openHouseGameId", "playerKey");

-- AddForeignKey
ALTER TABLE "Game" ADD CONSTRAINT "Game_openHouseGameId_fkey" FOREIGN KEY ("openHouseGameId") REFERENCES "OpenHouseGame"("id") ON DELETE SET NULL ON UPDATE CASCADE;
