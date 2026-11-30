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
| `src/shell.ts` | The DO body: decides every connect-time refusal before accepting a socket, parses frames (strikes, 3 msg/s + 1 write/s buckets, heartbeat sweep, hard-fuse cut-off), runs the engine, persists state, keeps the alarm on the earliest timer, performs effects, runs dealer calls in the background, marks the sockets it closes (and resets the object to cut one that keeps sending). Node-testable (fake ctx). |
| `src/router.ts` | Worker routes and every edge refusal, before any DO wakes: per-IP request limit first (every route), then path/Origin/code, per-IP socket limit, the ticket, the fuse + per-IP daily share, and last the global socket limiter (so bad tickets can't use it up). It also closes, on its own socket, the connects the DO refused. |
| `src/refusal.ts` | How the DO hands a refusal to the Worker: a plain HTTP answer (`x-oh-refuse` + close code, reason, frames), never a socket in the DO (review 5). |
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

A refused connect (every close code below except `4000`, `4009`, `4010` and a live socket's `4029` /
`4503`) is answered by the **Worker**, on a socket of its own: its frames, then the close. The
Durable Object decides the refusals only it can (unknown open house while new ones are off, a
barred key, kicked, full, ended) before it accepts anything and returns them as a plain HTTP
answer (`refusal.ts`), so a refused client never has a socket in the object and nothing it sends
reaches it. The client sees the same frames and close code either way.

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
life; after an object reset or a restart mid-round (a wake that finds players storage has online
without a socket), the early reveal waits `RESUME_GRACE_MS` (10 s) for the ones who hadn't locked
(the round timer still ends the round on time; review 5); rematch keeps settings and connected
players and deals unused houses; expiry after 2 h with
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

**A new open house's alarms are its creator's (review 4).** Work no socket causes (alarm wakes,
the rows they write, a wake's presence settling, dealer outcomes) is charged to the IP bucket of
the address whose connect created the open house (`state.shell.ipb`, that UTC day only). And
because those alarms are billed after the address may have stopped connecting (the lobby prune
60 s after a drop, the idle expiry 2 h later: 7 units for a house left at once),
`shell.NEW_HOUSE_RESERVE` (8) is charged to that bucket only (`FuseClient.reserve`, not the day's
total) when the house is created, so the address's share runs out first. The bucket counts those
alarms twice (reserved, then when they run): it trips early, never late. `churn.test.ts` "a new
open house per connect" (one address at 30 connects a minute, all day): before, 168 houses, a
bucket of 1,008 and a day of 2,608 units (1,176 on no bucket), and two addresses tripped the hard
fuse at 2 h 06; now 66 houses, cut off at 2.2 min, a day of 1,032 units (0 on no bucket); two
addresses 2,075 and three 3,052 of 5,000, neither fuse level tripped.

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

**Closed sockets (review 4).** A socket the object closes is not gone: until its peer answers the
Close frame, workerd still lists it in `getWebSockets()` and delivers what it sends ([docs](https://developers.cloudflare.com/durable-objects/api/state/#getwebsockets):
"getWebSockets may still return WebSockets even after ws.close has been called"), and its
`readyState` can read OPEN again after a wake. A client ignoring Close frames used to keep
playing after a 4029 (15/15 renames applied over 5 min on workerd), the rate-limit, IP-share and
hard-fuse closes stopped none of its spend (10,000 frames = 500 units), and every wake re-attached
a 4010-swept player and cleared its stored drop (pruned at 180 s, not 60; a dead host was never
replaced, 22,988 units a day). Now every close the shell makes first **marks** the socket in its
attachment (`closing`), and detaches its player then; a marked socket is never re-attached by
`load()`, never swept, never sent to, and nothing it sends is applied. workerd has no per-socket
terminate, so a marked socket that sends `LATE_MAX` (20) frames gets the object reset
([`ctx.abort()`](https://developers.cloudflare.com/durable-objects/api/state/#abort): "immediately
resets a Durable Object"; verified on `wrangler dev`: every socket of that open house is cut, the
zombie's TCP included), after barring it from that open house for `BAR_MS` (10 min, close 4029):
its player key from anywhere, and new keys from its IP bucket (players already in the house, e.g.
a household behind the same NAT, still get back in). State is already stored (the presence
invariant), so the reset only costs the other players a reconnect, and a round in play waits
`RESUME_GRACE_MS` for them (below). 10,000 frames after a close now cost 2 units. `FakeCtx`
lists closing sockets the way workerd does (a server-closed `FakeWs` stays listed until
`drop()`); `test/unit/closing.test.ts` and `test/integration/closing.test.ts` (a raw-TCP client
that never answers a close) cover it.

**Refused before accepted (review 5).** The bar used to be checked after the object had accepted
the socket: the barred client was closed 4029, its 20 late frames reset the house again and
renewed the bar (6/6 on workerd; with the router and fuse, one address in an 8-player lobby reset
it 100 times in 10 min). Now `shell.connect()` decides every refusal (break, unknown, barred,
kicked, full, ended) before `ctx.acceptWebSocket`; the engine's own refusals come from the
connect's real step, computed first and applied only if it lets the player in. The Worker closes
the refused client (Protocol, above), so a barred client can't reset anything:
`test/unit/reset.test.ts` and `test/integration/reset.test.ts` replay the reviewer's loop (0
resets, 0 cuts). A reset also reserves `RESET_RESERVE_PER_SOCKET` (3, what each cut player's
reconnect costs its own bucket, measured) on the offender's bucket for every socket it cuts, so
its share pays for the reconnects it causes (they are billed to the other players' addresses).
Staging limits, one address, an 8-player lobby (`reset.test.ts`, router + DO + fuse): back every
3 s for 10 min, 1 reset, 198 tries refused, its bucket 428 units, the day's total 554; back as
soon as each bar ends all day, 32 resets, then it is cut off at its share (5.4 h), and the day
ends at 1,506 of 5,000 (before the fix: 100 resets in 10 min, and the hard fuse tripped). A
griefer's spare identities already in the house get one reset each per `BAR_MS`, bounded the same
way.

**One reset, one reserve (PR #20 review).** The reset awaits the bar's write and the fuse, and
workerd keeps delivering the zombie's frames meanwhile (a script writes them as fast as TCP takes
them). Each one used to run the reset again: on `wrangler dev`, 2-10 reserves per reset, and a
frame that found the fuse batch already handed to a flush aborted at once, cutting that flush and
the reserve in it (none reached the fuse with it 5-50 ms away; over a day, 113 resets, the
attacker never cut off, the hard fuse tripped). Now `lateFrame` sets `resetting` before its first
await and every later late frame returns, and the abort waits for `FuseClient.drain()`: the
flushes in flight that carry what was batched before the reset, then the rest (each round bounded
by `FUSE_TIMEOUT_MS`; an unreachable fuse fails open after 3 and the reset still happens).
Tests: `reset.test.ts` (unit) bursts 300 late frames with the fuse 1-50 ms away, an abort cutting
every fetch in flight: 1 reset, 1 reserve, in the fuse at the abort; the same all-day attacker
sending bursts: 22-23 resets, cut off at 3.7-3.9 h, the day at 1,391-1,455 of 5,000.
`test/integration/reset.test.ts` #4 writes 400 frames in one TCP write and reads the fuse row from
workerd's own storage: +1 reserve each time (the old code: +2).

**The batch outlives the reset (PR #20 review 2).** `index.ts` keeps one fuse batch per isolate
(`doFuse`), shared by every instance. The flushes a burst starts while its reset waits are cut by
the abort and never settle (workerd: awaiting one from another instance throws "can never
settle"); they stayed in the batch's in-flight set, so every later reset in that isolate gave up
at once: on `wrangler dev` with the fuse 30 ms away, the first reset `delivered` 10/10, later
resets `unreachable` 53/53, 6 of 8 reserves lost. Now each flush is tagged with the instance that
started it, and a reset calls `FuseClient.abandon()` right before `ctx.abort()`: its flushes leave
the in-flight set and their units go back into the batch (one that had already landed counts
twice: the safe side). A dead flush nobody abandoned is dropped when an await on it throws, and a
drain round never waits longer than `FUSE_TIMEOUT_MS`. The unit fake now shares one `doFuse`
across aborts and a cut fetch never settles, as on workerd (it used to swap in a fresh batch at
each abort, which hid this; the honest count is why the all-day attacker above is cut off
earlier). Tests: `reset.test.ts` "review 2" (4 resets in one isolate, every reserve in the fuse
before its abort and counted exactly once), `fuse.test.ts` (abandon, dead flushes), and
`test/integration/fuse-latency.test.ts`: a second `wrangler dev` on a test-only entry
(`fuse-latency-worker.ts`, the fuse 30 ms away; never deployed), 3 resets, all `delivered`.

**Reconnect backoff (client contract).** The early-reveal hold runs `RESUME_GRACE_MS` (10 s)
from the first player's return; partysocket's default retry cap is also 10 s, so a player back
10.3 s after the cut has forfeited a round with 30+ s left. The P3 client must cap its retry delay
at `RECONNECT_MAX_DELAY_MS` (4 s, `protocol.ts`; partysocket `maxReconnectionDelay`, and
`minReconnectionDelay` no higher): a failed first retry and a second one still land inside the
grace (2 x 4 s + `RECONNECT_HANDSHAKE_MS` 1.5 s < 10 s; `reset.test.ts` "the client contract").

**A reset mid-round** (review 5): it cuts every socket at once, and the first player back used to
be "every connected player": if they had locked, the round revealed and everyone else scored 0
(one address with five spare identities took all 5 rounds). A wake that finds players storage
has online without a socket now holds the EARLY reveal `RESUME_GRACE_MS` (10 s, partysocket's
first retry is 1-5 s) for those who hadn't locked; it reveals at once when they are all back and
locked, at the grace's end if not (the stored `resumeGrace` timer), and the round timer is not
touched. A deploy mid-round gets the same grace.

**A connect landing on a due timer** (review 4, finding 3): the timer fires before the connect
(it was due first), and its broadcast is in the new player's `welcome` snapshot, so the shell sends
that socket nothing before its `welcome` in that step.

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
  (measured on staging). Refusals send an `error` frame first either way, and are closed by the
  Worker, not the DO (review 5), so they close in ms locally too.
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
