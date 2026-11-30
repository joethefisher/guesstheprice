import { describe, expect, it } from "vitest";
import { Sim, lobby3, T0, HOUSES, dealFrom } from "../helpers";
import { createState, nextAlarm, computeStandings } from "../../src/engine";
import {
  CLOSE,
  COUNTDOWN_MS,
  DEFAULT_SETTINGS,
  HOST_OFFLINE_MS,
  IDLE_EXPIRE_MS,
  LOBBY_OFFLINE_MS,
  MAX_AGE_MS,
  REVEAL_MS,
  parseClientFrame,
  type ServerMsg,
} from "../../src/protocol";
import type { ResultsPayload } from "../../src/dealer";

const answerOf = (sim: Sim) => sim.round().answer;

/** host starts, countdown passes, round 1 is open */
function startGame(sim: Sim, rounds = 3, timerSec: number | null = 30) {
  const ids = lobby3(sim);
  sim.msg("ca", { type: "set_settings", settings: { rounds, timerSec } });
  sim.msg("ca", { type: "start" });
  sim.advance(COUNTDOWN_MS);
  expect(sim.s.phase).toBe("round");
  return ids;
}

describe("create + join", () => {
  it("creates a lobby with the default settings and an idle-expiry timer", () => {
    const s = createState("K7Q4XM", T0, "u:host");
    expect(s.phase).toBe("lobby");
    expect(s.settings).toEqual(DEFAULT_SETTINGS);
    expect(s.settings).toEqual({ mode: "solo", rounds: 5, timerSec: 45, emotes: true });
    expect(nextAlarm(s)).toBe(T0 + IDLE_EXPIRE_MS);
  });

  it("first joiner hosts; everyone gets welcome + snapshot; peers get players", () => {
    const sim = new Sim();
    const { a, b } = lobby3(sim);
    expect(sim.s.hostId).toBe(a);
    const w = sim.last("cb", "welcome")!;
    expect(w.you).toBe(b);
    expect(w.snapshot.phase).toBe("lobby");
    expect(w.snapshot.players.map((p) => p.name)).toEqual(["Avery", "Blake"]);
    // a saw b and c arrive
    const roster = sim.last("ca", "players")!;
    expect(roster.players.map((p) => p.name)).toEqual(["Avery", "Blake", "Casey"]);
    expect(roster.players[0]).toMatchObject({ isHost: true, signedIn: true, connected: true, team: null });
    expect(roster.players[1]).toMatchObject({ isHost: false, signedIn: false });
  });

  it("player ids are random per game, never the playerKey", () => {
    const sim = new Sim();
    lobby3(sim);
    const json = JSON.stringify(sim.frames);
    expect(json).not.toContain("u:host");
    expect(json).not.toContain("pid-b");
  });

  it("dedupes display names", () => {
    const sim = new Sim();
    sim.connect("c1", "a:1", "Sam");
    sim.connect("c2", "a:2", "sam");
    expect(sim.s.players.map((p) => p.name)).toEqual(["Sam", "sam 2"]);
  });

  it("the creator takes the host seat when they arrive after a guest (lobby only)", () => {
    const sim = new Sim("K7Q4XM", "u:host");
    const g = sim.connect("cg", "a:guest", "Guest")!;
    expect(sim.s.hostId).toBe(g);
    const h = sim.connect("ch", "u:host", "Host", { creator: true })!;
    expect(sim.s.hostId).toBe(h);
    expect(sim.last("cg", "host")!.hostId).toBe(h);
  });

  it("the creator takes the host seat even when a guest created the object (no creatorKey yet)", () => {
    const sim = new Sim("K7Q4XM", null);
    const g = sim.connect("cg", "a:guest", "Guest")!;
    expect(sim.s.hostId).toBe(g);
    const h = sim.connect("ch", "u:creator", "Creator", { creator: true })!;
    expect(sim.s.creatorKey).toBe("u:creator");
    expect(sim.s.hostId).toBe(h);
    // a second "creator" ticket (another key) can't take it again
    sim.connect("cx", "u:other", "Other", { creator: true });
    expect(sim.s.hostId).toBe(h);
  });

  it("only the creator's FIRST arrival takes host: back after a lobby prune or a leave, they are a normal player (spec §4)", () => {
    const sim = new Sim("K7Q4XM", "u:host");
    const h = sim.connect("ch", "u:host", "Host", { creator: true })!;
    const g = sim.connect("cg", "a:guest", "Guest")!;
    expect(sim.s.hostId).toBe(h);
    // the creator drops; after 15 s the guest hosts, after 60 s the creator is pruned from the lobby
    sim.drop("ch");
    sim.advance(HOST_OFFLINE_MS + 1);
    expect(sim.s.hostId).toBe(g);
    sim.advance(LOBBY_OFFLINE_MS);
    expect(sim.s.players.map((p) => p.key)).toEqual(["a:guest"]);
    // the creator's ticket (host: true) comes back: a fresh player record, but not the host
    const back = sim.connect("ch2", "u:host", "Host", { creator: true })!;
    expect(back).not.toBe(h);
    expect(sim.s.hostId).toBe(g);
    expect(sim.inbox("cg").some((m) => m.type === "host" && m.hostId === back)).toBe(false);
    // same after an explicit leave in the lobby (which removes the record too)
    sim.msg("ch2", { type: "leave" });
    sim.connect("ch3", "u:host", "Host", { creator: true });
    expect(sim.s.hostId).toBe(g);
    // the current host can still hand it back
    const again = sim.s.players.find((p) => p.key === "u:host")!.id;
    sim.msg("cg", { type: "make_host", playerId: again });
    expect(sim.s.hostId).toBe(again);
  });

  it("caps at 12 players: the 13th is refused with 4003", () => {
    const sim = new Sim();
    for (let i = 0; i < 12; i++) sim.connect(`c${i}`, `a:p${i}`, `Player ${i}`);
    sim.connect("c13", "a:p13", "Thirteen");
    expect(sim.closed.get("c13")?.code).toBe(CLOSE.full);
    expect(sim.s.players).toHaveLength(12);
  });

  it("reconnect maps the same playerKey back to the same playerId and replaces the old socket", () => {
    const sim = new Sim();
    const { b } = lobby3(sim);
    const again = sim.connect("cb2", "a:pid-b", "Blake")!;
    expect(again).toBe(b);
    expect(sim.closed.get("cb")?.code).toBe(CLOSE.replaced);
    expect(sim.last("cb2", "welcome")!.you).toBe(b);
  });
});

