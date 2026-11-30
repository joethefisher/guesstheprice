# Runbook: `20261204000000_market_metro` (market modes M2)

Owner-gated. Spec: `market-modes` §6 (milestone M2). Two prod steps need the
owner: **applying the migration** and **`backfill-metro --apply`**.

The migration is additive. It adds three nullable columns with no default
(`Listing.metro`, `Listing.lastSeenAt`, `Game.market`) and one index
(`Listing_metro_idx`). It drops, renames, rewrites and backfills nothing.
The metro values come from `scripts/backfill-metro.ts` after the merge.

**Independent of the other pending migrations.** Those are
`20261202000000_daily_identity_check` (#16, a CHECK on `Game`) and
`20261203000000_open_house_foundations` (#18, the `OpenHouse*` tables plus
`Game.openHouseGameId`). Neither touches what this migration creates, and
this one touches nothing they create, so the three **apply in any order**.

This was rehearsed both ways on local PG 16 and PG 17:
- M2 first, then #16 and #18. Their older timestamps land "out of order", and `migrate deploy` applies them.
- #16 and #18 first, then M2.

`prisma migrate diff` between the two end states is empty. `down.sql` still
works with #16 and #18 applied.

## Order: migrate → merge → backfill dry run → backfill `--apply`

1. **Apply the migration to prod BEFORE merging.** The M2 Prisma client names
   the new columns in every unrestricted `Listing` / `Game` query, such as
   `prisma.game.create` in `/api/games` and the `findUnique` calls in
   `/api/score` and `/api/games/[id]`. Against an unmigrated DB those fail
   with `P2022 The column Game.market does not exist`, and that breaks
   freeplay. The reverse order is safe: the origin/main client works
   unchanged on a migrated DB. Both directions were verified locally.
2. **Merge.** From then on, `persist` (ingest) sets `metro` and `lastSeenAt`
   on every listing it creates or updates.
3. **Backfill dry run.** Read-only, so it is safe at any time, even before
   step 1.
4. **Backfill `--apply`** (owner gate). The columns are inert until M3 reads
   them, so there's no rush: steps 3 and 4 can run any time after step 2.

## 1. Read-only pre-checks

Run from a checkout of this branch, with the prod env loaded into the shell
(don't copy it into the worktree):

```bash
cd ~/code/pricetag/idea.worktrees/market-m2      # or: git worktree add <dir> origin/feat/market-m2
set -a; source ~/code/pricetag/idea/.env; set +a # prod DATABASE_URL / DIRECT_URL
psql "$DIRECT_URL" -c 'show server_version'      # 17.6 on 2026-11-30
npx prisma migrate status                         # pending: 20261204000000_market_metro (+ #16/#18 if still unapplied)
```

Confirm that a current backup exists (Supabase → Database → Backups / PITR).

## Locking: what blocks, for how long, and the STOP rule

**Prod size** (read-only count, 2026-11-30 3:35 AM PT):

| Table | Rows | Size |
|---|---|---|
| `"Listing"` | **8,068** (7,939 playable) | 4.3 MB total, 2.3 MB heap |
| `"Game"` | **229** | 224 kB |

Prisma runs the whole file as **one transaction**, and every lock below is
held until `COMMIT`:

| Statement | Lock | Cost |
|---|---|---|
| `ALTER TABLE "Listing" ADD COLUMN "lastSeenAt", ADD COLUMN "metro"` | `ACCESS EXCLUSIVE` on `Listing` | Catalog-only: no default, so no rewrite at any size |
| `CREATE INDEX "Listing_metro_idx"` | `SHARE`, already covered by the above | One scan of `Listing`. Every value is NULL, so the index is tiny |
| `ALTER TABLE "Game" ADD COLUMN "market"` | `ACCESS EXCLUSIVE` on `Game` | Catalog-only |

While these locks are held, **every read and write on `Listing` and `Game`
waits**. That covers every play (`/api/listings`, `/api/score`, the daily),
the city pages, profile and leaderboard.

**Measured hold time:** the exact migration body on a local copy with 8,068
prod-shaped rows took **2.2 ms of statement time** (1.5 ms of it the index
build). That was on local PG 16 and PG 17, inside a transaction that was then
rolled back.

`SET lock_timeout = '5s'` bounds only the wait to *acquire* each lock, not how
long it is held. Queries that arrive while the migration waits queue behind
it. The waits add up: `Listing` is already locked (from its `ALTER`) while the
migration waits up to 5 s more for `Game`. Worst case, reads on `Listing` block
**~10 s** (5 s queued behind the `Listing` wait, then 5 s held during the `Game`
wait), reads on `Game` up to 5 s, plus milliseconds of hold. A timeout on
either lock rolls everything back.

**STOP rule.** Re-count immediately before step 2. Don't trust the numbers
above, because M4 ingest grows `Listing`:

```bash
psql "$DIRECT_URL" -Atc 'select count(*) from "Listing"'   # > 100000 → STOP
```

If `"Listing"` has **more than 100,000 rows, STOP** and don't apply this file.
Only the index build scales with rows. Instead, split the migration in two
(new owner gate; rehearse it first). The final schema is identical, so
`migrate diff` must still show no drift:

1. `…_a`: the two `ALTER TABLE … ADD COLUMN` statements plus `SET lock_timeout`. Catalog-only: milliseconds at any size.
2. `…_b`, **alone in its file**: `CREATE INDEX CONCURRENTLY "Listing_metro_idx" ON "Listing"("metro")`.

`CONCURRENTLY` can't run inside a transaction block. Prisma runs a
single-statement file outside one, but any second statement (even a `SET`)
makes the file a block and fails with `25001`.

## 2. Apply

Re-run the STOP-rule count above first. Then:

```bash
npx prisma migrate deploy
```

If it fails with `P3018` / `55P03` (lock timeout), **nothing was applied**.
Mark it rolled back and retry at a quieter moment:

```bash
npx prisma migrate resolve --rolled-back 20261204000000_market_metro
npx prisma migrate deploy
```

## 3. Verify

```bash
npx prisma migrate status                                   # "Database schema is up to date!" (or only #16/#18 pending)
psql "$DIRECT_URL" -c '\d "Listing"'                         # metro text, lastSeenAt timestamp(3), "Listing_metro_idx" btree (metro)
psql "$DIRECT_URL" -c '\d "Game"'                            # market text
psql "$DIRECT_URL" -Atc 'select count(*) from "Listing" where metro is not null or "lastSeenAt" is not null'   # 0
psql "$DIRECT_URL" -Atc 'select count(*) from "Game" where market is not null'                                 # 0
```

Then merge the PR. After the Vercel deploy, play one freeplay game end to end.

## 4. Backfill `Listing.metro`

`scripts/backfill-metro.ts` (or `npm run backfill:metro`) connects over
`DIRECT_URL` and falls back to `DATABASE_URL`. It prints the masked target
first.

**Dry run** (the default). It runs one `REPEATABLE READ, READ ONLY`
transaction, verified with `SHOW transaction_read_only` before any other
statement, and aborts otherwise. Postgres rejects any write in it. It works
before the migration too: the stored metro is read as NULL.

```bash
npx tsx scripts/backfill-metro.ts --out=/tmp/backfill-metro-dryrun.txt
```

The summary shows:
- the rows per metro it would set
- the per-metro row and playable counts after the backfill
- the unmapped city values in states that have a metro

**Prod dry run (2026-11-30, pre-migration):** 8,068 rows scanned; **it would
set 5,867** across 41 metros, and 2,201 stay metro-less. Highlights: nyc 204
(200 playable), la 282 (280), sf-bay 158 (154). The full summary is in the
vault at `kb/projects/guesstheprice/data/backfill-metro-dryrun-2026-11-30.txt`.
A local copy with the same (state, city, ZIP, playable) mix also planned
exactly 5,867 and then wrote exactly 5,867.

**Apply (owner gate):**

```bash
npx tsx scripts/backfill-metro.ts --apply
```

- **Batches.** It scans 500 rows at a time by id (17 batches at today's size).
  Each batch is its own short transaction (`lock_timeout` 5s,
  `statement_timeout` 60s) with one guarded `UPDATE`.
- **What it touches.** It updates only rows whose computed metro differs and
  whose city, state and ZIP still match what it read. It takes row locks on
  those rows only, for milliseconds, and never a table lock. Play continues
  throughout. It writes only `Listing.metro`: `updatedAt` and `lastSeenAt`
  are untouched.
- **Progress.** After each committed batch it prints a progress line:
  `batch N: scanned · planned · wrote · total written · cursor <id>`.
- **Idempotent.** A second run plans 0 and writes 0. That was verified
  locally, including that no row is rewritten (`xmin` unchanged).
- **Resumable.** If it is interrupted (exit 1), the batches already committed
  stay. Re-run the same command and it skips rows that already match, or pass
  `--after=<last logged cursor>`. `--max-batches=N` stops early on purpose
  (exit 2) and prints the `--after` to resume from.
- **Skipped rows.** `skipped > 0` means an ingest changed a row's address
  between the read and the write. Re-run to pick those rows up.

Verify the result with a second dry run, which should say "would write 0":

```bash
npx tsx scripts/backfill-metro.ts
```

**Re-run `--apply` after every `METRO_MAP_VERSION` bump** (after the deploy
that ships the new map). It moves or clears only the rows whose metro
changed; the dry run lists them under "MAP CHANGES".

## Rollback

**Code:** revert the merge commit. The pre-M2 code runs fine on the migrated
schema (verified), so this is always the first move. The columns are then
inert.

**Schema** (rarely needed, and only after the code revert is live): run the
committed rollback file. Don't paste SQL by hand.

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
  -f prisma/migrations/20261204000000_market_metro/down.sql
```

`prisma migrate deploy` never runs `down.sql`. It is one transaction:

1. It locks `"Listing"` and `"Game"` (`ACCESS EXCLUSIVE`, `lock_timeout` 5s;
   milliseconds, as in the forward migration).
2. A `DO $$ … RAISE EXCEPTION … $$` **preflight aborts the whole rollback** if
   any of these exist:
   - a `"Game"` with `market` set (player runs in a market mode, M3+)
   - a `"Listing"` with `lastSeenAt` set (ingest freshness history, written
     by any ingest after the merge)
   - any index, constraint, view or other object that depends on the three
     columns, other than this migration's `Listing_metro_idx` (a later
     migration built on them)

   On abort, psql exits non-zero and prints the three counts. Nothing is
   dropped.

Backfilled `metro` values do **not** block the rollback: they are recomputable
from the map.

On success it drops the index and the three columns and deletes the
`_prisma_migrations` row. The schema then matches `origin/main` exactly, and
`migrate deploy` can re-apply. With no `IF EXISTS`, a second run (or a run on
an unmigrated DB) also aborts with nothing changed.

Once the first post-merge ingest has run, `lastSeenAt` is set and the schema
rollback is closed by design. Roll back by reverting the code instead. The
spec allows no down-migration until M6 has been stable for 14 days.

To see the counts without running the rollback:

```sql
SELECT (SELECT count(*) FROM "Game" WHERE market IS NOT NULL) AS market_games,
       (SELECT count(*) FROM "Listing" WHERE "lastSeenAt" IS NOT NULL) AS seen_rows,
       (SELECT count(*) FROM "Listing" WHERE metro IS NOT NULL) AS metro_rows_recomputable;
```

## Rehearsal (local only)

`scripts/rehearse-market-m2.sh` refuses any host but localhost. It covers:
- a fresh DB, with no drift against `schema.prisma`
- a pre-M2 copy with representative rows: migrated with every pre-existing
  value checksum-identical, then backfilled with a dry run, an apply and a
  second apply that writes 0
- the apply order against #16 and #18
- each `down.sql` preflight violation (exit 3, nothing changed)
- a clean rollback to the `origin/main` schema, a second run that aborts, and
  a re-apply

```bash
REHEARSE_PG=postgresql://postgres@127.0.0.1:54340 \
REHEARSE_ROWS_TSV=/tmp/prod-mix.tsv \
REHEARSE_EXTRA_MIGRATIONS="/tmp/extra/20261202000000_daily_identity_check /tmp/extra/20261203000000_open_house_foundations" \
  scripts/rehearse-market-m2.sh            # == PASS: 29 checks (PG 16.16 and 17.x, 2026-11-30)
```

`REHEARSE_ROWS_TSV` is an aggregate `(state, city, zipCode, playable, n)` mix.
For the rehearsal it was taken read-only from prod and kept out of the repo.
Without it, the script uses a built-in synthetic mix.

The backfill and persist integration tests run against a local migrated DB:

```bash
M2_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54340/m2_test \
  npx vitest run src/lib/markets/__tests__/backfill-metro.db.test.ts
```

CI skips them because it has no database.
