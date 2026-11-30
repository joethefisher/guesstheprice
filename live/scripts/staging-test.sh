#!/usr/bin/env bash
# Run the integration test against staging with the smallest public window.
#
# Staging is deployed with workers_dev = false (wrangler.toml): no public URL, because this
# Cloudflare account's 100,000 Worker requests/day are shared with voiceracer production and a
# workers.dev URL can't have a WAF rule in front of it. This script:
#   1. deploys staging from a temporary copy of wrangler.toml with workers_dev = true,
#   2. waits for https://gtp-live-staging.kai-lab.workers.dev/health,
#   3. runs `vitest --project integration` against it,
#   4. ALWAYS (trap on EXIT/INT/TERM/HUP) redeploys from wrangler.toml (workers_dev = false) and
#      waits until /health stops answering 200. Exit 98/99 = it could not confirm the URL is closed.
#      Once closing has begun, Ctrl-C / TERM / HUP are ignored until it is done: the shell ignores
#      them and the redeploy runs in its own process group (test/unit/staging-script.test.ts).
#
# Usage (from anywhere):  LIVE_TOKEN_SECRET=<staging OPEN_HOUSE_TOKEN_SECRET> live/scripts/staging-test.sh
# Needs wrangler logged in to the account. Keep any HTTPS proxy you need for wrangler: it is used
# for the deploys and dropped for the test run (local Node WebSockets don't go through it).
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

URL="${STAGING_URL:-https://gtp-live-staging.kai-lab.workers.dev}"
: "${LIVE_TOKEN_SECRET:?set LIVE_TOKEN_SECRET to the staging ticket secret (wrangler secret OPEN_HOUSE_TOKEN_SECRET)}"
# same directory as wrangler.toml, so `main` and the other relative paths resolve identically
TMP=".wrangler.staging-test.toml"
export WRANGLER_SEND_METRICS=false

health() { curl -s -o /dev/null -m 10 -w "%{http_code}" "$URL/health" 2>/dev/null || true; }

# Run a command in its own process group, stdin closed, so a Ctrl-C at the terminal (delivered to
# the foreground process group) can't reach it. Ignoring the signals in this shell is not enough on
# its own: wrangler (node) installs its own SIGINT handlers, so a second Ctrl-C would still stop it.
in_own_group() { perl -e 'setpgrp(0, 0) or die "setpgrp: $!\n"; exec { $ARGV[0] } @ARGV or die "exec $ARGV[0]: $!\n"' "$@" < /dev/null; }

close_url() {
  local rc=$?
  # closing must run to the end: from here on a second Ctrl-C, a TERM or a HUP can stop neither
  # this shell nor the redeploy, so workers.dev can't be left public
  trap '' INT TERM HUP
  trap - EXIT
  echo "--- closing: redeploying gtp-live-staging from wrangler.toml (workers_dev = false); Ctrl-C is ignored until it's closed"
  rm -f "$TMP"
  local deployed=0
  for attempt in 1 2 3; do
    if in_own_group npx wrangler deploy --env staging; then deployed=1; break; fi
    echo "redeploy attempt $attempt failed; retrying" >&2
    sleep 5
  done
  if [ "$deployed" -ne 1 ]; then
    echo "!!! could not redeploy: $URL may still be PUBLIC. Run: cd live && npx wrangler deploy --env staging" >&2
    exit 99
  fi
  local code=""
  for _ in $(seq 1 45); do
    code="$(health)"
    [ "$code" != "200" ] && break
    sleep 2
  done
  echo "--- $URL/health -> ${code:-none} (anything but 200 = closed)"
  if [ "$code" = "200" ]; then
    echo "!!! $URL still answers 200 after the redeploy" >&2
    exit 98
  fi
  exit "$rc"
}
trap close_url EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# workers_dev = true for [env.staging] only, in the temporary copy
sed '/^\[env\.staging\]$/,/^\[/ s/^workers_dev = false$/workers_dev = true/' wrangler.toml > "$TMP"
if ! awk '/^\[env\.staging\]$/{s=1} s && /^workers_dev = true$/{f=1} END{exit !f}' "$TMP"; then
  echo "could not switch workers_dev on in $TMP (did wrangler.toml change shape?)" >&2
  exit 1
fi

echo "--- opening: deploying gtp-live-staging with workers_dev = true"
npx wrangler deploy --env staging --config "$TMP" || exit 1

echo "--- waiting for $URL/health"
code=""
for _ in $(seq 1 45); do
  code="$(health)"
  [ "$code" = "200" ] && break
  sleep 2
done
if [ "$code" != "200" ]; then
  echo "$URL/health never answered 200 (last: ${code:-none})" >&2
  exit 1
fi

echo "--- integration test against $URL"
env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
  NO_PROXY=127.0.0.1,localhost LIVE_URL="$URL" LIVE_TOKEN_SECRET="$LIVE_TOKEN_SECRET" \
  npx vitest run --project integration
# exit status of the test run → close_url (the EXIT trap) reports it after closing