describe("settings", () => {
  const parse = (settings: unknown) => parseClientFrame(JSON.stringify({ type: "set_settings", settings }));

  it("rounds 1-20", () => {
    expect(parse({ rounds: 1 }).ok).toBe(true);
    expect(parse({ rounds: 20 }).ok).toBe(true);
    expect(parse({ rounds: 0 }).ok).toBe(false);
    expect(parse({ rounds: 21 }).ok).toBe(false);
    expect(parse({ rounds: 2.5 }).ok).toBe(false);
  });

  it("timer off (null) or 10-300 s in steps of 5", () => {
    expect(parse({ timerSec: null }).ok).toBe(true);
    expect(parse({ timerSec: 10 }).ok).toBe(true);
    expect(parse({ timerSec: 300 }).ok).toBe(true);
    expect(parse({ timerSec: 45 }).ok).toBe(true);
    expect(parse({ timerSec: 5 }).ok).toBe(false);
    expect(parse({ timerSec: 305 }).ok).toBe(false);
    expect(parse({ timerSec: 12 }).ok).toBe(false);
  });

  it("emotes on/off; unknown keys refused", () => {
    expect(parse({ emotes: false }).ok).toBe(true);
    expect(parse({ emotes: "no" }).ok).toBe(false);
    expect(parse({ movement: "free" }).ok).toBe(false);
  });

  it("host-only, lobby-only, broadcast to everyone", () => {
    const sim = new Sim();
    lobby3(sim);
    sim.msg("cb", { type: "set_settings", settings: { rounds: 3 } });
    expect(sim.errors("cb")).toContain("not_host");
    sim.msg("ca", { type: "set_settings", settings: { rounds: 3, timerSec: null, emotes: false } });
    expect(sim.s.settings).toEqual({ mode: "solo", rounds: 3, timerSec: null, emotes: false });
    expect(sim.last("cc", "settings")!.settings.rounds).toBe(3);
    sim.msg("ca", { type: "start" });
    sim.msg("ca", { type: "set_settings", settings: { rounds: 7 } });
    expect(sim.errors("ca")).toContain("wrong_phase");
    expect(sim.s.settings.rounds).toBe(3);
  });

  it("the engine re-validates (defense in depth) and refuses teams until P5", () => {
    const sim = new Sim();
    lobby3(sim);
    sim.msg("ca", { type: "set_settings", settings: { rounds: 99 } } as never);
    expect(sim.errors("ca")).toContain("bad_message");
    sim.msg("ca", { type: "set_settings", settings: { mode: "teams" } });
    expect(sim.errors("ca")).toContain("teams_unavailable");
    expect(sim.s.settings.mode).toBe("solo");
  });
});

