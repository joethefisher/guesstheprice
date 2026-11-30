# Runbook: `20261203000000_open_house_foundations` (Open House P1)

Owner-gated. Spec: `kb/projects/guesstheprice/specs/multiplayer.md` §7 / §12 (P1). The migration
is additive: it creates `OpenHouse` and `OpenHouseGame`, adds one nullable column
(`Game.openHouseGameId`), one unique index on `Game` (`openHouseGameId, playerKey`) and two FKs.
It drops, renames, rewrites and backfills nothing.

## Independent of D2

The daily D2 PR carries `20261202000000_daily_identity_check` (one `CHECK` on `"Game"` over
`dailyNumber` / `playerKey` / `gameType`). This migration has a later timestamp and touches none
of it, so **the two apply in either order**:

- D2 first, then this one: plain `migrate deploy`.
- This one first, D2 merged later: `prisma migrate deploy` applies the pending D2 migration even
  though its timestamp is earlier, and `migrate status` reports up to date.
- An Open House `Game` row (`dailyNumber` NULL, `playerKey` set, `gameType` `openhouse`) passes
  D2's CHECK; this `down.sql` leaves D2's CHECK in place.

All three rehearsed (step 4 of `scripts/rehearse-open-house-migration.sh`).

## Order: migrate first, then merge

**Apply the migration to prod BEFORE merging the P1 PR.** The P1 Prisma client names
`Game.openHouseGameId` in every unrestricted `Game` query (`/api/games` create, `/api/score` and
`/api/games/[id]` findUnique/update). Against an unmigrated DB those fail with `P2022 column
Game.openHouseGameId does not exist`, which breaks freeplay. The reverse order is safe: pre-P1 code
ignores the new tables and column.

Merging changes nothing visible: with `FEATURE_OPEN_HOUSE` unset every new route 404s (the sweep
cron answers its authenticated daily run with a 200 skip) and
`/api/score` + `/api/saved` make no extra call.

**Merge just after midnight ET.** P1 moves `/api/daily`'s cached getter into
`src/lib/daily/legacy-daily.ts` (same key parts and body). `unstable_cache` keys include the
compiled function text, so this deploy DOES change the key (measured on a production build:
`24f0d7a9…` on main, `1f1ce787…` on this branch) and recomputes today's house; a mid-day recompute
moves today's daily house if the eligible count changed since the morning (the existing rule in
that file).

**New cron** (`vercel.json`): `GET /api/cron/open-house-sweep` daily at 09:00 UTC, authorized by
the existing `CRON_SECRET` (checked first: 401 on a bad bearer, 404 if unset). While the flag is
off an authenticated run is a 200 `{"skipped":"feature_off"}` that touches no DB or Redis, so the
daily cron doesn't log failures while dark. When on, it deletes Open House rows
made by preview deployments (`settings.env = "staging"`) once they are 24 h old and releases their
`oh:active` claims (spec §9.8: previews share this DB; the staging worker never posts results or
status). Two crons, both once a day: within every Vercel plan's cron limits.

## 1. Read-only pre-checks

From a checkout of this branch, prod env loaded into the shell (not copied into the worktree):

```bash
cd ~/code/pricetag/idea.worktrees/mp-p1          # or: git worktree add <dir> origin/feat/mp-p1
set -a; source ~/code/pricetag/idea/.env; set +a  # prod DATABASE_URL / DIRECT_URL
psql "$DIRECT_URL" -c 'show server_version'       # >= 11
npx prisma migrate status                          # pending: 20261203000000_open_house_foundations
                                                   # (plus 20261202000000_daily_identity_check if D2 isn't applied yet: fine, either order)
```

Confirm a current backup exists (Supabase → Database → Backups / PITR).

## Locking: what blocks, for how long, and the STOP rule

Prisma runs the file as **one transaction**. The two new tables come first (no lock on anything
existing). Then `ALTER TABLE "Game" ADD COLUMN` takes `ACCESS EXCLUSIVE` on `"Game"` (adding a
nullable column without a default is metadata-only) and holds it to `COMMIT`, through the unique
index build (a scan of `"Game"`) and the FK validation (another scan; every value is NULL). While
it is held, **every read and write on `"Game"` waits**: freeplay start/score, `/api/games/[id]`,
profile and leaderboard. At prod's size (181 `Game` rows on 2026-11-29) that is milliseconds.

`SET lock_timeout = '5s'` bounds the wait to *acquire* the lock, not the hold, so the worst case
is ≤ 5 s of queued requests plus the hold.

**STOP rule.** Re-count immediately before step 2:

```bash
psql "$DIRECT_URL" -Atc 'select count(*) from "Game"'      # > 100000 → STOP
```

Over 100,000 rows: don't apply this file. Split it like the D1 CONCURRENTLY plan
(`docs/daily-d1-migration-runbook.md`): (a) the two tables, `ADD COLUMN`, and the FK `NOT VALID`;
(b) alone in its file, `CREATE UNIQUE INDEX CONCURRENTLY "Game_openHouseGameId_playerKey_key"`;
(c) `VALIDATE CONSTRAINT "Game_openHouseGameId_fkey"`. Same final schema (`migrate diff` must show
no drift). New owner gate; rehearse first.

## 2. Apply

Re-run the STOP-rule count, then:

```bash
npx prisma migrate deploy
```

`P3018` / `55P03` (lock timeout) means **nothing was applied**: mark it rolled back and retry at a
quieter moment:

```bash
npx prisma migrate resolve --rolled-back 20261203000000_open_house_foundations
npx prisma migrate deploy
```

