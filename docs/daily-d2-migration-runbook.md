# Runbook: `20261202000000_daily_identity_check` (Daily-7 D2)

Owner-gated. Spec: `daily-7-and-distribution` §3, §4.1; D1 review items 7a
and 7b (PR #15). The migration adds **one CHECK constraint** to `"Game"`.
It adds, drops, renames, rewrites and backfills nothing, and
`prisma/schema.prisma` is unchanged (Prisma doesn't model CHECK
constraints), so the generated client is byte-identical to main's.

```sql
ALTER TABLE "Game" ADD CONSTRAINT "Game_daily_identity_check" CHECK (
  ("dailyNumber" IS NULL OR "playerKey" IS NOT NULL)        -- 7a: no (n, NULL) rows that escape the unique index
  AND ("gameType" <> 'daily' OR "dailyNumber" IS NOT NULL)  -- 7b: deleting a played DailySet is refused (SET NULL now fails)
);
```

## Order: either way

D2 code never relies on the constraint: the attempt route always writes
`dailyNumber` + `playerKey` together, nothing deletes `DailySet`, and no
code path expects or handles the CHECK error (the route suites run against
an in-memory fake that has no CHECK at all). So it can be applied before or
after merging D2; main's code was also run against a DB that has it (the
flags-off A/B run in the PR). **Recommended:
apply it before `DAILY7_START_NUMBER` or `STAFF_FLAG_TOKEN` is ever set**,
i.e. before the first daily row exists, so the constraint guards every
daily row from the start.

## 1. Read-only pre-checks

From a checkout of `feat/daily-d2`, with prod env loaded into the shell
(not copied into the worktree):

```bash
cd ~/code/pricetag/idea.worktrees/daily-d2        # or: git worktree add <dir> origin/feat/daily-d2
set -a; source ~/code/pricetag/idea/.env; set +a  # prod DATABASE_URL / DIRECT_URL
npx prisma migrate status                          # exactly 1 pending: 20261202000000_daily_identity_check
psql "$DIRECT_URL" -Atc 'select count(*) from "Game"'          # STOP rule below
psql "$DIRECT_URL" -Atc "select count(*) from \"Game\" where (\"dailyNumber\" is not null and \"playerKey\" is null) or (\"gameType\" = 'daily' and \"dailyNumber\" is null)"   # must be 0
```

If the second count isn't 0, STOP: the ADD would fail (atomically, nothing
applied; rehearsed below), and those rows need a look first. On prod today
every row is legacy free play with NULL daily columns, so it is 0.

Confirm a current backup exists (Supabase → Database → Backups / PITR).

## Locking and the STOP rule

`ADD CONSTRAINT … CHECK` takes an `ACCESS EXCLUSIVE` lock on `"Game"` and
scans the table once to validate. Every read and write on `"Game"` waits for
the scan: **milliseconds** at prod's size (181 rows, 2026-11-29).
`SET lock_timeout = '5s'` makes it fail fast (nothing applied) instead of
queueing behind a long reader.