describe("start + deal", () => {
  it("needs the host and at least 2 connected players", () => {
    const sim = new Sim();
    sim.connect("ca", "u:host", "Avery", { creator: true });
    sim.msg("ca", { type: "start" });
    expect(sim.errors("ca")).toContain("not_enough_players");
    sim.connect("cb", "a:b", "Blake");
    sim.msg("cb", { type: "start" });
    expect(sim.errors("cb")).toContain("not_host");
    sim.msg("ca", { type: "start" });
    expect(sim.s.phase).toBe("countdown");
  });

  it("countdown → deal → round 1 after 3 s; round_start carries no answer", () => {
    const sim = new Sim();
    lobby3(sim);
    sim.msg("ca", { type: "start" });
    const cd = sim.last("cb", "countdown")!;
    expect(cd.startsAt).toBe(T0 + COUNTDOWN_MS);
    const deal = sim.calls.find((e) => e.kind === "callDeal");
    expect(deal).toMatchObject({ kind: "callDeal", req: { code: "K7Q4XM", seq: 1, rounds: 5, excludeListingIds: [] } });
    sim.advance(COUNTDOWN_MS - 1);
    expect(sim.s.phase).toBe("countdown");
    sim.advance(1);
    expect(sim.s.phase).toBe("round");
    const rs = sim.last("cc", "round_start")!;
    expect(rs).toMatchObject({ n: 1, total: 5, endsAt: T0 + COUNTDOWN_MS + 45_000 });
    expect(rs.listing).not.toHaveProperty("id");
    expect(rs.listing.roundToken).toMatch(/^tok/);
  });

  it("a deal that lands after the countdown starts round 1 at once", () => {
    const sim = new Sim();
    sim.autoDeal = false;
    lobby3(sim);
    sim.msg("ca", { type: "start" });
    sim.advance(COUNTDOWN_MS + 2_000);
    expect(sim.s.phase).toBe("countdown");
    const req = (sim.calls.find((e) => e.kind === "callDeal") as { req: { seq: number; rounds: number } }).req;
    const d = dealFrom(HOUSES, { rounds: req.rounds, excludeListingIds: [] });
    sim.dispatch({ type: "dealt", seq: req.seq, deal: d, tokens: d.listings.map((_, i) => `t${i}`) });
    expect(sim.s.phase).toBe("round");
    expect(sim.round().startedAt).toBe(sim.now);
  });

  it("a deal that never reports back (restart mid-call) times out to the lobby after 20 s", () => {
    const sim = new Sim();
    sim.autoDeal = false;
    lobby3(sim);
    sim.msg("ca", { type: "start" });
    expect(sim.s.timers.dealDeadline).toBe(T0 + 20_000);
    sim.advance(19_999);
    expect(sim.s.phase).toBe("countdown");
    sim.advance(1);
    expect(sim.s.phase).toBe("lobby");
    expect(sim.errors("cb")).toContain("deal_failed");
    // the host can simply start again
    sim.autoDeal = true;
    sim.msg("ca", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    expect(sim.s.phase).toBe("round");
    expect(sim.s.game!.seq).toBe(2);
    expect(sim.s.timers.dealDeadline).toBeUndefined();
  });

  it("a failed deal sends everyone back to the lobby with an error and a snapshot", () => {
    const sim = new Sim();
    sim.autoDeal = false;
    lobby3(sim);
    sim.msg("ca", { type: "start" });
    sim.dispatch({ type: "deal_failed", seq: 1 });
    expect(sim.s.phase).toBe("lobby");
    expect(sim.errors("cb")).toContain("deal_failed");
    expect(sim.last("cb", "snapshot")!.phase).toBe("lobby");
    // a stale deal for that seq is ignored
    sim.dispatch({ type: "dealt", seq: 1, deal: dealFrom(HOUSES, { rounds: 5, excludeListingIds: [] }), tokens: [] });
    expect(sim.s.phase).toBe("lobby");
  });
});

describe("rounds", () => {
  it("every player locks → the reveal fires early, before the timer", () => {
    const sim = new Sim();
    const { a, b, c } = startGame(sim);
    const ans = answerOf(sim);
    sim.msg("ca", { type: "guess", n: 1, value: ans });
    sim.msg("cb", { type: "guess", n: 1, value: Math.round(ans * 1.1) });
    expect(sim.s.phase).toBe("round");
    // locked broadcasts carry no value
    const locked = sim.inbox("cc").filter((m) => m.type === "locked");
    expect(locked).toEqual([
      { type: "locked", playerId: a, n: 1 },
      { type: "locked", playerId: b, n: 1 },
    ]);
    sim.advance(1_000);
    sim.msg("cc", { type: "guess", n: 1, value: Math.round(ans * 0.5) });
    expect(sim.s.phase).toBe("reveal");
    const r = sim.last("ca", "reveal")!;
    expect(r.n).toBe(1);
    expect(r.actualPrice).toBe(ans);
    expect(r.results.map((x) => [x.playerId, x.score])).toEqual([
      [a, 100],
      [b, 90],
      [c, 50],
    ]);
    expect(r.nextAt).toBe(sim.now + REVEAL_MS);
  });

  it("guess validation: wrong round, double lock, out of range", () => {
    const sim = new Sim();
    startGame(sim);
    sim.msg("ca", { type: "guess", n: 2, value: 500_000 });
    expect(sim.errors("ca")).toContain("wrong_round");
    sim.msg("ca", { type: "guess", n: 1, value: 500_000 });
    sim.msg("ca", { type: "guess", n: 1, value: 600_000 });
    expect(sim.errors("ca")).toContain("already_locked");
    expect(sim.round().guesses[sim.s.players[0].id].value).toBe(500_000);
    expect(parseClientFrame(JSON.stringify({ type: "guess", n: 1, value: 0 })).ok).toBe(false);
    expect(parseClientFrame(JSON.stringify({ type: "guess", n: 1, value: 1_000_000_001 })).ok).toBe(false);
    expect(parseClientFrame(JSON.stringify({ type: "guess", n: 1, value: 12.5 })).ok).toBe(false);
  });

  it("timer edges: +400 and +500 ms accepted, +600 ms rejected; the alarm reveals; no guess = 0", () => {
    const sim = new Sim();
    const { a, b, c } = startGame(sim, 3, 30);
    const endsAt = sim.round().endsAt!;
    expect(nextAlarm(sim.s)).toBe(endsAt + 501);
    sim.advance(endsAt + 400 - sim.now);
    sim.msg("ca", { type: "guess", n: 1, value: 400_000 });
    expect(sim.round().guesses[a]).toBeDefined();
    sim.advance(100); // exactly endsAt + 500: still inside the grace (spec §4 "≤")
    sim.msg("cc", { type: "guess", n: 1, value: 410_000 });
    expect(sim.round().guesses[c]).toBeDefined();
    sim.now = endsAt + 600; // the alarm has not run yet: the event itself is late
    sim.msg("cb", { type: "guess", n: 1, value: 400_000 });
    expect(sim.s.phase).toBe("reveal"); // the overdue deadline fired first
    expect(sim.errors("cb")).toContain("not_in_round");
    const r = sim.last("cc", "reveal")!;
    expect(r.results.find((x) => x.playerId === b)).toMatchObject({ guess: null, score: 0, tier: null, errorPct: null });
    expect(r.results.find((x) => x.playerId === c)).toMatchObject({ guess: 410_000 });
  });

  it("the alarm alone (no guesses) reveals at endsAt + grace", () => {
    const sim = new Sim();
    startGame(sim, 2, 10);
    const endsAt = sim.round().endsAt!;
    sim.advance(endsAt + 500 - sim.now);
    expect(sim.s.phase).toBe("round");
    sim.advance(1);
    expect(sim.s.phase).toBe("reveal");
  });

  it("a disconnected player never stalls the round", () => {
    const sim = new Sim();
    const { c } = startGame(sim);
    sim.msg("ca", { type: "guess", n: 1, value: 300_000 });
    sim.msg("cb", { type: "guess", n: 1, value: 300_000 });
    expect(sim.s.phase).toBe("round");
    sim.drop("cc");
    expect(sim.s.phase).toBe("reveal");
    expect(sim.last("ca", "reveal")!.results.find((x) => x.playerId === c)!.score).toBe(0);
  });

  // review 3, finding 4: early reveal is checked after every event (settle), a reconnect included
  it.each([
    ["untimed", null],
    ["timed", 60],
  ] as const)("%s: a locked player who comes back alone (everyone else offline) reveals the round at once", (_l, timerSec) => {
    const sim = new Sim();
    const { a, b, c } = startGame(sim, 2, timerSec);
    sim.msg("ca", { type: "guess", n: 1, value: 500_000 });
    sim.drop("cc");
    sim.advance(500);
    sim.drop("ca");
    sim.advance(500);
    sim.drop("cb"); // nobody connected: nothing reveals
    expect(sim.s.phase).toBe("round");
    sim.advance(2_000);
    sim.connect("ca2", "u:host", "Avery", { creator: true });
    expect(sim.s.phase).toBe("reveal");
    // the welcome (still the round, with my guess), then the reveal
    const mine = sim.inbox("ca2").map((m) => m.type);
    expect(mine.slice(0, 1)).toEqual(["welcome"]);
    expect(mine.filter((t) => t === "reveal")).toHaveLength(1);
    expect((sim.inbox("ca2")[0] as Extract<ServerMsg, { type: "welcome" }>).snapshot.round!.myGuess).toBe(500_000);
    expect(sim.last("ca2", "reveal")!.results.map((x) => [x.playerId, x.guess])).toEqual([
      [a, 500_000],
      [b, null],
      [c, null],
    ]);
  });

  it("a player who comes back alone WITHOUT a lock doesn't reveal; their lock then does", () => {
    const sim = new Sim();
    startGame(sim, 2, null);
    sim.msg("ca", { type: "guess", n: 1, value: 500_000 });
    sim.drop("cc");
    sim.drop("ca");
    sim.drop("cb");
    sim.connect("cb2", "a:pid-b", "Blake");
    expect(sim.s.phase).toBe("round");
    sim.msg("cb2", { type: "guess", n: 1, value: 600_000 });
    expect(sim.s.phase).toBe("reveal");
  });

  it("untimed: only the host can reveal_now; timed rounds refuse it", () => {
    const sim = new Sim();
    startGame(sim, 2, null);
    expect(sim.round().endsAt).toBeNull();
    sim.msg("cb", { type: "reveal_now" });
    expect(sim.errors("cb")).toContain("not_host");
    sim.msg("ca", { type: "reveal_now" });
    expect(sim.s.phase).toBe("reveal");

    const t = new Sim();
    startGame(t, 2, 30);
    t.msg("ca", { type: "reveal_now" });
    expect(t.errors("ca")).toContain("timed_round");
  });

  it("reveal → next round after 10 s or on the host's next; last reveal → final", () => {
    const sim = new Sim();
    startGame(sim, 2, 30);
    sim.msg("ca", { type: "guess", n: 1, value: 1 });
    sim.msg("cb", { type: "guess", n: 1, value: 1 });
    sim.msg("cc", { type: "guess", n: 1, value: 1 });
    expect(sim.s.phase).toBe("reveal");
    sim.msg("cb", { type: "next" });
    expect(sim.errors("cb")).toContain("not_host");
    sim.advance(REVEAL_MS);
    expect(sim.s.phase).toBe("round");
    expect(sim.s.game!.n).toBe(2);
    sim.advance(30_501);
    expect(sim.s.phase).toBe("reveal");
    sim.msg("ca", { type: "next" });
    expect(sim.s.phase).toBe("final");
    const f = sim.last("cc", "final")!;
    expect(f.rounds).toHaveLength(2);
    expect(f.openHouseGameId).toBe("ohg_1");
  });
});

describe("scoreboard + final", () => {
  it("standings: total desc, ties by lower Σ errorPct, then earlier lock; full ties share a rank", () => {
    const sim = new Sim();
    const ids = lobby3(sim);
    const d = sim.connect("cd", "a:pid-d", "Drew")!;
    sim.msg("ca", { type: "set_settings", settings: { rounds: 1, timerSec: 30 } });
    sim.msg("ca", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    const ans = answerOf(sim);
    // b and c: same score (90), b's error is 0.1 over, c's 0.104 under → rounds to 90 too
    sim.msg("cb", { type: "guess", n: 1, value: Math.round(ans * 1.1) });
    sim.advance(100);
    sim.msg("cc", { type: "guess", n: 1, value: Math.round(ans * 0.896) });
    sim.msg("ca", { type: "guess", n: 1, value: ans });
    sim.msg("cd", { type: "guess", n: 1, value: Math.round(ans * 3) });
    const r = sim.last("ca", "reveal")!;
    const scores = Object.fromEntries(r.results.map((x) => [x.playerId, x.score]));
    expect(scores[ids.b]).toBe(90);
    expect(scores[ids.c]).toBe(90);
    expect(r.standings.map((x) => [x.playerId, x.rank])).toEqual([
      [ids.a, 1],
      [ids.b, 2],
      [ids.c, 3],
      [d, 4],
    ]);
    expect(r.standings[0].roundScores).toEqual([100]);
  });

  it("identical results share a rank; equal score + error is decided by lock time", () => {
    const sim = new Sim();
    const ids = lobby3(sim);
    sim.msg("ca", { type: "set_settings", settings: { rounds: 1, timerSec: 30 } });
    sim.msg("ca", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    sim.msg("cb", { type: "guess", n: 1, value: 777 });
    sim.advance(50);
    sim.msg("cc", { type: "guess", n: 1, value: 777 });
    sim.msg("ca", { type: "guess", n: 1, value: 777 });
    const st = sim.last("ca", "reveal")!.standings;
    // same score, same error: b locked first; c and a locked at the same ms → shared rank
    expect(st[0]).toMatchObject({ playerId: ids.b, rank: 1 });
    expect(st.slice(1).map((x) => x.rank)).toEqual([2, 2]);
    expect(st.slice(1).map((x) => x.playerId).sort()).toEqual([ids.a, ids.c].sort());
  });

  it("final posts results server-to-server with playerKeys; retries ≤ 5 with backoff", () => {
    const sim = new Sim();
    startGame(sim, 1, 30);
    for (const c of ["ca", "cb", "cc"]) sim.msg(c, { type: "guess", n: 1, value: 250_000 });
    sim.msg("ca", { type: "next" });
    expect(sim.s.phase).toBe("final");
    const calls = sim.calls.filter((e) => e.kind === "callResults") as { payload: ResultsPayload }[];
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.players.map((p) => p.playerKey).sort()).toEqual(["a:pid-b", "a:pid-c", "u:host"]);
    expect(calls[0].payload.rounds[0].results.every((x) => x.lockMs !== null)).toBe(true);
    // failures → retry at +5 s, +10 s, +20 s, +40 s, then give up after attempt 5
    const gaps: number[] = [];
    for (let i = 0; i < 6; i++) {
      sim.dispatch({ type: "results_failed", seq: 1 });
      const t = sim.s.timers.resultsRetry;
      if (t === undefined) break;
      gaps.push(t - sim.now);
      sim.advance(t - sim.now);
    }
    expect(gaps).toEqual([5_000, 10_000, 20_000, 40_000]);
    expect(sim.s.results).toBeNull();
    expect(sim.calls.filter((e) => e.kind === "callResults")).toHaveLength(5);
  });

  it("results watchdog: a call that never reports back (restart mid-call) is retried after 30 s", () => {
    const sim = new Sim();
    startGame(sim, 1, 30);
    for (const c of ["ca", "cb", "cc"]) sim.msg(c, { type: "guess", n: 1, value: 250_000 });
    sim.msg("ca", { type: "next" });
    const sent = () => sim.calls.filter((e) => e.kind === "callResults").length;
    expect(sent()).toBe(1);
    sim.advance(29_999);
    expect(sent()).toBe(1);
    sim.advance(1);
    expect(sent()).toBe(2);
    expect(sim.s.results?.attempt).toBe(2);
    sim.dispatch({ type: "results_ok", seq: 1 });
    expect(sim.s.results).toBeNull();
    expect(sim.s.timers.resultsRetry).toBeUndefined();
    sim.advance(120_000);
    expect(sent()).toBe(2);
  });

  it("rematch: back to the lobby with the same settings and connected players, new houses", () => {
    const sim = new Sim();
    startGame(sim, 2, 30);
    const used = sim.s.game!.rounds.map((r) => r.listing.id);
    sim.drop("cc");
    for (let n = 1; n <= 2; n++) {
      sim.msg("ca", { type: "guess", n, value: 100_000 });
      sim.msg("cb", { type: "guess", n, value: 100_000 });
      sim.msg("ca", { type: "next" });
    }
    expect(sim.s.phase).toBe("final");
    sim.msg("cb", { type: "rematch" });
    expect(sim.errors("cb")).toContain("not_host");
    sim.msg("ca", { type: "rematch" });
    expect(sim.s.phase).toBe("lobby");
    expect(sim.s.players.map((p) => p.name)).toEqual(["Avery", "Blake"]); // offline Casey dropped
    expect(sim.s.settings).toMatchObject({ rounds: 2, timerSec: 30 });
    expect(sim.last("cb", "snapshot")!.phase).toBe("lobby");
    sim.msg("ca", { type: "start" });
    const deal = sim.calls.filter((e) => e.kind === "callDeal").pop() as { req: { seq: number; excludeListingIds: string[] } };
    expect(deal.req.seq).toBe(2);
    expect(deal.req.excludeListingIds).toEqual(used);
    sim.advance(COUNTDOWN_MS);
    const next = sim.s.game!.rounds.map((r) => r.listing.id);
    expect(next.some((id) => used.includes(id))).toBe(false);
  });
});

describe("presence, host, kick, late join", () => {
  it("host offline > 15 s → the earliest-joined connected player hosts", () => {
    const sim = new Sim();
    const { b } = lobby3(sim);
    sim.drop("ca");
    sim.advance(HOST_OFFLINE_MS - 1);
    expect(sim.s.hostId).not.toBe(b);
    sim.advance(1);
    expect(sim.s.hostId).toBe(b);
    expect(sim.last("cc", "host")!.hostId).toBe(b);
    // the original host returns as a normal player; the new host can hand it back
    const a = sim.connect("ca2", "u:host", "Avery")!;
    expect(sim.s.hostId).toBe(b);
    sim.msg("cb", { type: "make_host", playerId: a });
    expect(sim.s.hostId).toBe(a);
  });

  it("a host who reconnects within 15 s keeps the seat", () => {
    const sim = new Sim();
    const { a } = lobby3(sim);
    sim.drop("ca");
    sim.advance(10_000);
    sim.connect("ca2", "u:host", "Avery");
    sim.advance(10_000);
    expect(sim.s.hostId).toBe(a);
  });

  it("an explicit leave by the host migrates immediately", () => {
    const sim = new Sim();
    const { b } = startGame(sim);
    sim.msg("ca", { type: "leave" });
    expect(sim.s.hostId).toBe(b);
    expect(sim.closed.get("ca")?.code).toBe(1000);
    // in a game the leaver stays in the standings
    expect(sim.s.players.find((p) => p.key === "u:host")!.left).toBe(true);
  });

  it("kick: host only, closes 4008, bans the playerKey for this open house", () => {
    const sim = new Sim();
    const { c } = lobby3(sim);
    sim.msg("cb", { type: "kick", playerId: c });
    expect(sim.errors("cb")).toContain("not_host");
    sim.msg("ca", { type: "kick", playerId: c });
    expect(sim.inbox("cc").some((m) => m.type === "kicked")).toBe(true);
    expect(sim.closed.get("cc")?.code).toBe(CLOSE.kicked);
    expect(sim.s.players.map((p) => p.name)).toEqual(["Avery", "Blake"]);
    sim.connect("cc2", "a:pid-c", "Casey again");
    expect(sim.closed.get("cc2")?.code).toBe(CLOSE.kicked);
    expect(sim.s.players).toHaveLength(2);
  });

  it("late join: plays from the next round; missed rounds are null in the standings", () => {
    const sim = new Sim();
    startGame(sim, 3, 30);
    const late = sim.connect("cl", "a:late", "Lee")!;
    expect(sim.player(late).joinedRound).toBe(2);
    sim.msg("cl", { type: "guess", n: 1, value: 300_000 });
    expect(sim.errors("cl")).toContain("not_in_round");
    // the late joiner doesn't hold up round 1
    for (const c of ["ca", "cb", "cc"]) sim.msg(c, { type: "guess", n: 1, value: 300_000 });
    expect(sim.s.phase).toBe("reveal");
    sim.msg("ca", { type: "next" });
    expect(sim.round().active).toContain(late);
    sim.msg("cl", { type: "guess", n: 2, value: 300_000 });
    expect(sim.round().guesses[late]).toBeDefined();
    for (const c of ["ca", "cb", "cc"]) sim.msg(c, { type: "guess", n: 2, value: 300_000 });
    const st = sim.last("cl", "reveal")!.standings.find((x) => x.playerId === late)!;
    expect(st.roundScores[0]).toBeNull();
    expect(typeof st.roundScores[1]).toBe("number");
  });

  it("lobby: a player offline for 60 s is removed", () => {
    const sim = new Sim();
    lobby3(sim);
    sim.drop("cc");
    sim.advance(LOBBY_OFFLINE_MS - 1);
    expect(sim.s.players).toHaveLength(3);
    sim.advance(1);
    expect(sim.s.players.map((p) => p.name)).toEqual(["Avery", "Blake"]);
  });

  it("in a game, an offline player stays in the standings and scores 0", () => {
    const sim = new Sim();
    const { c } = startGame(sim, 1, 30);
    sim.drop("cc");
    sim.advance(LOBBY_OFFLINE_MS * 2);
    expect(sim.s.players.find((p) => p.id === c)).toBeDefined();
  });

  it("emotes: relayed, 1/s with a burst of 3, ignored when off", () => {
    const sim = new Sim();
    const { a } = lobby3(sim);
    for (let i = 0; i < 5; i++) sim.msg("ca", { type: "emote", emote: "fire" });
    expect(sim.inbox("cb").filter((m) => m.type === "emote")).toHaveLength(3);
    expect(sim.last("cb", "emote")).toEqual({ type: "emote", playerId: a, emote: "fire" });
    sim.advance(1_000);
    sim.msg("ca", { type: "emote", emote: "clap" });
    sim.msg("ca", { type: "emote", emote: "clap" });
    expect(sim.inbox("cb").filter((m) => m.type === "emote")).toHaveLength(4);
    sim.msg("ca", { type: "set_settings", settings: { emotes: false } });
    sim.advance(10_000);
    const before = sim.inbox("cc").filter((m) => m.type === "emote").length;
    sim.msg("cb", { type: "emote", emote: "wow" });
    expect(sim.inbox("cc").filter((m) => m.type === "emote")).toHaveLength(before);
  });
});

describe("timers + lifetime", () => {
  it("one alarm: always the earliest named timer", () => {
    const sim = new Sim();
    startGame(sim, 3, 60);
    sim.drop("ca"); // hostCheck at +15 s, earlier than roundEnd at +60.5 s
    expect(sim.s.timers.hostCheck).toBeDefined();
    expect(nextAlarm(sim.s)).toBe(Math.min(...(Object.values(sim.s.timers) as number[])));
    expect(nextAlarm(sim.s)).toBe(sim.s.timers.hostCheck);
  });

  it("expires after 2 h with zero connections: a tombstone, later connects get 4004", () => {
    const sim = new Sim();
    lobby3(sim);
    for (const c of ["ca", "cb", "cc"]) sim.drop(c);
    sim.advance(IDLE_EXPIRE_MS);
    expect(sim.s.expired).toBe(true);
    expect(sim.s.players).toEqual([]);
    expect(sim.calls.some((e) => e.kind === "wipe")).toBe(true);
    expect(sim.calls.find((e) => e.kind === "callStatus")).toMatchObject({ status: { status: "expired", code: "K7Q4XM" } });
    sim.connect("cz", "a:z", "Zed");
    expect(sim.closed.get("cz")?.code).toBe(CLOSE.gone);
    expect(nextAlarm(sim.s)).toBeNull();
  });

  it("expires at 24 h even with players connected", () => {
    const sim = new Sim();
    lobby3(sim);
    for (let i = 0; i < 24; i++) {
      sim.advance(60 * 60_000);
      sim.msg("ca", { type: "emote", emote: "wow" }); // keep busy
    }
    expect(sim.s.expired).toBe(true);
    expect(sim.closed.get("cb")?.code).toBe(CLOSE.gone);
    expect(MAX_AGE_MS).toBe(24 * 60 * 60_000);
  });

  it("reconnect mid-round gets a snapshot with its own locked guess", () => {
    const sim = new Sim();
    const { b, c } = startGame(sim);
    sim.msg("cb", { type: "guess", n: 1, value: 654_321 });
    sim.drop("cb");
    sim.connect("cb2", "a:pid-b", "Blake");
    const w = sim.last("cb2", "welcome")!;
    expect(w.you).toBe(b);
    expect(w.snapshot.phase).toBe("round");
    expect(w.snapshot.round).toMatchObject({ n: 1, myGuess: 654_321, lockedIds: [b] });
    expect(w.snapshot.round!.listing).not.toHaveProperty("id");
    // and the others' snapshot shows no value for b
    const other = sim.dispatch({ type: "connect", conn: "cc2", key: "a:pid-c", name: "Casey", signedIn: false, creator: false, newId: "x" });
    const wc = other.find((e) => e.kind === "send" && e.msg.type === "welcome") as { msg: Extract<ServerMsg, { type: "welcome" }> };
    expect(wc.msg.you).toBe(c);
    expect(wc.msg.snapshot.round!.myGuess).toBeNull();
  });

  it("computeStandings is empty before any game", () => {
    expect(computeStandings(createState("K7Q4XM", T0, null))).toEqual([]);
  });
});
