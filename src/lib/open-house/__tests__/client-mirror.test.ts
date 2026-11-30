import { describe, expect, it } from "vitest";
// The REAL live engine and its fixtures: the mirror is tested against what the server actually
// sends, not a hand-written imitation of it.
import { createState, nextAlarm, reduce, type EngineEvent, type EngineState } from "../../../../live/src/engine";
import { DealResponse, type FixtureHouse } from "../../../../live/src/dealer";
import fixtures from "../../../../live/fixtures/listings.json";
import { applyServerMsg, guessToResend, initialMirror, markGuessSent, pruneEmotes, type Mirror } from "@/lib/open-house/client/mirror";
import { GUESS_GRACE_MS, type ClientMsg, type ServerMsg } from "@/lib/open-house/protocol";

const HOUSES = fixtures as FixtureHouse[];
const T0 = Date.UTC(2026, 10, 30, 20, 0, 0);

/** Minimal driver: runs the engine like the DO shell and feeds each player's frames to a mirror. */
class Game {
  s: EngineState;
  now = T0;
  mirrors = new Map<string, Mirror>();
  inbox = new Map<string, ServerMsg[]>();
  private n = 0;
  constructor() {
    this.s = createState("K7Q4XM", this.now, "a:host");
  }
  dispatch(ev: EngineEvent): void {
    const { state, effects } = reduce(this.s, ev, this.now);
    this.s = state;
    const attached = new Set(this.s.players.map((p) => p.conn).filter(Boolean) as string[]);
    const welcoming = new Set(effects.filter((e) => e.kind === "send" && e.msg.type === "welcome").map((e) => (e as { conn: string }).conn));
    const follow: EngineEvent[] = [];
    for (const e of effects) {
      if (e.kind === "send") this.deliver(e.conn, e.msg);
      else if (e.kind === "broadcast") {
        for (const c of attached) if (c !== e.except && !welcoming.has(c)) this.deliver(c, e.msg);
      } else if (e.kind === "close") follow.push({ type: "disconnect", conn: e.conn });
      else if (e.kind === "callDeal") {
        const pool = HOUSES.filter((h) => !e.req.excludeListingIds.includes(h.listing.id)).slice(0, e.req.rounds);
        const deal = DealResponse.parse({
          openHouseGameId: `ohg_${e.req.seq}`,
          listings: pool.map((h) => h.listing),
          answers: pool.map((h) => h.answer),
          reveal: pool.map((h) => ({ streetAddress: h.streetAddress, exact: h.exact })),
        });
        follow.push({ type: "dealt", seq: e.req.seq, deal, tokens: deal.listings.map(() => `tok${++this.n}`) });
      }
    }
    for (const f of follow) this.dispatch(f);
  }
  deliver(conn: string, msg: ServerMsg) {
    this.inbox.set(conn, [...(this.inbox.get(conn) ?? []), msg]);
    this.mirrors.set(conn, applyServerMsg(this.mirrors.get(conn) ?? initialMirror("K7Q4XM"), msg, this.now));
  }
  connect(conn: string, key: string, name: string) {
    this.mirrors.set(conn, initialMirror("K7Q4XM"));
    this.dispatch({ type: "connect", conn, key, name, signedIn: false, creator: key === "a:host", newId: `id_${conn}` });
  }
  send(conn: string, msg: ClientMsg) {
    this.dispatch({ type: "msg", conn, msg });
  }
  drop(conn: string) {
    this.dispatch({ type: "disconnect", conn });
  }
  advance(ms: number) {
    const until = this.now + ms;
    for (let i = 0; i < 100; i++) {
      const at = nextAlarm(this.s);
      if (at === null || at > until) break;
      this.now = Math.max(this.now, at);
      this.dispatch({ type: "alarm" });
    }
    this.now = until;
  }
  m(conn: string): Mirror {
    return this.mirrors.get(conn)!;
  }
  /** A reconnect of the SAME tab: the mirror is kept (unlike a reload), on a new connection. */
  reconnect(from: string, to: string, key: string, name: string) {
    this.mirrors.set(to, this.m(from));
    this.mirrors.delete(from);
    this.dispatch({ type: "connect", conn: to, key, name, signedIn: false, creator: key === "a:host", newId: `id_${to}` });
  }
  /** The client marks a guess sent, but the socket died before the server read it. */
  lostGuess(conn: string, n: number, value: number) {
    this.mirrors.set(conn, markGuessSent(this.m(conn), n, value));
  }
  /** The client's local guess intent + the message it sends. */
  guess(conn: string, n: number, value: number) {
    this.mirrors.set(conn, markGuessSent(this.m(conn), n, value));
    this.send(conn, { type: "guess", n, value });
  }
}

