-- Daily-7 foundations (spec daily-7-and-distribution §4.1 / §4.2, milestone D1).
--
-- Additive only: one new table, nullable / constant-default columns on
-- "Game", two new indexes, one FK, and one constraint RELAXATION
-- ("totalRounds" DROP NOT NULL). Nothing is dropped, renamed, rewritten or
-- backfilled. A constant DEFAULT is metadata-only on PG >= 11 (no table
-- rewrite). Existing rows: counted = true, every other new column NULL.
--
-- Fail fast instead of queueing behind a long-running query on "Game"
-- (a queued ACCESS EXCLUSIVE lock would block all reads behind it).
SET lock_timeout = '5s';

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "counted" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "dailyNumber" INTEGER,
ADD COLUMN     "excludeReason" TEXT,
ADD COLUMN     "ipHash" TEXT,
ADD COLUMN     "percentileAtFinish" DOUBLE PRECISION,
ADD COLUMN     "playerKey" TEXT,
ALTER COLUMN "totalRounds" DROP NOT NULL;

-- CreateTable
CREATE TABLE "DailySet" (
    "dailyNumber" INTEGER NOT NULL,
    "dateET" TEXT NOT NULL,
    "listingIds" TEXT[],
    "answers" INTEGER[],
    "seedVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailySet_pkey" PRIMARY KEY ("dailyNumber")
);

-- CreateIndex
CREATE INDEX "Game_dailyNumber_counted_completedAt_totalScore_idx" ON "Game"("dailyNumber", "counted", "completedAt", "totalScore");

-- CreateIndex
CREATE UNIQUE INDEX "Game_dailyNumber_playerKey_key" ON "Game"("dailyNumber", "playerKey");

-- AddForeignKey
ALTER TABLE "Game" ADD CONSTRAINT "Game_dailyNumber_fkey" FOREIGN KEY ("dailyNumber") REFERENCES "DailySet"("dailyNumber") ON DELETE SET NULL ON UPDATE CASCADE;
