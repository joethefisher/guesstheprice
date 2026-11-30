# Runbook: `20261201000000_daily_seven_foundations` (Daily-7 D1)

Owner-gated. Spec: `daily-7-and-distribution` §4.1 / §4.2. The migration is
additive: it creates `DailySet`, adds six nullable or constant-default
columns to `Game`, relaxes `Game.totalRounds` to nullable, and adds two
indexes plus one FK. It drops, renames, rewrites and backfills nothing.

## Order: migrate first, then merge

**Apply the migration to prod BEFORE merging the D1 PR.** The D1 Prisma
client names the new columns in every unrestricted `Game` query
(`/api/games` create, `/api/score` and `/api/games/[id]` findUnique/update).
Against an unmigrated DB those queries fail with `P2022 column
Game.dailyNumber does not exist`, which breaks freeplay. The reverse order
is safe: pre-D1 code ignores the new columns (verified with the origin/main
Prisma client against a migrated DB).

## 1. Read-only pre-checks

Run from a checkout of the D1 branch, with prod env loaded into the shell
(not copied into the worktree):

```bash
cd ~/code/pricetag/idea.worktrees/daily-d1        # or: git worktree add <dir> origin/feat/daily-d1
set -a; source ~/code/pricetag/idea/.env; set +a  # prod DATABASE_URL / DIRECT_URL
psql "$DIRECT_URL" -c 'show server_version'                 # >= 11: ADD COLUMN ... DEFAULT is metadata-only
psql "$DIRECT_URL" -c 'select count(*) from "Game"'          # > ~1M: STOP, move the two indexes to a CONCURRENTLY migration
npx prisma migrate status                                    # exactly 1 pending: 20261201000000_daily_seven_foundations
```

Confirm a current backup exists (Supabase → Database → Backups / PITR).

## 2. Apply

```bash
npx prisma migrate deploy
```

Prisma runs the whole file as one transaction. `SET lock_timeout = '5s'`
makes it fail fast instead of queueing behind a slow query on `Game`
(which would block every read queued behind it).

If it fails with `P3018` / `55P03` (lock timeout), **nothing was applied**.
Mark it rolled back and retry at a quieter moment:

```bash
npx prisma migrate resolve --rolled-back 20261201000000_daily_seven_foundations
npx prisma migrate deploy
```

## 3. Verify

```bash
npx prisma migrate status                                      # "Database schema is up to date!"
psql "$DIRECT_URL" -c '\d "Game"'                               # 6 new columns, 2 new indexes, Game_dailyNumber_fkey
psql "$DIRECT_URL" -c 'select count(*) from "DailySet"'         # 0
psql "$DIRECT_URL" -c 'select counted, count(*) from "Game" group by 1'   # only counted = t
psql "$DIRECT_URL" -c 'select count(*) from "Game" where "totalRounds" is null'  # 0
```

Then merge the PR. After the Vercel deploy: play one freeplay game end to
end, load `/daily`, and check `GET /api/flags/staff` returns 404 (no
`STAFF_FLAG_TOKEN` set yet).

## Rollback

**Code:** revert the merge commit. Pre-D1 code runs fine on the migrated
schema, so this is always the first move.

**Schema (rarely needed; only after the code revert is live):** the
preflight must return `0` and `0`:

```sql
SELECT count(*) FROM "Game" WHERE "totalRounds" IS NULL OR "dailyNumber" IS NOT NULL OR "playerKey" IS NOT NULL;
SELECT count(*) FROM "DailySet";
```

Then run the down migration (`psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f down.sql`):

```sql
SET lock_timeout = '5s';
BEGIN;
ALTER TABLE "Game" DROP CONSTRAINT IF EXISTS "Game_dailyNumber_fkey";
DROP INDEX IF EXISTS "Game_dailyNumber_playerKey_key";
DROP INDEX IF EXISTS "Game_dailyNumber_counted_completedAt_totalScore_idx";
DROP TABLE IF EXISTS "DailySet";
ALTER TABLE "Game"
  DROP COLUMN IF EXISTS "counted",
  DROP COLUMN IF EXISTS "dailyNumber",
  DROP COLUMN IF EXISTS "excludeReason",
  DROP COLUMN IF EXISTS "ipHash",
  DROP COLUMN IF EXISTS "percentileAtFinish",
  DROP COLUMN IF EXISTS "playerKey",
  ALTER COLUMN "totalRounds" SET NOT NULL;
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261201000000_daily_seven_foundations';
COMMIT;
```

If the preflight is violated, the `SET NOT NULL` aborts the whole
transaction and nothing changes (rehearsed locally). Once D2 writes daily
rows, schema rollback stops being an option: roll back by unsetting
`DAILY7_START_NUMBER` instead (spec §4.2 step 4).

## New env vars (all optional; absent = current behaviour)

| Var | Effect |
|---|---|
| `DAILY7_START_NUMBER` | First daily number that runs seven-house. Unset = never. Read by D2+. |
| `FEATURE_FREE_ENDLESS` | `1` = endless Free mode. Read by F1. |
| `STAFF_FLAG_TOKEN` | Enables `GET /api/flags/staff?token=…`. Must be ≥ 32 chars (`openssl rand -hex 32`). Unset or shorter = route returns 404. Rotating it revokes all staff cookies. |
