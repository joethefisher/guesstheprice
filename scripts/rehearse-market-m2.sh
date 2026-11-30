#!/usr/bin/env bash
# Rehearse migration 20261204000000_market_metro (market modes M2) on a LOCAL
# Postgres. Never points at production: refuses any host but localhost/127.0.0.1.
#
#   REHEARSE_PG=postgresql://postgres@127.0.0.1:54340 scripts/rehearse-market-m2.sh
#
# Optional:
#   REHEARSE_ROWS_TSV=path   representative Listing mix, tab-separated
#                            state, city, zipCode (\N = null), playable (t/f), n
#                            (e.g. an aggregate GROUP BY of prod; keep it out of the repo).
#                            Default: a built-in synthetic mix of ~8k rows.
#   REHEARSE_EXTRA_MIGRATIONS="dir1 dir2"   other PRs' pending migration dirs
#                            (#16 daily_identity_check, #18 open_house_foundations)
#                            to prove the apply order doesn't matter.
#   PGBIN=/opt/homebrew/opt/postgresql@16/bin
#
# Creates and drops databases named m2r_* on that server. Exit 0 = every check passed.
set -euo pipefail

BASE="${REHEARSE_PG:?set REHEARSE_PG, e.g. postgresql://postgres@127.0.0.1:54340}"
BASE="${BASE%/}"
host="$(node -e 'console.log(new URL(process.argv[1]).hostname)' "$BASE/x")"
if [[ "$host" != "127.0.0.1" && "$host" != "localhost" ]]; then
  echo "REFUSING: REHEARSE_PG host is '$host'; this script only runs against a local Postgres." >&2
  exit 1
fi
PSQL="${PGBIN:+$PGBIN/}psql"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
M2=20261204000000_market_metro
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

pass=0
ok()   { pass=$((pass + 1)); echo "  ok   $*"; }
fail() { echo "  FAIL $*" >&2; exit 1; }
mask() { sed -E 's#://([^:@/]+)(:[^@]*)?@#://\1:****@#' <<<"$1"; }
url()  { echo "$BASE/$1"; }
q()    { "$PSQL" "$(url "$1")" -X -q -At -v ON_ERROR_STOP=1 -c "$2"; }
mkdb() { "$PSQL" "$(url postgres)" -X -q -v ON_ERROR_STOP=1 -c "SET client_min_messages = warning" -c "DROP DATABASE IF EXISTS $1" -c "CREATE DATABASE $1"; }