**STOP rule:** if `"Game"` has **more than 100,000 rows**, don't apply this
file. Use the two-step form instead (new owner gate): `ADD CONSTRAINT … NOT
VALID` (instant, no scan) in one migration, then `VALIDATE CONSTRAINT` (scan
under `SHARE UPDATE EXCLUSIVE`, which doesn't block reads or writes) in a
second.

## 2. Apply

```bash
npx prisma migrate deploy
# on P3018 / 55P03 (lock timeout): nothing was applied →
#   npx prisma migrate resolve --rolled-back 20261202000000_daily_identity_check && npx prisma migrate deploy
```

## 3. Verify

```bash
npx prisma migrate status                                     # Database schema is up to date!
npx prisma migrate diff --from-url "$DIRECT_URL" --to-schema-datamodel prisma/schema.prisma --exit-code   # No difference detected, exit 0
psql "$DIRECT_URL" -Atc "select pg_get_constraintdef(oid) from pg_constraint where conname = 'Game_daily_identity_check'"
```

Then play one free-play game on prod (it must still work: legacy rows and
new free-play rows have NULL daily columns, which the constraint allows).

## Rollback

The constraint holds no data, so rollback loses nothing and can run at any
time:

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 -f prisma/migrations/20261202000000_daily_identity_check/down.sql
```

One transaction. Its preflight `RAISE`s (exit 3, nothing changed) unless the
constraint exists with the expected definition and the migration row is
recorded as finished; it then drops the constraint and deletes the
migration row, so `prisma migrate status` shows it pending again.

**Order with D1:** roll back D2 **first**. D1's `down.sql` now refuses to
run while `Game_daily_identity_check` exists, so `_prisma_migrations` can
never list D2 without D1.

## Local rehearsal (PG 16 on :54332; prod was never touched)

```
### 0. fresh DB, all migrations   [postgresql://***@localhost:54332/d2_rollback]
$ npx prisma migrate deploy
13 migrations found in prisma/migrations
Applying migration `20261201000000_daily_seven_foundations`
Applying migration `20261202000000_daily_identity_check`
All migrations have been successfully applied.
$ npx prisma migrate diff --from-url $DATABASE_URL --to-schema-datamodel prisma/schema.prisma --exit-code
No difference detected.
exit=0
    legacy freeplay row inserted
    state: check=1 | D2 row=1 | D1 row=1 | DailySet table=t
### 1. D1 down.sql while D2 is applied: must refuse
    psql:…/20261201000000_daily_seven_foundations/down.sql:44: ERROR:  D1 rollback preflight failed: roll back 20261202000000_daily_identity_check first (…). Nothing was changed.
    exit=3
    state: check=1 | D2 row=1 | D1 row=1 | DailySet table=t
### 2. D2 down.sql: succeeds
    NOTICE:  D2 rollback preflight passed: CHECK (((("dailyNumber" IS NULL) OR ("playerKey" IS NOT NULL)) AND (("gameType" <> 'daily'::text) OR ("dailyNumber" IS NOT NULL))))
    ALTER TABLE
    DELETE 1
    COMMIT
    exit=0
    state: check=0 | D2 row=0 | D1 row=1 | DailySet table=t
$ npx prisma migrate status
Following migration have not yet been applied:
20261202000000_daily_identity_check
### 3. D2 down.sql again: preflight refuses, nothing changed
    ERROR:  D2 rollback preflight failed: constraint=<missing>, recorded migration rows=0. Nothing was changed.
    exit=3
### 4. D1 down.sql now (clean DB): succeeds
    NOTICE:  D1 rollback preflight passed (0 / 0 / 0)
    COMMIT
    exit=0
    state: check=0 | D2 row=0 | D1 row=0 | DailySet table=f
    legacy row still there: 1
### 5. forward again
Applying migration `20261201000000_daily_seven_foundations`
Applying migration `20261202000000_daily_identity_check`
All migrations have been successfully applied.
No difference detected.
exit=0
### 6. D2 migration on a DB that already holds a violating row: fails atomically
    ERROR:  check constraint "Game_daily_identity_check" of relation "Game" is violated by some row
    constraint present after failure: 0
```

## Enabling the seven-house daily (later, D5; listed here so nothing is missed)

Server env, in this order (all server-only, never `NEXT_PUBLIC_`):

1. `DAILY_SEED_SECRET` (≥ 32 chars, `openssl rand -hex 32`). Without it the
   seven-house routes answer 503; they never fall back to a public hash.
2. `IP_HASH_SALT` (≥ 16 chars). Without it no `ipHash` is stored and the
   anonymous IP cap is off.
3. Optional: `STAFF_FLAG_TOKEN` (staff preview), `E2E_SECRET` (test header).
   Note: previews on a Vercel preview deployment write `DailySet` /
   `Game` rows to whatever database that deployment points at.
4. Last: `DAILY7_START_NUMBER` (D5, after D4 is verified on the staff
   preview). Unset it to roll back: later days go back to single house.

### Answer-leak guard: cost and scope (`src/lib/daily/guard.ts`)

- **Live sets** (`n >= DAILY7_START_NUMBER`) are guarded for every player.
  A frozen set is cached per instance for its life, so once the day's set
  exists (`/api/daily` freezes it on the day's first request) the guard on
  `/api/score`, `/api/listings(+batch)` and `/api/saved(+migrate)` costs
  no query. A *missing* live set is re-queried on every request on
  purpose: another instance may have just frozen it, and a negative cache
  could unguard it there. Expect one `DailySet` lookup per guarded request
  only between midnight ET and the first `/api/daily` of the day.
- **Preview sets** (`1_000_000 + n`) are guarded only for the preview
  session: a request with a valid `gtp_staff` cookie. Setting
  `STAFF_FLAG_TOKEN` adds **no** query to anyone else's requests, and a
  staff preview never pulls its seven houses out of other players' free
  play. For staff, a missing preview set is negative-cached for 60 s
  (`PREVIEW_MISS_TTL_MS`); the instance that freezes it guards it at once.
- If score/listings p95 rises after cutover, check `DailySet` query counts
  first: steady state must be zero per request.

### `/api/user/daily` after cutover

With `DAILY7_START_NUMBER` set, the route is import-only and refuses
(`409 server_owned`) any write once the stored row is server-owned (a v2
result, or a day on/after the cutover), whatever date the client sends,
including `null`. It also refuses a client-sent v2 result. The check and
the write take the same per-user advisory lock as the server credit
(`lockUserProgress`), so a racing import can't land after a credit. With
the flag unset the route runs its pre-D2 code path unchanged.
