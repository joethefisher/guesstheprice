# live/: the Open House game server

The realtime half of **Open House** (multiplayer, spec `kb/projects/guesstheprice/specs/multiplayer.md`):
a Cloudflare Worker plus one Durable Object per open house, on the **Workers Free plan**.
The Next app (Vercel + Postgres) stays the system of record; this worker holds the live game
and never touches the database directly.

- Staging: `https://gtp-live-staging.kai-lab.workers.dev` (`/health`)
- Production: not configured yet (needs P1 + Joe's DNS/flag gates, spec §12)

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
| `src/router.ts` | Worker routes and every edge refusal, before any DO wakes. |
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
`RoundListing` schema is strict. `test/unit/no-leak.test.ts` audits every frame of a scripted game
and 150 random event sequences.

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
player has locked; no guess = 0; standings by total, then lower Σ errorPct, then earlier Σ lock time
(full ties share a rank); late joiners play from the next round (missed rounds `null`); in the
lobby an offline player is removed after 60 s; host offline > 15 s → earliest-joined connected
player hosts (explicit `leave` migrates at once); kick bans the playerKey for the open house's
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
npm test                    # unit: engine, no-leak, scoring parity, shell, router, ticket, dealer, fuse
npm run test:integration    # starts wrangler dev itself, plays real 3-client games over WebSockets
npm run typecheck
```

Local dev signs tickets with the dev secret in `wrangler.toml` (`DEV_TOKEN_SECRET`); a non-dev
build refuses to run with it. The root app's `npm run test:run` and `tsc` exclude `live/`.

## Deploy staging

```bash
cd live
npx wrangler deploy --env staging                                   # gtp-live-staging.kai-lab.workers.dev
npx wrangler secret put OPEN_HOUSE_TOKEN_SECRET --env staging       # once; without it /health is 503 and every socket gets 4503
LIVE_URL=https://gtp-live-staging.kai-lab.workers.dev LIVE_TOKEN_SECRET=… npm run test:integration
```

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
| **100,000 rows written / day**; each `setAlarm()` = 1 row; deletes count | DO pricing | state written once per event that changes it; alarm only re-set when the earliest timer changes; fuse counts every write |
| 5 GB storage / account, 1 GB per object (Free) | [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) | one small JSON value per open house; expiry wipes it to a tombstone |
| **100,000 Worker requests / day**, 10 ms CPU / request | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) | fuse counts each upgrade; refusals happen before any DO |
| Rate limiting bindings: approximate, per location | [Rate limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) | per-IP / global per-minute caps; the strict daily cap is the fuse |
| Free limits reset 00:00 UTC; over a limit, operations **fail** (no bill) | DO pricing | the fuse resets on the UTC day too |

**The fuse** (`fuse.ts`) adds every metered thing into one daily "unit" count (a Worker request,
a DO request, 20 WS messages, a row written, its own flushes). Summing separate meters into one
number over-counts on purpose. Two levels:

- **Soft, 80 %**: no *new* open houses (a code with no state gets `error break` + close 4503;
  `/health` says `accepting: false`). Games in progress and reconnects carry on.
- **Hard, 100 %**: every new socket is refused at the edge with 4503, before any DO, and each live
  socket is closed with `error break` + 4503 on its next message.

Two honest caveats: a pending batch is lost if its isolate is evicted (the DO side flushes every
10 units or 5 s to keep that small), and requests refused at the edge (403/404/close 4001) still
bill a Worker request but are only bounded by the rate limits. One socket at the full 3 msgs/s
would cost ~13k billed requests a day, so the hard level is what bounds a hostile client.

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
- Not here yet: Sentry (`@sentry/cloudflare`), metrics, the production env + `live.guesstheprice.ai`,
  the GitHub Actions deploy workflow, the load test (spec §11).
