#!/usr/bin/env bash
# Refresh the vendored live-worker contract files from a git ref (default origin/feat/mp-live,
# or HEAD once live/ is merged):
#   test/contract/live/{dealer,ticket,protocol,codes}.ts   (run by the contract test)
#   src/lib/open-house/{protocol,codes}.ts                 (the app's shared copies, spec §5)
# Then run: npx vitest run test/contract
set -euo pipefail
REF="${1:-origin/feat/mp-live}"
cd "$(dirname "$0")/.."
for f in dealer ticket protocol codes; do git show "${REF}:live/src/${f}.ts" > "test/contract/live/${f}.ts"; done
for f in protocol codes; do cp "test/contract/live/${f}.ts" "src/lib/open-house/${f}.ts"; done
echo "vendored live/src from $(git rev-parse --short "${REF}")"