function startedGame(rounds = 3) {
  const g = new Game();
  g.connect("c1", "a:host", "Hana");
  g.connect("c2", "a:gus", "Gus");
  g.connect("c3", "a:ivy", "Ivy");
  g.send("c1", { type: "set_settings", settings: { rounds } });
  g.send("c1", { type: "start" });
  g.advance(3_000);
  return g;
}

describe("mirror ← real engine", () => {
  it("welcome: you, the roster, the host and the lobby", () => {
    const g = new Game();
    g.connect("c1", "a:host", "Hana");
    g.connect("c2", "a:gus", "Gus");
    const m = g.m("c2");
    expect(m.you).toBe("id_c2");
    expect(m.phase).toBe("lobby");
    expect(m.hostId).toBe("id_c1");
    expect(m.players.map((p) => p.name)).toEqual(["Hana", "Gus"]);
    expect(g.m("c1").players).toHaveLength(2); // the host saw Gus arrive
  });

  it("settings changes reach guests", () => {
    const g = new Game();
    g.connect("c1", "a:host", "Hana");
    g.connect("c2", "a:gus", "Gus");
    g.send("c1", { type: "set_settings", settings: { rounds: 3, timerSec: 60 } });
    expect(g.m("c2").settings).toMatchObject({ rounds: 3, timerSec: 60 });
  });

  it("start → countdown → round 1, with every lobby player playing it", () => {
    const g = new Game();
    g.connect("c1", "a:host", "Hana");
    g.connect("c2", "a:gus", "Gus");
    g.send("c1", { type: "start" });
    expect(g.m("c2").phase).toBe("countdown");
    expect(g.m("c2").players.every((p) => p.joinedRound === 1)).toBe(true);
    g.advance(3_000);
    const r = g.m("c2").round!;
    expect(g.m("c2").phase).toBe("round");
    expect(r.n).toBe(1);
    expect(r.myGuess).toBeNull();
    expect(r.listing.roundToken).toBeTruthy();
  });

  it("a guess is only 'locked' once the server says so; others see that I locked, never the value", () => {
    const g = startedGame();
    g.guess("c2", 1, 777_000);
    // my own lock confirmed by the server's `locked`
    expect(g.m("c2").round!.myGuess).toBe(777_000);
    expect(g.m("c2").pendingGuess).toBeNull();
    // peers: who locked, never what
    expect(g.m("c1").round!.lockedIds).toEqual(["id_c2"]);
    expect(g.m("c1").round!.myGuess).toBeNull();
    expect(JSON.stringify(g.m("c1"))).not.toContain("777000");
  });

  it("a refused guess (too late) is not locked and can be retried", () => {
    const g = startedGame();
    g.advance(45_000 + 600); // past endsAt + grace: the round reveals itself
    let m = markGuessSent(g.m("c2"), 1, 500_000);
    expect(m.pendingGuess).toBeNull(); // no round open any more: intent ignored
    // simulate a guess racing the close: the server answers too_late
    m = applyServerMsg({ ...m, pendingGuess: { n: 1, value: 1 } }, { type: "error", code: "too_late", message: "Time is up" }, g.now);
    expect(m.pendingGuess).toBeNull();
    expect(m.lastError?.code).toBe("too_late");
  });

  it("server-authoritative reveal: no answer anywhere in the client state before the reveal; scores come from the server", () => {
    const g = startedGame();
    const answer = HOUSES.find((h) => h.listing.id === g.s.game!.rounds[0].listing.id)!;
    g.guess("c1", 1, 600_000);
    g.guess("c2", 1, 900_000);
    for (const c of ["c1", "c2", "c3"]) {
      const json = JSON.stringify(g.m(c));
      expect(json).not.toContain(String(answer.answer));
      expect(json).not.toContain(answer.streetAddress);
      expect(json).not.toContain(answer.listing.id);
      expect(g.m(c).reveal).toBeNull();
    }
    g.guess("c3", 1, 1_200_000); // last connected player locks → the engine reveals
    for (const c of ["c1", "c2", "c3"]) {
      const m = g.m(c);
      expect(m.phase).toBe("reveal");
      expect(m.reveal!.actualPrice).toBe(answer.answer);
      expect(m.reveal!.streetAddress).toBe(answer.streetAddress);
      expect(m.reveal!.results.map((r) => r.guess).sort()).toEqual([1_200_000, 600_000, 900_000].sort());
      expect(m.standings).toEqual(m.reveal!.standings);
      // the house is still on screen under the reveal
      expect(m.revealedListing?.city).toBe(answer.listing.city);
    }
  });

  it("reconnect mid-round: the welcome snapshot restores the round and MY locked guess", () => {
    const g = startedGame();
    g.guess("c2", 1, 432_000);
    g.drop("c2");
    expect(g.m("c1").players.find((p) => p.id === "id_c2")!.connected).toBe(false);
    // a reload: a brand-new mirror, same player key
    g.connect("c2b", "a:gus", "Gus");
    const m = g.m("c2b");
    expect(m.you).toBe("id_c2");
    expect(m.phase).toBe("round");
    expect(m.round!.n).toBe(1);
    expect(m.round!.myGuess).toBe(432_000);
    expect(m.round!.lockedIds).toContain("id_c2");
    expect(g.m("c1").players.find((p) => p.id === "id_c2")!.connected).toBe(true);
  });

  it("reconnect during a reveal shows that reveal; then the next round, final and a rematch", () => {
    const g = startedGame(2);
    for (const c of ["c1", "c2", "c3"]) g.guess(c, 1, 500_000);
    g.connect("c3b", "a:ivy", "Ivy"); // replaces Ivy's socket during the reveal
    expect(g.m("c3b").phase).toBe("reveal");
    expect(g.m("c3b").reveal!.n).toBe(1);
    g.send("c1", { type: "next" });
    expect(g.m("c3b").round!.n).toBe(2);
    for (const c of ["c1", "c2", "c3b"]) g.guess(c, 2, 700_000);
    g.send("c1", { type: "next" });
    const fin = g.m("c2");
    expect(fin.phase).toBe("final");
    expect(fin.final!.rounds).toHaveLength(2);
    expect(fin.round).toBeNull();
    g.send("c1", { type: "rematch" });
    expect(g.m("c2").phase).toBe("lobby");
    expect(g.m("c2").final).toBeNull();
    expect(g.m("c2").players.every((p) => p.joinedRound === null)).toBe(true);
  });

  it("host migration and emotes", () => {
    const g = new Game();
    g.connect("c1", "a:host", "Hana");
    g.connect("c2", "a:gus", "Gus");
    g.send("c2", { type: "emote", emote: "clap" });
    expect(g.m("c1").emotes.map((e) => e.emote)).toEqual(["clap"]);
    expect(pruneEmotes(g.m("c1"), g.now + 10_000).emotes).toEqual([]);
    g.send("c1", { type: "make_host", playerId: "id_c2" });
    expect(g.m("c2").hostId).toBe("id_c2");
    expect(g.m("c1").players.find((p) => p.id === "id_c2")!.isHost).toBe(true);
  });

  it("PR #21 BLOCKER: a guess lost in a dying socket survives the reconnect's welcome and is resent once", () => {
    const g = startedGame();
    g.lostGuess("c2", 1, 610_000);
    expect(g.m("c2").pendingGuess).toEqual({ n: 1, value: 610_000 });
    g.drop("c2");
    g.advance(2_000);
    g.reconnect("c2", "c2b", "a:gus", "Gus");
    const m = g.m("c2b");
    expect(m.welcomes).toBe(2);
    expect(m.round!.myGuess).toBeNull(); // the server never got it
    expect(m.pendingGuess).toEqual({ n: 1, value: 610_000 }); // still "Locking in…"
    expect(guessToResend(m)).toEqual({ n: 1, value: 610_000 });
    // the hook sends it again; the server locks it
    g.send("c2b", { type: "guess", n: 1, value: 610_000 });
    expect(g.m("c2b").round!.myGuess).toBe(610_000);
    expect(g.m("c2b").pendingGuess).toBeNull();
    expect(guessToResend(g.m("c2b"))).toBeNull();
    expect(g.m("c1").round!.lockedIds).toContain("id_c2");
  });

  it("the guess DID land (only the `locked` was lost): the welcome confirms it, nothing to resend", () => {
    const g = startedGame();
    g.lostGuess("c2", 1, 610_000);
    g.send("c2", { type: "guess", n: 1, value: 610_000 });
    // pretend the `locked` frame never arrived: put the pending guess back
    g.mirrors.set("c2", { ...g.m("c2"), pendingGuess: { n: 1, value: 610_000 }, round: { ...g.m("c2").round!, myGuess: null } });
    g.drop("c2");
    g.reconnect("c2", "c2b", "a:gus", "Gus");
    expect(g.m("c2b").round!.myGuess).toBe(610_000);
    expect(g.m("c2b").pendingGuess).toBeNull();
    expect(guessToResend(g.m("c2b"))).toBeNull();
  });

  it("back after the round closed: the pending guess is cleared, not resent", () => {
    const g = startedGame();
    g.lostGuess("c2", 1, 610_000);
    g.drop("c2");
    g.advance(45_000 + GUESS_GRACE_MS + 100); // the timer reveals round 1
    g.reconnect("c2", "c2b", "a:gus", "Gus");
    expect(g.m("c2b").phase).toBe("reveal");
    expect(g.m("c2b").pendingGuess).toBeNull();
    expect(guessToResend(g.m("c2b"))).toBeNull();
  });

  it("a snapshot past endsAt + the guess grace clears the pending guess (by the server's clock)", () => {
    const g = startedGame();
    g.lostGuess("c2", 1, 610_000);
    const m = g.m("c2");
    const endsAt = m.round!.endsAt!;
    const snap = (serverNow: number): ServerMsg => ({
      type: "snapshot",
      phase: "round",
      code: "K7Q4XM",
      settings: m.settings,
      players: m.players,
      hostId: m.hostId,
      standings: [],
      serverNow,
      round: { n: 1, total: 3, listing: m.round!.listing, endsAt, lockedIds: [], myGuess: null },
    });
    expect(applyServerMsg(m, snap(endsAt + GUESS_GRACE_MS), g.now).pendingGuess).toEqual({ n: 1, value: 610_000 });
    expect(applyServerMsg(m, snap(endsAt + GUESS_GRACE_MS + 1), g.now).pendingGuess).toBeNull();
    // a different round: cleared too
    const other = snap(endsAt - 1_000) as Extract<ServerMsg, { type: "snapshot" }>;
    expect(applyServerMsg(m, { ...other, round: { ...other.round!, n: 2 } }, g.now).pendingGuess).toBeNull();
  });
});
