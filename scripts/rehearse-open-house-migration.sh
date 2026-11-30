#!/usr/bin/env bash
# Rehearse 20261203000000_open_house_foundations on a LOCAL Postgres (docs/open-house-p1-migration-runbook.md).
#
#   scripts/rehearse-open-house-migration.sh postgresql://postgres@127.0.0.1:54335 [d2-git-ref]
#
# Creates scratch databases on that server (oh_rh_*), never anything else. Refuses any
# non-localhost server. Proves, printing each step:
#   1. a fresh database takes every migration, with no drift from prisma/schema.prisma;
#   2. on a database at origin/main's migrations holding representative rows (freeplay,
#      endless, D1-era daily Games, DailySet, Rounds, users, saves), this migration applies and
#      every pre-existing row is unchanged (checksums);
#   3. down.sql ABORTS (non-zero exit, nothing changed) while any Open House row exists, by each
#      preflight clause; with none, it rolls back to exactly origin/main's schema, rows intact,
#      and the migration re-applies;
#   4. with D2's 20261202000000_daily_identity_check (from [d2-git-ref], default
#      origin/feat/daily-d2): applies in either order, and down.sql works with D2's CHECK present.
set -euo pipefail

SERVER="${1:?usage: $0 postgresql://user@127.0.0.1:PORT [d2-ref]}"
D2_REF="${2:-origin/feat/daily-d2}"
if ! [[ "$SERVER" =~ ^postgres(ql)?://[^@/]*@(localhost|127\.0\.0\.1):[0-9]+/?$ ]]; then
  echo "refusing: $SERVER is not a localhost server" >&2
  exit 2
fi
SERVER="${SERVER%/}"
PSQL="${PSQL:-psql}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MIG=20261203000000_open_house_foundations
D2=20261202000000_daily_identity_check
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cd "$ROOT"

mask() { sed -E 's#//([^@]*)@#//***@#' <<<"$1"; }
step() { printf '\n=== %s\n' "$*"; }
sql() { "$PSQL" "$SERVER/$1" -v ON_ERROR_STOP=1 -qAtc "$2"; }
fresh_db() { "$PSQL" "$SERVER/postgres" -qc "DROP DATABASE IF EXISTS $1" -c "CREATE DATABASE $1"; }
# prisma CLI against a local DB. Fails (and prints everything) on a non-zero exit; on success
# prints only the lines that matter.
prisma() {
  local db="$1"; shift
  echo "prisma $1 $2 → $(mask "$SERVER/$db")"
  if ! DATABASE_URL="$SERVER/$db" DIRECT_URL="$SERVER/$db" npx prisma "$@" >"$WORK/prisma.out" 2>&1; then
    cat "$WORK/prisma.out"
    return 1
  fi
  grep -E "migrations? (have|has) been|Applying|No pending|up to date|not yet been applied|└─ 2|following migration" "$WORK/prisma.out" | sed 's/^/   /' || true
}
# A schema dir with a chosen set of migrations (for "main only", "main + D2", ...)
mkschema() {
  local dir="$WORK/$1" schema="$2"; shift 2
  mkdir -p "$dir/migrations"
  cp "$schema" "$dir/schema.prisma"
  cp prisma/migrations/migration_lock.toml "$dir/migrations/"
  for m in "$@"; do cp -R "$m" "$dir/migrations/"; done
  echo "$dir/schema.prisma"
}
main_migs() { for m in prisma/migrations/2*/; do [[ "$(basename "$m")" == "$MIG" ]] || echo "${m%/}"; done; }
# checksum of every pre-existing row, ignoring the column this migration adds
checksums() {
  sql "$1" "SELECT string_agg(t || '=' || h, ' ' ORDER BY t) FROM (
    SELECT 'Game' t, md5(coalesce(string_agg((to_jsonb(g) - 'openHouseGameId')::text, '|' ORDER BY id), '')) h FROM \"Game\" g UNION ALL
    SELECT 'Round', md5(coalesce(string_agg(to_jsonb(r)::text, '|' ORDER BY id), '')) FROM \"Round\" r UNION ALL
    SELECT 'DailySet', md5(coalesce(string_agg(to_jsonb(d)::text, '|' ORDER BY \"dailyNumber\"), '')) FROM \"DailySet\" d UNION ALL
    SELECT 'Listing', md5(coalesce(string_agg(to_jsonb(l)::text, '|' ORDER BY id), '')) FROM \"Listing\" l UNION ALL
    SELECT 'User', md5(coalesce(string_agg(to_jsonb(u)::text, '|' ORDER BY id), '')) FROM \"User\" u UNION ALL
    SELECT 'SavedHome', md5(coalesce(string_agg(to_jsonb(s)::text, '|' ORDER BY id), '')) FROM \"SavedHome\" s) x"
}
down() { "$PSQL" "$SERVER/$1" -v ON_ERROR_STOP=1 -q -f "prisma/migrations/$MIG/down.sql"; }

git show origin/main:prisma/schema.prisma > "$WORK/main.schema.prisma"
MAIN_SCHEMA="$(mkschema main "$WORK/main.schema.prisma" $(main_migs))"

step "1. fresh database: every migration, then no drift"
fresh_db oh_rh_fresh
prisma oh_rh_fresh migrate deploy
prisma oh_rh_fresh migrate diff --from-url "$SERVER/oh_rh_fresh" --to-schema-datamodel prisma/schema.prisma --exit-code && echo "no drift"

step "2. representative rows at origin/main (D1), then this migration"
fresh_db oh_rh_rep
prisma oh_rh_rep migrate deploy --schema "$MAIN_SCHEMA"
sql oh_rh_rep "
INSERT INTO \"User\"(id, username, \"passwordHash\") VALUES ('u1','alice','h'),('u2','bob','h');
INSERT INTO \"Listing\"(id, source, \"streetAddress\", city, state, beds, baths, \"soldPrice\", \"listPrice\", \"updatedAt\")
  SELECT 'l'||i, 'seed', i||' Main St', 'Austin', 'TX', 3, 2, 300000, 500000+i, now() FROM generate_series(1,10) i;
INSERT INTO \"DailySet\"(\"dailyNumber\", \"dateET\", \"listingIds\", answers, \"seedVersion\") VALUES (205, '2026-11-30', ARRAY['l1','l2','l3','l4','l5','l6','l7'], ARRAY[500001,500002,500003,500004,500005,500006,500007], 2);
INSERT INTO \"Game\"(id, \"sessionId\", \"userId\", \"gameType\", \"totalRounds\", \"completedAt\", \"totalScore\") VALUES
  ('g_free1','s1','u1','freeplay',5, now(), 412), ('g_free2','s2',NULL,'freeplay',5, NULL, NULL), ('g_endless','s3','u2','free',NULL, NULL, NULL);
INSERT INTO \"Game\"(id, \"sessionId\", \"userId\", \"gameType\", \"totalRounds\", \"dailyNumber\", \"playerKey\", counted, \"excludeReason\", \"percentileAtFinish\", \"ipHash\") VALUES
  ('g_daily1','s4','u1','daily',7,205,'u:u1',true,NULL,0.42,'abc'), ('g_daily2','s5',NULL,'daily',7,205,'a:'||repeat('f',32),false,'ip_cap',NULL,'def');
INSERT INTO \"Round\"(id, \"gameId\", \"listingId\", \"roundNumber\", guess, score, accuracy) VALUES
  ('r1','g_free1','l1',1,450000,90,0.9), ('r2','g_daily1','l2',1,500000,100,1.0);
INSERT INTO \"SavedHome\"(id, \"userId\", \"listingId\", guess, \"actualPrice\") VALUES ('sh1','u1','l3',480000,500003);"
echo "rows: Game=$(sql oh_rh_rep 'select count(*) from "Game"') (daily=$(sql oh_rh_rep "select count(*) from \"Game\" where \"dailyNumber\" is not null")) Round=$(sql oh_rh_rep 'select count(*) from "Round"') DailySet=$(sql oh_rh_rep 'select count(*) from "DailySet"')"
BEFORE="$(checksums oh_rh_rep)"
prisma oh_rh_rep migrate deploy
AFTER="$(checksums oh_rh_rep)"
[[ "$BEFORE" == "$AFTER" ]] && echo "pre-existing rows unchanged: $AFTER" || { echo "ROWS CHANGED"; echo "$BEFORE"; echo "$AFTER"; exit 1; }
echo "openHouseGameId on old rows: $(sql oh_rh_rep 'select count(*) from "Game" where "openHouseGameId" is not null') non-null"
prisma oh_rh_rep migrate diff --from-url "$SERVER/oh_rh_rep" --to-schema-datamodel prisma/schema.prisma --exit-code && echo "no drift"

step "3a. down.sql aborts while Open House data exists (each preflight clause)"
expect_abort() {
  local label="$1"
  local rc=0
  down oh_rh_rep 2>"$WORK/err" || rc=$?
  if [[ $rc == 0 ]]; then echo "FAIL: down.sql succeeded with $label"; exit 1; fi
  echo "aborted ($label), psql exit $rc: $(grep -o 'preflight failed[^.]*' "$WORK/err")"
  [[ "$(sql oh_rh_rep "select count(*) from information_schema.tables where table_name in ('OpenHouse','OpenHouseGame')")" == 2 ]]
  [[ "$(sql oh_rh_rep "select count(*) from _prisma_migrations where migration_name = '$MIG'")" == 1 ]]
  echo "  → tables, column and migration row intact"
}
sql oh_rh_rep "INSERT INTO \"OpenHouse\"(id, code, \"hostKey\", settings, \"expiresAt\") VALUES ('oh1','K7Q4XM','u:u1','{}', now() + interval '1 day')"
expect_abort "an OpenHouse row"
sql oh_rh_rep "INSERT INTO \"OpenHouseGame\"(id, \"openHouseId\", seq, settings, \"listingIds\", answers) VALUES ('ohg1','oh1',1,'{}',ARRAY['l1'],ARRAY[500001])"
sql oh_rh_rep "INSERT INTO \"Game\"(id, \"sessionId\", \"gameType\", \"playerKey\", \"openHouseGameId\") VALUES ('g_oh','s6','openhouse','u:u1','ohg1')"
sql oh_rh_rep "DELETE FROM \"OpenHouse\" WHERE id='oh1'" # cascades the deal; the Game is detached (SET NULL)
echo "after deleting the open house: Game.openHouseGameId set = $(sql oh_rh_rep 'select count(*) from "Game" where "openHouseGameId" is not null'), openhouse Games = $(sql oh_rh_rep "select count(*) from \"Game\" where \"gameType\"='openhouse'")"
expect_abort "a detached gameType='openhouse' Game"
sql oh_rh_rep "DELETE FROM \"Game\" WHERE id='g_oh'"

step "3b. down.sql on a clean DB: back to exactly origin/main, rows intact, then re-apply"
down oh_rh_rep
prisma oh_rh_rep migrate diff --from-url "$SERVER/oh_rh_rep" --to-schema-datamodel "$WORK/main.schema.prisma" --exit-code && echo "schema == origin/main"
[[ "$(checksums oh_rh_rep)" == "$BEFORE" ]] && echo "rows unchanged by the rollback"
if down oh_rh_rep 2>"$WORK/err"; then echo "FAIL: second down.sql succeeded"; exit 1; fi
echo "second down.sql aborts too: $(head -1 "$WORK/err")"
prisma oh_rh_rep migrate deploy
prisma oh_rh_rep migrate diff --from-url "$SERVER/oh_rh_rep" --to-schema-datamodel prisma/schema.prisma --exit-code && echo "re-applied, no drift"

step "4. independent of D2 ($D2 from $D2_REF)"
mkdir -p "$WORK/d2/$D2"
git show "$D2_REF:prisma/migrations/$D2/migration.sql" > "$WORK/d2/$D2/migration.sql"
git show "$D2_REF:prisma/migrations/$D2/down.sql" > "$WORK/d2/$D2/down.sql"
ALL_SCHEMA="$(mkschema all prisma/schema.prisma $(main_migs) "prisma/migrations/$MIG" "$WORK/d2/$D2")"
MAIN_D2_SCHEMA="$(mkschema main_d2 "$WORK/main.schema.prisma" $(main_migs) "$WORK/d2/$D2")"

echo "-- order A: this migration first, D2 later (D2 has the EARLIER timestamp)"
fresh_db oh_rh_a
prisma oh_rh_a migrate deploy
prisma oh_rh_a migrate deploy --schema "$ALL_SCHEMA"
sql oh_rh_a "select migration_name from _prisma_migrations where migration_name in ('$D2','$MIG') and finished_at is not null order by finished_at" | sed 's/^/   applied: /'
prisma oh_rh_a migrate status --schema "$ALL_SCHEMA"

echo "-- order B: D2 first, then this migration"
fresh_db oh_rh_b
prisma oh_rh_b migrate deploy --schema "$MAIN_D2_SCHEMA"
prisma oh_rh_b migrate deploy --schema "$ALL_SCHEMA"
prisma oh_rh_b migrate status --schema "$ALL_SCHEMA"
echo "D2 check present: $(sql oh_rh_b "select count(*) from pg_constraint where conname='Game_daily_identity_check'")"
sql oh_rh_b "INSERT INTO \"OpenHouse\"(id, code, \"hostKey\", settings, \"expiresAt\") VALUES ('oh1','K7Q4XM','u:u1','{}', now());
  INSERT INTO \"OpenHouseGame\"(id, \"openHouseId\", seq, settings, \"listingIds\", answers) VALUES ('ohg1','oh1',1,'{}','{}','{}');
  INSERT INTO \"Game\"(id, \"sessionId\", \"gameType\", \"playerKey\", \"openHouseGameId\") VALUES ('g1','s','openhouse','a:abc','ohg1')"
echo "an Open House Game row passes D2's CHECK (dailyNumber NULL, playerKey set, gameType openhouse)"
sql oh_rh_b "DELETE FROM \"Game\"; DELETE FROM \"OpenHouse\""
down oh_rh_b
echo "down.sql with D2's CHECK present: ok; CHECK still present: $(sql oh_rh_b "select count(*) from pg_constraint where conname='Game_daily_identity_check'")"
prisma oh_rh_b migrate diff --from-url "$SERVER/oh_rh_b" --to-schema-datamodel "$WORK/main.schema.prisma" --exit-code && echo "schema == origin/main (+ D2's CHECK, which Prisma doesn't model)"

step "cleanup"
for db in oh_rh_fresh oh_rh_rep oh_rh_a oh_rh_b; do "$PSQL" "$SERVER/postgres" -qc "DROP DATABASE IF EXISTS $db"; done
echo "REHEARSAL PASSED"
