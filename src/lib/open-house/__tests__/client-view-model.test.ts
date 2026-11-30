import { describe, expect, it } from "vitest";
import { initialMirror, type Mirror } from "@/lib/open-house/client/mirror";
import {
  STANDINGS_LAST_MS,
  closestHeadline,
  finalHeadline,
  finalSummary,
  formatClock,
  initials,
  isReconnecting,
  labelSpan,
  lobbyInfo,
  lockProgress,
  priceAxis,
  resultRows,
  revealStage,
  screenOf,
  secondsLeft,
  standingRows,
} from "@/lib/open-house/client/view-model";
import { fmtShort, parsePrice, settingsSummary, stepTimer } from "@/lib/open-house/client/format";
import type { FinalMsg, PublicPlayer, RevealMsg, RoundListing } from "@/lib/open-house/protocol";

const P = (id: string, name: string, extra: Partial<PublicPlayer> = {}): PublicPlayer => ({
  id,
  name,
  team: null,
  isHost: false,
  connected: true,
  joinedRound: 1,
  signedIn: false,
  left: false,
  ...extra,
});
const players = [P("a", "Ana", { isHost: true }), P("b", "Bo"), P("c", "Cy Twain")];
const listing: RoundListing = {
  roundToken: "t1",
  neighborhood: null,
  city: "Austin",
  state: "TX",
  beds: 3,
  baths: 2,
  sqft: 1500,
  lotSqft: null,
  yearBuilt: 1990,
  yearSold: null,
  homeType: null,
  photos: [],
  map: null,
};
const reveal = (results: RevealMsg["results"], actualPrice = 500_000): RevealMsg => ({
  type: "reveal",
  n: 1,
  listingId: "L1",
  actualPrice,
  streetAddress: "1 Main St",
  exact: null,
  results,
  standings: [],
  nextAt: 10_000,
});
const mirror = (over: Partial<Mirror>): Mirror => ({ ...initialMirror("K7Q4XM"), players, hostId: "a", you: "b", ...over });

describe("screenOf", () => {
  it("maps the server phase to a screen, and an ended connection wins", () => {
    expect(screenOf(mirror({ phase: null }), { kind: "connecting", attempt: 1 })).toEqual({ kind: "joining" });
    expect(screenOf(mirror({ phase: "lobby" }), { kind: "open" })).toEqual({ kind: "lobby" });
    expect(screenOf(mirror({ phase: "countdown" }), { kind: "open" })).toEqual({ kind: "countdown" });
    expect(screenOf(mirror({ phase: "round", round: null }), { kind: "open" })).toEqual({ kind: "joining" });
    expect(screenOf(mirror({ phase: "round", round: { n: 1, total: 3, listing, endsAt: null, lockedIds: [], myGuess: null } }), { kind: "open" })).toEqual({ kind: "round" });
    expect(screenOf(mirror({ phase: "reveal", reveal: reveal([]) }), { kind: "open" })).toEqual({ kind: "reveal" });
    expect(screenOf(mirror({ phase: "lobby" }), { kind: "ended", reason: "kicked" })).toEqual({ kind: "ended", reason: "kicked" });
  });

  it("reconnecting only after the socket had been open", () => {
    expect(isReconnecting({ kind: "waiting", attempt: 1, retryAt: 0 }, false)).toBe(false);
    expect(isReconnecting({ kind: "waiting", attempt: 1, retryAt: 0 }, true)).toBe(true);
    expect(isReconnecting({ kind: "connecting", attempt: 2 }, true)).toBe(true);
    expect(isReconnecting({ kind: "open" }, true)).toBe(false);
  });
});

describe("lobby + round", () => {
  it("start needs two connected players", () => {
    expect(lobbyInfo(mirror({ players: [players[0]] })).canStart).toBe(false);
    expect(lobbyInfo(mirror({ players: [players[0], P("b", "Bo", { connected: false })] })).canStart).toBe(false);
    expect(lobbyInfo(mirror({})).canStart).toBe(true);
    expect(lobbyInfo(mirror({})).count).toBe(3);
  });

  it("lock progress counts active players only, and late joiners don't play", () => {
    const late = P("d", "Dee", { joinedRound: 2 });
    const m = mirror({ players: [...players, late], you: "d", round: { n: 1, total: 3, listing, endsAt: null, lockedIds: ["a"], myGuess: null } });
    expect(lockProgress(m)).toMatchObject({ locked: 1, total: 3, iLocked: false, iPlay: false });
    expect(lockProgress(m).waitingOn.map((p) => p.id)).toEqual(["b", "c"]);
    expect(lockProgress({ ...m, you: "a" }).iLocked).toBe(true);
  });

  it("countdown from the server deadline and the clock offset", () => {
    expect(secondsLeft(null, 0, 0)).toBeNull();
    expect(secondsLeft(10_000, 0, 0)).toBe(10);
    expect(secondsLeft(10_000, 2_000, 0)).toBe(8); // server ahead by 2 s
    expect(secondsLeft(10_000, 0, 12_000)).toBe(0);
    expect(formatClock(45)).toBe("45");
    expect(formatClock(125)).toBe("2:05");
  });

  it("helpers", () => {
    expect(initials("Cy Twain")).toBe("CT");
    expect(initials("ana")).toBe("A");
    expect(parsePrice("$1,250,000")).toBe(1_250_000);
    expect(parsePrice("abc")).toBeNull();
    expect(parsePrice("0")).toBeNull();
    expect(fmtShort(1_250_000)).toBe("$1.25M");
    expect(fmtShort(12_400_000)).toBe("$12.4M");
    expect(fmtShort(740_000)).toBe("$740K");
    expect(stepTimer(45, 1)).toBe(50);
    expect(stepTimer(60, 1)).toBe(75);
    expect(stepTimer(75, -1)).toBe(60);
    expect(stepTimer(10, -1)).toBe(10);
    expect(stepTimer(300, 1)).toBe(300);
    expect(settingsSummary({ mode: "solo", rounds: 1, timerSec: null, emotes: false })).toBe("1 house · no timer · emotes off");
  });
});

