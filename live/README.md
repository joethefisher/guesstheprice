# live/: the Open House game server

The realtime half of **Open House** (multiplayer, spec `kb/projects/guesstheprice/specs/multiplayer.md`):
a Cloudflare Worker plus one Durable Object per open house, on the **Workers Free plan**.
The Next app (Vercel + Postgres) stays the system of record; this worker holds the live game
and never touches the database directly.

- Staging: `gtp-live-staging`, **not public by default** (`workers_dev = false`). `scripts/staging-test.sh`
  opens `https://gtp-live-staging.kai-lab.workers.dev` for one integration run and always closes it
  (see "Exposure" below for why).
- Production: not configured yet (needs P1 + Joe's DNS/WAF/flag gates, spec §12; plan below)

## Architecture

```
Browser ──HTTPS──> Next (Vercel): pages, /api/open-house/* (P1), identity, Prisma
   │                    ▲  HMAC-signed internal calls: deal / results / status (dealer.ts)
   └──WSS──> Worker gtp-live (router.ts)
               │  origin, code, rate limits, join ticket, kill switch, fuse   (no DO touched yet)
               └──> Durable Object OpenHouseServer(code)  (index.ts → shell.ts → engine.ts)
                      sockets (hibernation API) · storage (SQLite-backed) · one alarm
             Durable Object Fuse("global"): billable units per UTC day (fuse.ts)
```

| File | Role |
|---|---|
| `src/engine.ts` | **All game rules.** Pure reducer `reduce(state, event, now) → { state, effects }`. No I/O, clock or randomness. |
| `src/protocol.ts` | Protocol v1: zod schemas for every client→server and server→client message, limits, close codes. |
| `src/shell.ts` | The DO body: parses frames (strikes, 3 msg/s + 1 write/s buckets, heartbeat sweep, hard-fuse cut-off), runs the engine, persists state, keeps the alarm on the earliest timer, performs effects, runs dealer calls in the background. Node-testable (fake ctx). |
| `src/router.ts` | Worker routes and every edge refusal, before any DO wakes: per-IP request limit first (every route), then path/Origin/code, per-IP socket limit, the ticket, the fuse + per-IP daily share, and last the global socket limiter (so bad tickets can't use it up). |
| `src/ticket.ts` | HS256 join tickets: `verifyTicket` here, `signTicket` = the reference for P1's ticket route. |
| `src/dealer.ts` | `Dealer` interface; `FixtureDealer` (fixtures/listings.json) and `HttpDealer` (spec §8 HMAC endpoints), plus `verifyInternalHmac`, the reference check for P1. |
| `src/fuse.ts`, `src/killswitch.ts` | Daily budget fuse and the `ACCEPT_NEW_GAMES` kill switch (adapted from voiceracer's worker). |
| `src/index.ts` | workerd entry: the two DO classes and `fetch`. |

**Why a plain Durable Object + the WebSocket Hibernation API, not partyserver.** Fewer moving
parts: no extra runtime dependency or its own storage/naming conventions, and we need custom
pieces anyway (the ticket check at upgrade, the close codes, one alarm for 7 named timers). The
same pattern runs in production on this account (voiceracer `worker/`). The WS path stays
partysocket-compatible (`/parties/open-house/{CODE}`), so the P3 client can still use
`partysocket` for auto-reconnect.

**The answer stays on the server.** A round's price, address, exact pin and real listing id live
only in `state.game.rounds[n]` (DO storage) until the engine's round → reveal transition builds the
`reveal` message. Round frames go through `toRoundListing`, an explicit field whitelist, and the
server→client schema is `.strict()` at every level (a test walks `ServerMsg` to keep it so).
`test/unit/no-leak.test.ts` audits every frame of a scripted game and 150 random event sequences for
the secrets' literal values. `test/unit/no-leak-diff.test.ts` is differential: it plays the same
game with one house's answer, address, pin and id changed and requires every frame before that
house's reveal to be byte-identical, so a DERIVED signal (a score preview, a price band, a nudged
timestamp) fails too. Checked by mutation: a score preview in the snapshot fails both; a price hint
folded into `round_start.serverNow` passes the literal audit and fails the differential one.

## Protocol v1

Connect: `wss://<host>/parties/open-house/{CODE}?token={ticket}` with an allowed `Origin`.

Ticket = HS256 JWT signed with `OPEN_HOUSE_TOKEN_SECRET`:
`{ v: 1, code, pk: "u:<userId>" | "a:<gtp_pid>", name, si: signedIn, host?: true (creator), iat, exp }`,
lifetime ≤ 10 min. Peers only ever see a random per-game `playerId`, never `pk`.

Heartbeat: send the text frame `h` every 20 s; the edge answers `h` without waking the object.
A socket with no frame and no heartbeat for 60 s is closed `4010` and marked offline.
Rate limits per socket: 3 msgs/s (burst 10, over → `4029`); state-changing messages
(`set_settings set_team rename start reveal_now next kick make_host rematch`) 1/s (burst 5, over →
`error slow_down`, dropped).

**Client → server**

| type | fields | allowed |
|---|---|---|
| `set_settings` | `settings: Partial<{mode, rounds 1–20, timerSec null\|10–300 step 5, emotes}>` | host, lobby (`mode:"teams"` → `teams_unavailable` until P5) |
| `set_team` | `team`, `playerId?` | P5 (`teams_unavailable` for now) |
| `rename` | `name` (2–20, letters/digits/space/`._-`) | self, lobby |
| `start` | | host, lobby, ≥ 2 connected |
| `guess` | `n`, `value` (int 1..1e9) | active player, round `n`, ≤ `endsAt + 500 ms` (inclusive), once |
| `reveal_now` | | host, untimed round |
| `next` | | host, reveal |
| `emote` | `emote` (8 ids) | anyone, if enabled; 1/s, burst 3, excess dropped |
| `kick` / `make_host` | `playerId` | host |
| `rematch` | | host, final |
| `leave` | | self |
| `ping` | `t` | anyone (answered by the shell, no storage) |

**Server → client**

| type | when |
|---|---|
| `welcome {v, you, serverNow, snapshot}` | every connect / reconnect |
| `snapshot {phase, code, settings, players, hostId, startsAt?, round?{n,total,listing,endsAt,lockedIds,myGuess}, lastReveal?, final?, standings, serverNow}` | inside welcome; on rematch / deal failure |
| `players {players, hostId}` | roster or connection change |
| `settings {settings}` | lobby change |
| `countdown {startsAt, serverNow}` | start |
| `round_start {n, total, listing (no id/price/address/pin), endsAt, serverNow}` | each round |
| `locked {playerId, n}` | a player locked (no value) |
| `reveal {n, listingId, actualPrice, streetAddress, exact, results[], standings, nextAt}` | round → reveal (all locked, timer, or `reveal_now`) |
| `final {standings, rounds[], openHouseGameId}` | after the last reveal (10 s or host `next`) |
| `emote {playerId, emote}`, `host {hostId}`, `kicked`, `pong {t, serverNow}` | |
| `error {code, message}` | validation / permission; also right before a refusal close (`full`, `break`, `expired`) |

**Close codes**: `4000` 3 invalid messages · `4001` bad/expired ticket (fetch a new one, retry) ·
`4003` full (12) · `4004` unknown/expired open house · `4008` kicked · `4009` replaced by another tab
(don't retry) · `4010` no heartbeat (reconnect) · `4029` rate limited · `4503` taking a break
(kill switch / fuse).

**Rules implemented (Solo, spec §4)**: 12-player cap; early reveal when every *connected* active
player has locked (checked after every event: a lock, a drop, a kick, and a locked player
reconnecting alone); no guess = 0; standings by total, then lower Σ errorPct, then earlier Σ lock time
(full ties share a rank); late joiners play from the next round (missed rounds `null`); in the
lobby an offline player is removed after 60 s; host offline > 15 s → earliest-joined connected
player hosts (explicit `leave` migrates at once); the creator takes the host seat from an
earlier guest on their FIRST arrival only (back after a prune or a leave, a normal player); kick bans the playerKey for the open house's
life; rematch keeps settings and connected players and deals unused houses; expiry after 2 h with
nobody connected or 24 h total leaves a tombstone so the code can't come back. Calls that never
report back survive a restart: a deal not landed within 20 s returns everyone to the lobby, and
results are retried by a stored 30 s watchdog (≤ 5 attempts, 5/10/20/40 s backoff on failures). Scoring is the
app's own `src/lib/scoring.ts`, imported by relative path (parity test: `scoring-parity.test.ts`).

## Run locally

```bash
cd live
npm install
npm run dev                 # wrangler dev on 127.0.0.1:8790 (inspector 9230), FixtureDealer
npm test                    # unit: engine, no-leak (+ differential), scoring parity, shell, router, churn, ticket, dealer, fuse
npm run test:integration    # starts wrangler dev itself, plays real 3-client games over WebSockets
npm run typecheck
```

Local dev signs tickets with the dev secret in `wrangler.toml` (`DEV_TOKEN_SECRET`); a non-dev
build refuses to run with it. The root app's `npm run test:run` and `tsc` exclude `live/`.

## Deploy staging

```bash
cd live
npx wrangler deploy --env staging                                   # no public URL (workers_dev = false)
npx wrangler secret put OPEN_HOUSE_TOKEN_SECRET --env staging       # once; without it /health is 503 and every socket gets 4503
LIVE_TOKEN_SECRET=… scripts/staging-test.sh                         # open workers.dev → integration test → close (trap)
```

`staging-test.sh` deploys from a temporary copy of `wrangler.toml` with `workers_dev = true`, waits
for `/health`, runs `vitest --project integration` against it, and on any exit (pass, fail, Ctrl-C)
redeploys from `wrangler.toml` and waits until `/health` stops answering 200 (exit 98/99 if it
can't confirm that). CI (`.github/workflows/ci.yml`, job `live`) runs typecheck, unit tests and a
`wrangler deploy --dry-run` bundle with no Cloudflare credentials; it never deploys.

Kill switch without a deploy (KV `LIVE_FLAGS`; takes ≤ ~60 s):

```bash
npx wrangler kv key put accept_new_games 0 --binding LIVE_FLAGS --env staging --remote   # stop new open houses
npx wrangler kv key delete accept_new_games --binding LIVE_FLAGS --env staging --remote  # resume
```

When P1 lands: set `DEALER = "http"`, `DEAL_URL` (preview deployment) and the secrets
`OPEN_HOUSE_INTERNAL_SECRET` + `VERCEL_BYPASS`; keep `PERSIST_RESULTS = "0"` on staging (spec §9.8).

## Free plan: limits and the fuse

Verified 2026-11-29 against Cloudflare's docs:

| Free-plan limit | Source | How we stay under it |
|---|---|---|
| Durable Objects on Free: **SQLite-backed only** | [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) | `new_sqlite_classes = ["OpenHouseServer", "Fuse"]` |
| **100,000 DO requests / day** (WebSocket upgrades, alarms, incoming WS messages billed **20:1**) | DO pricing | fuse counts upgrades, alarms, messages/20 |
| **13,000 GB-s / day** duration; idle hibernatable objects are not billed | DO pricing; [lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) | Hibernation API (`acceptWebSocket`), no `setTimeout` left pending (only around a dealer call), timers are alarms; outgoing messages are free |
| **100,000 rows written / day**; each `setAlarm()` = 1 row; deletes count | DO pricing | state written once per event that changes what storage holds; alarm only re-set when the earliest timer changes, once per wake; fuse counts every write |
| 5 GB storage / account, 1 GB per object (Free) | [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) | one small JSON value per open house; expiry wipes it to a tombstone |
| **100,000 Worker requests / day**, 10 ms CPU / request, **shared by every Worker on the account** (voiceracer production included) | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) | the fuse counts admitted upgrades. **Every other request also bills one Worker request, however early it is refused** (health, 404, bad Origin/ticket, rate-limited): the Worker can only refuse cheaply, not for free. Bounded per IP per minute by `RL_REQ_IP`; only a WAF rule in front of a custom domain stops it before the Worker runs ("Exposure") |
| Rate limiting bindings: approximate, per location | [Rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) | per-IP / global per-minute caps; the strict daily cap is the fuse |
| Free limits reset 00:00 UTC; over a limit, operations **fail** (no bill) | DO pricing | the fuse resets on the UTC day too |

**The fuse** (`fuse.ts`) adds every metered thing into one daily "unit" count (a Worker request,
a DO request, 20 WS messages, a row written, its own flushes). Summing separate meters into one
number over-counts on purpose. Two levels:

- **Soft, 80 %**: no *new* open houses (a code with no state gets `error break` + close 4503;
  `/health` says `accepting: false`). Games in progress and reconnects carry on.
- **Hard, 100 %**: every new socket is refused at the edge with 4503, before any DO, and each live
  socket is closed with `error break` + 4503 on its next message.

**Per-IP daily share** (`FUSE_IP_DAILY_SHARE`, 0.2): the units one address causes (its admitted
socket opens, its incoming messages, the rows its own events write) are also counted per IP
*bucket*, and an address past 20 % of the budget is refused at the edge (close `4029`, reason
`daily limit`) and its live sockets are closed on their next message. So no single address can trip
the fuse for everyone: it takes five. A bucket is 20 bits of a keyed daily HMAC of the address
(`router.ipBucket`), ~4,000 IPv4 addresses per bucket, so the fuse row never holds an IP (spec §9.7).
Couch play is fine: a 12-player 20-round game from one network is ≈ 400 units.

**Presence is always written (review 3).** Every presence fact a deadline runs from is stored and
written whenever it changes: a player's `offlineSince` (lobby prune, host check) on a drop, a
re-drop and a reconnect that clears it; `emptySince` (idle expiry); the host seat. One place
enforces it: `shell.ts persist()` writes the state iff `engine.persistable(state)` differs from
what storage holds (the invariant is spelled out there). The one connection fact not stored is the
socket id: a hibernation wake rebuilds it from the sockets' attachments (`resume`), and it means
nothing after a restart. So the only connection events that write nothing are those that change
nothing stored: a new tab replacing a socket that is still open (and the old socket's close), a
wake that finds every socket where storage has its player. Review 2's cheaper policy (a reconnect
and a re-drop wrote nothing) left a stale drop in storage, and the next wake or deploy acted on
it: after a host refresh and a restart, the guest who came back first took the host's seat; a solo
host connected for 3 h was expired by a restart (4004); a second drop was pruned 38 s after it.

**Socket churn is bounded by the per-IP share, not free.** A close-and-reconnect writes 2 rows
(its drop, its reconnect); an alarm that fires early is just set again, so the alarm adds a row or
two per 60 s window, not per reconnect. `test/unit/churn.test.ts` replays the review's case (one
ticket-holder reconnecting 30×/min, the per-IP allowance) for a full UTC day through router + DO +
fuse: ~5.2 units a reconnect (2 requests + 2 rows + the fuses' own flushes; review 2's policy was
~2.5, the first version ~6). The address reaches its share (1,000 units) after ~8 min and is cut off
at the edge (`4029 daily limit`), its bucket ends the day at 1,001 of 1,000, and the fuse total for
the day is 1,295 of 5,000 (review 2: 1,209), so it would take five such addresses to trip it.

Caveats: a pending batch is lost if its isolate is evicted (the DO side flushes every 10 units or
5 s to keep that small); edge refusals are not counted in the fuse (so a refused flood can't trip it
for everyone) but do bill Worker requests (above).

**Hibernation wakes** (review 2; `test/unit/hibernation.test.ts` evicts the object after every
event, `test/integration/hibernation.test.ts` runs it on workerd, `test/integration/restart.test.ts`
restarts the worker mid-game). A wake first puts every live socket back on its player and settles
presence, and only then fires due timers, so a timer due at the wake acts on the live sockets
(storage holds no socket ids): the deal deadline's lobby snapshot and the expiry's 4004 reach every
connected player. A player the wake finds without a socket (storage has them online: the close
event never came, e.g. a restart) is dated at that wake and written at once, so the prune and idle
deadlines run from it and peers get one `players` frame, not one per wake. Before, each wake
re-dated the drop unwritten: an abandoned lobby woke every minute forever, 4,320 units a day. Now
an abandoned lobby costs 16 units in all (4 wakes: found empty, two prunes, expiry 2 h later). An
alarm wake sets the next alarm once (`shell.alarm()` keeps an alarm this wake's load already set).

## Exposure: unauthenticated requests and the shared allowance

A `workers.dev` URL is public and can't have a WAF rule in front of it. Every request to it, valid
or not, invokes the Worker and spends one of the account's 100,000 Worker requests/day, which
voiceracer production also lives on; the rate-limit bindings bound one IP per minute per location,
not the day, and not many IPs. Hence:

- **Staging is off the internet by default** (`workers_dev = false`); `scripts/staging-test.sh`
  opens it only for the length of one test run.
- **Production plan (owner's gate, not done here):** route the worker on a custom domain in the
  `guesstheprice.ai` zone (`live.guesstheprice.ai`, `workers_dev = false`), and put a WAF
  rate-limiting rule in front of it, so floods are blocked before the Worker runs and bill nothing.
  On the Free plan that is the zone's one rate-limiting rule: match `http.request.uri.path` starting
  with `/parties/open-house/` or equal to `/health`, count by IP, ~20 requests per 10 s, block for
  10 s. DNS and the WAF rule are Joe's changes (spec §12); the worker side (route + env) lands with P2.
- Longer term: move the live server to its own Cloudflare account (its own allowance), as the review
  suggested, if the shared one gets tight.

Measured with the shell (`count()` hook): 3 players × 3 rounds ≈ 45 units; 6 × 10 ≈ 140;
12 × 20 ≈ 394. Staging's budget is **5,000 units/day** (soft at 4,000 ≈ 28 six-player 10-round
games), small because voiceracer staging (5,000) and production (20,000) share this account's free
allowance.

## Known gaps / follow-ups

- **Close latency, local only**: under `wrangler dev`, a close the DO initiates reaches the client
  as a frame in ms but the TCP close trails by ~10 s. On Cloudflare it completes in 90–220 ms
  (measured on staging). Refusals send an `error` frame first either way.
- Teams (P5): types and protocol slots exist; the engine answers `teams_unavailable`.
- Tickets ride in the URL query (spec §6) and are reusable until `exp` (≤ 10 min). Follow-up with P1:
  a `jti` the DO keeps single-use.
- Origin allowlist on staging matches `pricetag-<fragment>-foralice.vercel.app`; anyone can name a
  Vercel project like that, so it is defense in depth there (production will list one exact origin).
- Not here yet: Sentry (`@sentry/cloudflare`), metrics, the production env + `live.guesstheprice.ai`
  (plan in "Exposure"), the GitHub Actions deploy workflow, the load test (spec §11).
- **TODO (review finding 7, deferred, to file as an issue):** players who `leave` or are kicked
  during a game are kept as `left: true` records forever (engine.ts `removeOrLeave`), so the
  `players` frame grows with every join + leave: 500 join/leave cycles → a 61 KB frame. Fix: drop
  `left` records that have no score once the game ends (at `final` / `rematch`), and cap the number of
  `left` records per game (they already can't rejoin past the 12-player roster cap).
