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
npx prisma migrate status                                    # exactly 1 pending: 20261201000000_daily_seven_foundations
```

Confirm a current backup exists (Supabase → Database → Backups / PITR).

## Locking: what blocks, for how long, and the STOP rule

**Prod size** (read-only count, 2026-11-29 6:25 PM PT): `"Game"` **181 rows
(168 kB)**, `"Round"` 277.

Prisma runs the whole file as **one transaction**. Its first statement
(`ALTER TABLE "Game" …`) takes an `ACCESS EXCLUSIVE` lock on `"Game"` and
holds it until `COMMIT`, i.e. through both `CREATE INDEX` builds and the FK.
While it is held, **every read and write on `"Game"` waits**: freeplay
start/score, `/api/games/[id]`, profile and leaderboard reads. At 181 rows
that is **milliseconds**.

`SET lock_timeout = '5s'` bounds only the wait to *acquire* the lock, not
how long it is held. While the migration waits (up to 5 s), queries that
arrive after it queue behind it, so the worst case is ≤ 5 s of waiting plus
the hold time. For scale (local PG 16, independent review): 0.22 s held at
100k rows; 2.8 s at 1M idle; 16 s at 1M under load, with 8/8 clients
blocked, reads included.

**STOP rule.** Re-count immediately before step 2. Don't trust the number
above:

```bash
psql "$DIRECT_URL" -Atc 'select count(*) from "Game"'      # > 100000 → STOP
```

If `"Game"` has **more than 100,000 rows, STOP**. Don't apply this
migration; switch to the CONCURRENTLY plan below (new owner gate, rehearse
it first).

**CONCURRENTLY plan** (only if the STOP rule trips). Replace the single
migration with four, so nothing holds `ACCESS EXCLUSIVE` for longer than a
catalog update. The final schema is identical, so `migrate diff` must still
report no drift:

1. `…_a`: the `ADD COLUMN`s, `DROP NOT NULL`, `CREATE TABLE "DailySet"`, and
   the FK added `NOT VALID`. Metadata only: milliseconds at any size.
2. `…_b`: **alone in its file**, `CREATE INDEX CONCURRENTLY
   "Game_dailyNumber_counted_completedAt_totalScore_idx" ON "Game"(…)`.
3. `…_c`: **alone in its file**, `CREATE UNIQUE INDEX CONCURRENTLY
   "Game_dailyNumber_playerKey_key" ON "Game"(…)`.
4. `…_d`: `ALTER TABLE "Game" VALIDATE CONSTRAINT "Game_dailyNumber_fkey"`
   (`SHARE UPDATE EXCLUSIVE`: reads and writes continue).

`CONCURRENTLY` can't run in a transaction block. Prisma runs a
single-statement file outside one, but any second statement (even
`SET lock_timeout`) makes it a block. Verified locally: one statement
applies; with `SET` it fails `P3018` / `25001`. Concurrent builds don't block
reads or writes. A failed build leaves an `INVALID` index: run `DROP INDEX
CONCURRENTLY` on it, then `migrate resolve --rolled-back`, then retry.

## 2. Apply

Re-run the STOP-rule count above first. Then:

```bash
npx prisma migrate deploy
```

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

**Schema (rarely needed; only after the code revert is live):** run the
committed rollback file. Don't paste SQL by hand:

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
  -f prisma/migrations/20261201000000_daily_seven_foundations/down.sql
```

`down.sql` is one transaction (`prisma migrate deploy` never runs it). It
first locks `"Game"` and `"DailySet"` (`ACCESS EXCLUSIVE`, `lock_timeout`
5s, so reads on `Game` wait for milliseconds, as in the forward
migration). Then a `DO $$ … RAISE EXCEPTION … $$` **preflight aborts the
whole rollback** if any of these exist:

- a `"DailySet"` row
- a `"Game"` with `"dailyNumber"` or `"playerKey"` set
- a `"Game"` with `"totalRounds"` NULL

On abort, psql exits non-zero and prints the three counts. Nothing is
dropped. The table lock means no writer can add a row between the check
and the drops. On success it drops the FK, both indexes, `DailySet` and the
six columns, restores `totalRounds NOT NULL`, and deletes the
`_prisma_migrations` row. The schema then matches `origin/main` exactly,
and `migrate deploy` can re-apply forward. Without `IF EXISTS`, a second
run (or a run on an unmigrated DB) also aborts with nothing changed.

To see the counts without running the rollback:

```sql
SELECT (SELECT count(*) FROM "DailySet") AS daily_sets,
       (SELECT count(*) FROM "Game" WHERE "dailyNumber" IS NOT NULL OR "playerKey" IS NOT NULL) AS daily_games,
       (SELECT count(*) FROM "Game" WHERE "totalRounds" IS NULL) AS null_rounds;
```

All rehearsed on local PG 16: each violation aborts with exit 3 and all
six columns, both indexes, the FK and the migration row intact. A clean DB
rolls back, matches `origin/main` with no drift, and re-applies. Legacy
rows are checksum-identical throughout. Once D2 writes daily rows, schema
rollback stops being an option: roll back by unsetting
`DAILY7_START_NUMBER` instead (spec §4.2 step 4).

## New env vars (all optional; absent = current behaviour)

| Var | Effect |
|---|---|
| `DAILY7_START_NUMBER` | First daily number that runs seven-house. Unset = never. Read by D2+. |
| `FEATURE_FREE_ENDLESS` | `1` = endless Free mode. Read by F1. |
| `STAFF_FLAG_TOKEN` | Enables `GET /api/flags/staff?token=…`. Must be ≥ 32 chars (`openssl rand -hex 32`). Unset or shorter = route returns 404. Rotating it revokes all staff cookies. Sentry events redact any `token` query param (`src/lib/sentry-scrub.ts`); Vercel request logs can still show it. |