describe("reveal", () => {
  const results: RevealMsg["results"] = [
    { playerId: "a", guess: 450_000, score: 90, tier: "solid", errorPct: 0.1 },
    { playerId: "b", guess: 520_000, score: 96, tier: "nailed", errorPct: 0.04 },
    { playerId: "c", guess: null, score: 0, tier: null, errorPct: null },
  ];

  it("rows: best first, no-guess last, winner(s) flagged, me marked", () => {
    const rows = resultRows(reveal(results), players, "a");
    expect(rows.map((r) => r.playerId)).toEqual(["b", "a", "c"]);
    expect(rows.filter((r) => r.winner).map((r) => r.playerId)).toEqual(["b"]);
    expect(rows.find((r) => r.isMe)!.playerId).toBe("a");
    expect(closestHeadline(rows.filter((r) => r.winner))).toBe("Bo was closest");
    const tie = resultRows(reveal(results.map((r) => (r.playerId === "a" ? { ...r, score: 96, errorPct: 0.04 } : r))), players, "a");
    expect(closestHeadline(tie.filter((r) => r.winner))).toBe("You and Bo tied for closest");
    expect(closestHeadline([])).toBe("Nobody scored this house");
  });

  it("price axis: every guess and the price on one scale, inside 0..1, no-guess left out", () => {
    const ax = priceAxis(reveal(results), players, "a");
    expect(ax.marks.map((m) => m.playerId)).toEqual(["a", "b"]); // sorted by value
    for (const m of ax.marks) {
      expect(m.pos).toBeGreaterThan(0);
      expect(m.pos).toBeLessThan(1);
    }
    expect(ax.actualPos).toBeGreaterThan(ax.marks[0].pos);
    expect(ax.actualPos).toBeLessThan(ax.marks[1].pos);
    expect(ax.marks[0].name).toBe("You");
  });

  it("price axis: labels that would overlap go to another lane; far apart ones share a lane", () => {
    const close: RevealMsg["results"] = [
      { playerId: "a", guess: 500_000, score: 99, tier: "expert", errorPct: 0 },
      { playerId: "b", guess: 505_000, score: 99, tier: "expert", errorPct: 0.01 },
      { playerId: "c", guess: 2_000_000, score: 0, tier: "yikes", errorPct: 3 },
    ];
    const ax = priceAxis(reveal(close), players, null, 400);
    expect(ax.marks.map((m) => m.lane)).toEqual([0, 1, 0]);
    expect(ax.lanes).toBe(2);
    const wide = priceAxis(reveal(close), players, null, 4000);
    expect(wide.lanes).toBeLessThanOrEqual(2);
    expect(labelSpan(5, 100, 400)).toEqual([0, 100]); // clamped at the left edge
    expect(labelSpan(398, 100, 400)).toEqual([300, 400]); // and the right
  });

  it("stage: the round first, the standings for the last seconds", () => {
    const r = reveal(results);
    expect(revealStage(r, 0, r.nextAt - STANDINGS_LAST_MS - 1)).toBe("round");
    expect(revealStage(r, 0, r.nextAt - STANDINGS_LAST_MS + 1)).toBe("standings");
  });
});

describe("standings + final", () => {
  const standings = [
    { playerId: "b", total: 150, rank: 1, roundScores: [90, 60] },
    { playerId: "a", total: 150, rank: 1, roundScores: [80, 70] },
    { playerId: "c", total: 40, rank: 3, roundScores: [null, 40] },
  ];

  it("rows in rank order with the last round's points", () => {
    const rows = standingRows(standings, players, "c");
    expect(rows.map((r) => [r.rank, r.name, r.lastRound])).toEqual([
      [1, "Bo", 60],
      [1, "Ana", 70],
      [3, "Cy Twain", 40],
    ]);
    expect(rows[2].isMe).toBe(true);
  });

  it("final: podium, grid, shared win, nobody-scored", () => {
    const final: FinalMsg = {
      type: "final",
      standings,
      rounds: [
        { n: 1, listingId: "L1", actualPrice: 1, photoUrl: null, results: [] },
        { n: 2, listingId: "L2", actualPrice: 2, photoUrl: null, results: [] },
      ],
      openHouseGameId: "g",
    };
    const sum = finalSummary(final, players, "a");
    expect(sum.podium.map((r) => r.playerId)).toEqual(["b", "a", "c"]);
    expect(sum.grid.find((g) => g.row.playerId === "c")!.scores).toEqual([null, 40]);
    expect(finalHeadline(sum.winners)).toBe("You and Bo share the win");
    const zero = finalSummary({ ...final, standings: standings.map((s) => ({ ...s, total: 0, rank: 1 })) }, players, "a");
    expect(finalHeadline(zero.winners)).toBe("Nobody scored this time");
    const solo = finalSummary({ ...final, standings: [standings[0]] }, players, "b");
    expect(finalHeadline(solo.winners)).toBe("You win");
  });
});