# A prisma dir = schema.prisma + migrations/ (base set without M2, plus extras).
# origin/main's schema is only used for the datasource; migrate deploy applies files.
mkprisma() { # name with_m2(0|1) extra_dirs...
  local d="$TMP/$1" with="$2"; shift 2
  mkdir -p "$d/migrations"
  git show origin/main:prisma/schema.prisma >"$d/schema.prisma"
  # No trailing slash on cp sources: BSD cp would copy the directory's contents.
  for m in prisma/migrations/*/; do
    m="${m%/}"
    [[ "$(basename "$m")" == "$M2" ]] && continue
    cp -R "$m" "$d/migrations/"
  done
  cp prisma/migrations/migration_lock.toml "$d/migrations/"
  if [[ "$with" == 1 ]]; then cp -R "prisma/migrations/$M2" "$d/migrations/"; fi
  for x in "$@"; do cp -R "${x%/}" "$d/migrations/"; done
  echo "$d/schema.prisma"
}
deploy() { # db schema_path
  local u; u="$(url "$1")"
  echo "  prisma migrate deploy → $(mask "$u") ($(ls "$(dirname "$2")/migrations" | grep -c '^[0-9]') migrations)"
  DATABASE_URL="$u" DIRECT_URL="$u" npx prisma migrate deploy --schema "$2" >"$TMP/deploy.log" 2>&1 \
    || { cat "$TMP/deploy.log" >&2; fail "migrate deploy on $1"; }
}
nodrift() { # db schema_path label
  local u; u="$(url "$1")"
  echo "  prisma migrate diff  → $(mask "$u") vs $3"
  DATABASE_URL="$u" DIRECT_URL="$u" npx prisma migrate diff --from-url "$u" --to-schema-datamodel "$2" --exit-code >"$TMP/diff.log" 2>&1 \
    || { cat "$TMP/diff.log" >&2; fail "schema drift on $1 vs $3"; }
  ok "$1: no drift vs $3"
}
down() { "$PSQL" "$(url "$1")" -X -q -v ON_ERROR_STOP=1 -f "prisma/migrations/$M2/down.sql" >"$TMP/down.log" 2>&1; }
cols() { q "$1" "SELECT string_agg(table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'-'), ' ' ORDER BY table_name, column_name) FROM information_schema.columns WHERE table_schema='public' AND ((table_name='Listing' AND column_name IN ('metro','lastSeenAt')) OR (table_name='Game' AND column_name='market'))"; }
idx()  { q "$1" "SELECT coalesce(string_agg(indexdef, ' | '), '') FROM pg_indexes WHERE schemaname='public' AND indexname='Listing_metro_idx'"; }
migrow() { q "$1" "SELECT count(*) FROM _prisma_migrations WHERE migration_name='$M2' AND finished_at IS NOT NULL"; }
checksum() { # db → md5 of every pre-M2 column of Listing + Game
  q "$1" "SELECT md5((SELECT string_agg((to_jsonb(l) - 'metro' - 'lastSeenAt')::text, '' ORDER BY id) FROM \"Listing\" l) || (SELECT coalesce(string_agg((to_jsonb(g) - 'market')::text, '' ORDER BY id), '') FROM \"Game\" g))"
}
WANT_COLS='Game.market:text:YES:- Listing.lastSeenAt:timestamp without time zone:YES:- Listing.metro:text:YES:-'
WANT_IDX='CREATE INDEX "Listing_metro_idx" ON public."Listing" USING btree (metro)'

seed_rows() { # db
  local u; u="$(url "$1")"
  q "$1" 'SET client_min_messages = warning; DROP TABLE IF EXISTS _mix; CREATE TABLE _mix(state text, city text, zip text, playable boolean, n int)'
  if [[ -n "${REHEARSE_ROWS_TSV:-}" ]]; then
    "$PSQL" "$u" -X -q -v ON_ERROR_STOP=1 -c "\\copy _mix FROM '$REHEARSE_ROWS_TSV'"
  else
    q "$1" "INSERT INTO _mix VALUES
      ('NY','Brooklyn','11215',true,300),('NY','New York','10022',true,250),('NY','Ny','10001',true,4),('NY','Astoria','11102',true,40),
      ('NY','Floral Park','11001',true,6),('NY','Floral Park','11004',true,3),('NY','Buffalo','14201',true,120),('NY','Albany','12203',true,60),
      ('CA','Los Angeles','90012',true,420),('CA','Woodland Hills','91364',true,60),('CA','Glendale','91203',true,40),('CA','San Francisco','94110',true,200),
      ('CA','San Jose','95112',true,150),('CA','Newark','94560',true,20),('CA','Stockton','95204',true,110),('CA','Fresno','93701',true,90),
      ('AZ','Phoenix','85004',true,300),('AZ','Glendale','85301',true,60),('AZ','Flagstaff','86001',true,40),('NJ','Newark','07102',true,30),
      ('NC','Charlotte','28202',true,330),('NC','Asheville','28801',true,90),('TN','Nashville','37203',true,350),('TN','Knoxville','37902',true,120),
      ('FL','Miami','33131',true,250),('FL','Tampa','33602',true,180),('FL','Gainesville','32601',true,60),('CO','Denver','80202',true,260),
      ('OH','Columbus','43215',true,200),('OH','Toledo','43604',true,80),('GA','Atlanta','30303',true,220),('WA','Seattle','98101',true,190),
      ('TX','Austin','78701',true,150),('IA','Des Moines','50309',true,125),('MT','Bozeman',NULL,true,50),('ID','Boise','83702',true,90),
      ('IL','Chicago','60614',true,280),('MA','Boston','02116',true,160),('PA','Philadelphia','19103',true,40),('PA','Pittsburgh','15222',true,140),
      ('MN','Minneapolis','55401',true,150),('MI','Detroit','48226',true,120),('OR','Portland','97205',true,140),('NV','Las Vegas','89101',true,130),
      ('CA','Los Angeles','90012',false,60),('NY','Brooklyn','11215',false,30),('TX','Houston','77002',false,40)"
  fi
  # Expand the mix into Listing rows. Ids sort in insertion order; no real addresses.
  q "$1" "INSERT INTO \"Listing\" (id, \"externalId\", source, \"streetAddress\", city, state, \"zipCode\", beds, baths, \"soldPrice\", \"listPrice\", \"isActive\", \"qualityScore\", \"ingestedAt\", \"updatedAt\")
    SELECT 'c' || lpad((row_number() OVER ())::text, 24, '0'), 'r-' || row_number() OVER (), 'realtor', 'redacted', m.city, m.state, m.zip, 3, 2, 500000,
           CASE WHEN m.playable THEN 600000 END, true, CASE WHEN m.playable THEN 80 ELSE 40 END, now() - interval '200 days', now() - interval '7 days'
    FROM _mix m, generate_series(1, m.n)"
  q "$1" "INSERT INTO \"Game\" (id, \"sessionId\", \"gameType\", \"totalScore\") SELECT 'g' || lpad(i::text, 24, '0'), 's' || i, 'freeplay', i FROM generate_series(1, 229) i"
  q "$1" 'DROP TABLE _mix'
}

echo "== market-m2 rehearsal on $(mask "$BASE") ($("$PSQL" "$(url postgres)" -XAtc 'show server_version'))"
SCHEMA_ALL="$(mkprisma all 1)"
SCHEMA_PRE="$(mkprisma pre 0)"
MAIN_SCHEMA="$TMP/main.prisma"; git show origin/main:prisma/schema.prisma >"$MAIN_SCHEMA"

echo "-- 1. fresh database: every migration from zero"
mkdb m2r_fresh
deploy m2r_fresh "$SCHEMA_ALL"
[[ "$(cols m2r_fresh)" == "$WANT_COLS" ]] && ok "3 nullable columns, no default: $(cols m2r_fresh)" || fail "columns: $(cols m2r_fresh)"
[[ "$(idx m2r_fresh)" == "$WANT_IDX" ]] && ok "index: $WANT_IDX" || fail "index: $(idx m2r_fresh)"
nodrift m2r_fresh prisma/schema.prisma "branch schema.prisma"

echo "-- 2. copy with representative rows (pre-M2 = prod today), then migrate"
mkdb m2r_copy
deploy m2r_copy "$SCHEMA_PRE"
seed_rows m2r_copy
rows="$(q m2r_copy 'SELECT count(*) FROM "Listing"')"; games="$(q m2r_copy 'SELECT count(*) FROM "Game"')"
before="$(checksum m2r_copy)"
ok "seeded $rows Listing + $games Game rows (checksum $before)"
# Lock-hold time: run the exact migration body in one transaction with \timing, then roll it back.
"$PSQL" "$(url m2r_copy)" -X -q -v ON_ERROR_STOP=1 >"$TMP/timing.log" 2>&1 <<SQL
\timing on
BEGIN;
\i prisma/migrations/$M2/migration.sql
ROLLBACK;
SQL
hold="$(grep -Eo 'Time: [0-9.]+ ms' "$TMP/timing.log" | awk '{s+=$2} END {printf "%.1f", s}')"
ok "migration body at $rows rows: ${hold} ms of statements under the lock (rolled back; $(tr '\n' ' ' <"$TMP/timing.log" | grep -Eo 'Time: [0-9.]+ ms' | tr '\n' ' '))"
deploy m2r_copy "$SCHEMA_ALL"
[[ "$(checksum m2r_copy)" == "$before" ]] && ok "every pre-existing Listing/Game value unchanged" || fail "checksum changed"
[[ "$(q m2r_copy 'SELECT count(*) FROM "Listing" WHERE metro IS NOT NULL OR "lastSeenAt" IS NOT NULL')" == 0 ]] && ok "new Listing columns all NULL" || fail "new columns not NULL"
[[ "$(q m2r_copy 'SELECT count(*) FROM "Game" WHERE market IS NOT NULL')" == 0 ]] && ok "Game.market all NULL" || fail "Game.market not NULL"
nodrift m2r_copy prisma/schema.prisma "branch schema.prisma"

echo "-- 3. backfill on the copy: dry run, apply, apply again"
U="$(url m2r_copy)"
echo "  backfill-metro → $(mask "$U")"
DIRECT_URL="$U" DATABASE_URL="$U" npx tsx scripts/backfill-metro.ts --unmapped-top=5 >"$TMP/dry.log" 2>&1 || { cat "$TMP/dry.log" >&2; fail "dry run"; }
would="$(grep -E '^RESULT ' "$TMP/dry.log" | grep -Eo 'would write [0-9,]+' | grep -Eo '[0-9,]+' | tr -d ,)"
[[ "$(q m2r_copy 'SELECT count(*) FROM "Listing" WHERE metro IS NOT NULL')" == 0 ]] && ok "dry run wrote nothing (would write $would)" || fail "dry run wrote"
grep -q 'READ ONLY transaction (transaction_read_only = on)' "$TMP/dry.log" && ok "dry run verified read-only" || fail "read-only banner missing"
DIRECT_URL="$U" DATABASE_URL="$U" npx tsx scripts/backfill-metro.ts --apply >"$TMP/apply1.log" 2>&1 || { cat "$TMP/apply1.log" >&2; fail "apply"; }
wrote="$(grep -E '^ +wrote [0-9,]+ · skipped' "$TMP/apply1.log" | grep -Eo 'wrote [0-9,]+' | grep -Eo '[0-9,]+' | tr -d ,)"
[[ "$wrote" == "$would" ]] && ok "apply wrote $wrote = dry-run plan ($(grep -c '  batch ' "$TMP/apply1.log") progress lines)" || fail "apply wrote $wrote, dry run said $would"
DIRECT_URL="$U" DATABASE_URL="$U" npx tsx scripts/backfill-metro.ts --apply >"$TMP/apply2.log" 2>&1 || { cat "$TMP/apply2.log" >&2; fail "apply 2"; }
grep -Eq '^ +wrote 0 · skipped 0' "$TMP/apply2.log" && grep -Eq '^RESULT +planned 0 rows' "$TMP/apply2.log" \
  && ok "second apply planned 0, wrote 0" || fail "second apply wrote rows"
[[ "$(checksum m2r_copy)" == "$before" ]] && ok "backfill touched only Listing.metro" || fail "backfill changed other columns"

echo "-- 4. apply order vs other pending migrations"
if [[ -n "${REHEARSE_EXTRA_MIGRATIONS:-}" ]]; then
  read -r -a EXTRA <<<"$REHEARSE_EXTRA_MIGRATIONS"
  S_OTHERS="$(mkprisma others 0 "${EXTRA[@]}")"
  S_EVERY="$(mkprisma every 1 "${EXTRA[@]}")"
  # A: main → M2 → others (others carry OLDER timestamps, so they land "out of order").
  mkdb m2r_order_a; deploy m2r_order_a "$SCHEMA_ALL"; deploy m2r_order_a "$S_EVERY"
  # B: main → others → M2.
  mkdb m2r_order_b; deploy m2r_order_b "$S_OTHERS"; deploy m2r_order_b "$S_EVERY"
  for d in m2r_order_a m2r_order_b; do
    n="$(q $d "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")"
    want="$(ls "$(dirname "$S_EVERY")/migrations" | grep -c '^[0-9]')"
    [[ "$n" == "$want" ]] && ok "$d: all $n migrations applied" || fail "$d: $n of $want applied"
  done
  echo "  prisma migrate diff  → $(mask "$(url m2r_order_a)") vs $(mask "$(url m2r_order_b)")"
  DATABASE_URL="$(url m2r_order_a)" DIRECT_URL="$(url m2r_order_a)" npx prisma migrate diff \
    --from-url "$(url m2r_order_a)" --to-url "$(url m2r_order_b)" --exit-code >"$TMP/order.log" 2>&1 \
    || { cat "$TMP/order.log" >&2; fail "order A and order B differ"; }
  ok "order A (M2 first) and order B (M2 last) give identical schemas"
  # down.sql still works with the others applied (it touches nothing they create).
  down m2r_order_a || { cat "$TMP/down.log" >&2; fail "down.sql with other migrations applied"; }
  [[ -z "$(cols m2r_order_a)" ]] && ok "down.sql on order A: M2 columns gone, others intact ($(q m2r_order_a "SELECT count(*) FROM _prisma_migrations") migration rows)" || fail "down on order A"
else
  echo "  skipped (set REHEARSE_EXTRA_MIGRATIONS)"
fi

echo "-- 5. down.sql: preflight aborts on each violation, nothing changed"
violation() { # label setup-sql cleanup-sql
  q m2r_copy "$2"
  local c0 i0 m0
  c0="$(cols m2r_copy)"; i0="$(idx m2r_copy)"; m0="$(migrow m2r_copy)"
  set +e; down m2r_copy; rc=$?; set -e
  [[ $rc -ne 0 ]] || fail "down.sql did NOT abort: $1"
  grep -q 'M2 rollback preflight failed' "$TMP/down.log" || { cat "$TMP/down.log" >&2; fail "unexpected error: $1"; }
  [[ "$(cols m2r_copy)" == "$c0" && "$(idx m2r_copy)" == "$i0" && "$(migrow m2r_copy)" == "$m0" && "$m0" == 1 ]] || fail "state changed after abort: $1"
  ok "aborts (exit $rc) on $1: $(grep -Eo 'Game rows with market=[0-9]+, Listing rows with lastSeenAt=[0-9]+, other objects depending on the columns=[0-9]+' "$TMP/down.log")"
  q m2r_copy "$3"
}
violation "a Game with market set" \
  "UPDATE \"Game\" SET market = 'metro:nyc' WHERE id = (SELECT min(id) FROM \"Game\")" \
  "UPDATE \"Game\" SET market = NULL WHERE market IS NOT NULL"
violation "a Listing with lastSeenAt set" \
  "UPDATE \"Listing\" SET \"lastSeenAt\" = now() WHERE id = (SELECT min(id) FROM \"Listing\")" \
  "UPDATE \"Listing\" SET \"lastSeenAt\" = NULL WHERE \"lastSeenAt\" IS NOT NULL"
violation "a later index on metro" \
  "CREATE INDEX \"Listing_metro_qualityScore_idx\" ON \"Listing\"(metro, \"qualityScore\")" \
  "DROP INDEX \"Listing_metro_qualityScore_idx\""
violation "a view over Game.market" \
  "CREATE VIEW market_games AS SELECT id, market FROM \"Game\"" \
  "DROP VIEW market_games"

echo "-- 6. down.sql: clean rollback (backfilled metro values don't block), re-apply"
metro_rows="$(q m2r_copy 'SELECT count(*) FROM "Listing" WHERE metro IS NOT NULL')"
down m2r_copy || { cat "$TMP/down.log" >&2; fail "clean rollback"; }
grep -q "preflight passed (0 / 0 / 0); dropping $metro_rows recomputable" "$TMP/down.log" && ok "preflight passed with $metro_rows backfilled metro values" || { cat "$TMP/down.log" >&2; fail "notice"; }
[[ -z "$(cols m2r_copy)" && -z "$(idx m2r_copy)" && "$(migrow m2r_copy)" == 0 ]] && ok "columns, index and _prisma_migrations row gone" || fail "rollback left objects"
[[ "$(checksum m2r_copy)" == "$before" ]] && ok "every pre-existing Listing/Game value unchanged" || fail "checksum changed by rollback"
nodrift m2r_copy "$MAIN_SCHEMA" "origin/main schema.prisma"
set +e; down m2r_copy; rc=$?; set -e
[[ $rc -ne 0 && -z "$(cols m2r_copy)" ]] && ok "second run on the rolled-back DB aborts (exit $rc), nothing changed" || fail "second run"
deploy m2r_copy "$SCHEMA_ALL"
[[ "$(cols m2r_copy)" == "$WANT_COLS" && "$(migrow m2r_copy)" == 1 ]] && ok "re-apply after rollback works" || fail "re-apply"
nodrift m2r_copy prisma/schema.prisma "branch schema.prisma"

for d in m2r_fresh m2r_copy m2r_order_a m2r_order_b; do "$PSQL" "$(url postgres)" -X -q -c "DROP DATABASE IF EXISTS $d"; done
echo "== PASS: $pass checks"