## 3. Verify

```bash
npx prisma migrate status                                             # "Database schema is up to date!"
psql "$DIRECT_URL" -c '\d "OpenHouse"' -c '\d "OpenHouseGame"'
psql "$DIRECT_URL" -c '\d "Game"'                                      # openHouseGameId, Game_openHouseGameId_playerKey_key, Game_openHouseGameId_fkey
psql "$DIRECT_URL" -Atc 'select count(*) from "Game" where "openHouseGameId" is not null'   # 0
```

Then merge the PR. After the Vercel deploy, with `FEATURE_OPEN_HOUSE` still unset:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://guesstheprice.ai/api/open-house                      # 404
curl -s -o /dev/null -w '%{http_code}\n' https://guesstheprice.ai/api/open-house/K7Q4XM                       # 404
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://guesstheprice.ai/api/internal/open-house/deal        # 404
```

and play one freeplay game end to end (score + save).

## Rollback

**Code:** revert the merge commit. Pre-P1 code runs fine on the migrated schema, so this is always
the first move. With the flag on, unsetting `FEATURE_OPEN_HOUSE` is faster still (no deploy of
code, just env + redeploy).

**Schema (rarely needed; only after the code revert is live):** run the committed file, don't
paste SQL by hand:

```bash
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
  -f prisma/migrations/20261203000000_open_house_foundations/down.sql
```

One transaction (`migrate deploy` never runs it). It locks `"Game"`, `"OpenHouse"` and
`"OpenHouseGame"` (`ACCESS EXCLUSIVE`, `lock_timeout` 5 s), then a `DO $$ … RAISE EXCEPTION … $$`
**preflight aborts the whole rollback** if any of these exist:

- an `"OpenHouse"` row
- an `"OpenHouseGame"` row
- a `"Game"` with `"openHouseGameId"` set or `"gameType" = 'openhouse'` (an open house deleted
  later leaves its players' Games detached, not deleted: they still count)

On abort psql exits non-zero and prints the three counts; nothing is dropped. If the only rows
are staging leftovers, the sweep removes them after 24 h; or delete them by hand (cascades to
their deals; staging deals never write `Game` rows):
`DELETE FROM "OpenHouse" WHERE settings->>'env' = 'staging';` On success it drops
the FK, the unique index, the column and both tables, and deletes the `_prisma_migrations` row:
the schema then equals `origin/main` exactly and `migrate deploy` can re-apply. A second run (or a
run on an unmigrated DB) also aborts with nothing changed. Once players have Open House results,
schema rollback stops being an option: roll back with the flag.

Counts without running the rollback:

```sql
SELECT (SELECT count(*) FROM "OpenHouse") AS open_houses,
       (SELECT count(*) FROM "OpenHouseGame") AS deals,
       (SELECT count(*) FROM "Game" WHERE "openHouseGameId" IS NOT NULL OR "gameType" = 'openhouse') AS oh_games;
```

## Rehearsal (local PG 16)

```bash
scripts/rehearse-open-house-migration.sh postgresql://postgres@127.0.0.1:54335
```

Refuses any non-localhost server; uses scratch databases only. Proves: fresh apply with no drift;
apply on a DB at `origin/main` holding freeplay, endless, D1-era daily Games, a DailySet, Rounds,
users and saves, with every pre-existing row checksum-identical; `down.sql` aborting on each
preflight clause with tables, column and migration row intact; a clean rollback to exactly
`origin/main` (rows intact) and re-apply; D2 in either order. Last run: REHEARSAL PASSED.

## New env vars (all optional; absent = current behaviour)

| Var | Effect |
|---|---|
| `FEATURE_OPEN_HOUSE` | `1` = Open House on for everyone; `staff` = public routes need the `gtp_staff` cookie, internal worker routes on; unset/anything else = every Open House route 404s and the score/saved guards are inert. |
| `OPEN_HOUSE_INTERNAL_SECRET` | HMAC key the worker signs deal/results/status with. ≥ 32 chars (`openssl rand -hex 32`); unset/shorter = internal routes 404. Same value as the worker's secret. |
| `OPEN_HOUSE_TOKEN_SECRET` | HS256 key for join tickets. ≥ 32 chars; same value as the worker's. Unset = ticket route 503. |
| `OPEN_HOUSE_WS_URL` | The worker's `wss://` origin (`wss://live.guesstheprice.ai`). |
| `UPSTASH_REDIS_REST_URL/TOKEN` | Already set for rate limits. Open House also keeps its live-listing guards (`oh:active:*`: the open house's remaining lifetime, ≤ 24 h; 2 h for staging deals) and the internal replay guard (`oh:sig:*`, 3 min) there; without them the internal routes 503. |
| `CRON_SECRET` | Already set for the notify cron; the sweep cron uses it too. |

## Before turning the flag on

- **D2 follow-up:** the seven-house `DailySet` freeze (D2, `src/lib/daily/set.ts`) must skip
  houses with a live `oh:active` key. The deal excludes every DailySet that exists for
  yesterday/today/tomorrow ET, but tomorrow's set is frozen at its first request; if it picks a
  house that is in a live game, that game's reveal shows a daily answer.
- Residual (legacy single-house daily): a game that runs across midnight ET holds houses picked
  before tomorrow's daily exists. The deal excludes tomorrow's pick as computed at deal time; if
  the eligible count changes before midnight, the real pick can differ, and while that game is
  live `/api/score` refuses it (`409`), so the daily shows "unavailable". Odds ≈ houses in live
  games / playable houses. Gone once the legacy daily is retired by D2.
