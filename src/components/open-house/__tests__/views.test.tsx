// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { initialMirror, type Mirror, type MirrorRound } from "@/lib/open-house/client/mirror";
import type { FinalMsg, PublicPlayer, RevealMsg, RoundListing } from "@/lib/open-house/protocol";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

vi.mock("framer-motion", async () => {
  const React = await import("react");
  // forwardRef: the reveal dialog takes a ref (focus moves into it).
  const strip = (Tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { initial, animate, exit, transition, ...rest } = props;
      return React.createElement(Tag, { ...rest, ref });
    });
  return {
    motion: new Proxy({} as Record<string, unknown>, { get: (_t, tag: string) => strip(tag) }),
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { Lobby } from "@/components/open-house/Lobby";
import { RoundView } from "@/components/open-house/RoundView";
import { RevealView } from "@/components/open-house/RevealView";
import { FinalView } from "@/components/open-house/FinalView";
import { Inert } from "@/components/open-house/parts";
import { timeAnnouncement } from "@/components/open-house/RoundView";

const P = (id: string, name: string, extra: Partial<PublicPlayer> = {}): PublicPlayer => ({
  id,
  name,
  team: null,
  isHost: false,
  connected: true,
  joinedRound: null,
  signedIn: false,
  left: false,
  ...extra,
});
const ana = P("a", "Ana", { isHost: true });
const bo = P("b", "Bo");
const lobbyState = (over: Partial<Mirror> = {}): Mirror => ({ ...initialMirror("K7Q4XM"), phase: "lobby", players: [ana, bo], hostId: "a", you: "a", ...over });
const lobbyActions = () => ({ setSettings: vi.fn(() => true), start: vi.fn(() => true), kick: vi.fn(() => true), makeHost: vi.fn(() => true) });

describe("Lobby", () => {
  it("host: invite code + link, editable settings, Start once two are connected", () => {
    const actions = lobbyActions();
    render(<Lobby state={lobbyState()} code="K7Q4XM" joinUrl="https://guesstheprice.ai/join/K7Q4XM" isHost actions={actions} onExit={() => {}} />);
    expect(screen.getByTestId("invite-code")).toHaveTextContent("K7Q4XM");
    expect(screen.getByTestId("invite-link")).toHaveTextContent("guesstheprice.ai/join/K7Q4XM");
    expect(screen.getByTestId("player-count")).toHaveTextContent("2/12");
    expect(screen.getByRole("button", { name: "More houses" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("start-game"));
    expect(actions.start).toHaveBeenCalled();
    // UI copy never says "room"
    expect(document.body.textContent!.toLowerCase()).not.toContain("room");
  });

  it("host alone can't start", () => {
    render(<Lobby state={lobbyState({ players: [ana] })} code="K7Q4XM" joinUrl="x" isHost actions={lobbyActions()} onExit={() => {}} />);
    expect(screen.getByTestId("start-game")).toBeDisabled();
    expect(screen.getByText("Waiting for at least one more player")).toBeInTheDocument();
  });

  it("guest: read-only settings, no Start, waits for the host by name", () => {
    render(<Lobby state={lobbyState({ you: "b" })} code="K7Q4XM" joinUrl="x" isHost={false} actions={lobbyActions()} onExit={() => {}} />);
    expect(screen.queryByRole("button", { name: "More houses" })).toBeNull();
    expect(screen.queryByTestId("start-game")).toBeNull();
    expect(screen.getByTestId("waiting-for-host")).toHaveTextContent("Waiting for Ana to start the game.");
    expect(screen.queryByRole("button", { name: /Manage/ })).toBeNull();
  });

  it("host edits are debounced into one set_settings", () => {
    vi.useFakeTimers();
    const actions = lobbyActions();
    render(<Lobby state={lobbyState()} code="K7Q4XM" joinUrl="x" isHost actions={actions} onExit={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "More houses" }));
    fireEvent.click(screen.getByRole("button", { name: "More houses" }));
    fireEvent.click(screen.getByRole("switch", { name: "Emotes" }));
    expect(screen.getByTestId("settings-summary")).toHaveTextContent("7 houses · 45 s to guess · emotes off");
    expect(actions.setSettings).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(400));
    expect(actions.setSettings).toHaveBeenCalledTimes(1);
    expect(actions.setSettings).toHaveBeenCalledWith({ rounds: 7, emotes: false });
  });

  it("host can remove or promote another player", () => {
    const actions = lobbyActions();
    render(<Lobby state={lobbyState()} code="K7Q4XM" joinUrl="x" isHost actions={actions} onExit={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Manage Bo" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from game" }));
    expect(actions.kick).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByRole("button", { name: "Manage Bo" }));
    fireEvent.click(screen.getByRole("button", { name: "Make host" }));
    expect(actions.makeHost).toHaveBeenCalledWith("b");
  });
});

const listing: RoundListing = {
  roundToken: "tok1",
  neighborhood: "Hyde Park",
  city: "Austin",
  state: "TX",
  beds: 3,
  baths: 2,
  sqft: 1800,
  lotSqft: null,
  yearBuilt: 1952,
  yearSold: null,
  homeType: null,
  photos: [{ url: "https://photos.example/1.jpg", caption: null, thumbnailUrl: null }],
  map: null,
};
const round = (over: Partial<MirrorRound> = {}): MirrorRound => ({ n: 2, total: 5, listing, endsAt: null, lockedIds: [], myGuess: null, ...over });
const inGame = [P("a", "Ana", { isHost: true, joinedRound: 1 }), P("b", "Bo", { joinedRound: 1 }), P("c", "Cy", { joinedRound: 1 })];

describe("RoundView", () => {
  it("shows the house, who locked (not what), and locks a typed guess", () => {
    const onLock = vi.fn();
    render(<RoundView round={round({ lockedIds: ["a"] })} players={inGame} you="b" offset={0} isHost={false} pending={false} onLock={onLock} onRevealNow={() => {}} onExit={() => {}} />);
    expect(screen.getByText("Hyde Park, Austin, TX")).toBeInTheDocument();
    expect(screen.getByTestId("lock-count")).toHaveTextContent("1 of 3 locked in");
    expect(screen.getByTestId("lock-in")).toBeDisabled(); // nothing chosen yet
    fireEvent.click(screen.getByRole("tab", { name: "Type a number" }));
    fireEvent.change(screen.getByTestId("guess-input"), { target: { value: "$615,000" } });
    fireEvent.click(screen.getByTestId("lock-in"));
    expect(onLock).toHaveBeenCalledWith(615_000);
    expect(screen.queryByTestId("reveal-now")).toBeNull(); // not the host
  });

  it("after the server confirms: my guess, no controls", () => {
    render(<RoundView round={round({ lockedIds: ["b"], myGuess: 615_000 })} players={inGame} you="b" offset={0} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />);
    expect(screen.getByTestId("locked-guess")).toHaveTextContent("$615,000");
    expect(screen.queryByTestId("lock-in")).toBeNull();
  });

  it("timer from the server deadline; untimed rounds give the host Reveal now", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const { unmount } = render(<RoundView round={round({ endsAt: 130_000 })} players={inGame} you="b" offset={0} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />);
    expect(screen.getByTestId("round-timer")).toHaveTextContent("30");
    unmount();
    const onRevealNow = vi.fn();
    render(<RoundView round={round()} players={inGame} you="a" offset={0} isHost pending={false} onLock={() => {}} onRevealNow={onRevealNow} onExit={() => {}} />);
    expect(screen.queryByTestId("round-timer")).toBeNull();
    fireEvent.click(screen.getByTestId("reveal-now"));
    expect(onRevealNow).toHaveBeenCalled();
  });

  it("PR #21 a11y: the clock isn't a chatty role=timer; a live region speaks once at 10 s and once at time's up", () => {
    expect([null, 45, 11].map(timeAnnouncement)).toEqual(["", "", ""]);
    expect([10, 7, 1].map(timeAnnouncement)).toEqual(["10 seconds left", "10 seconds left", "10 seconds left"]);
    expect(timeAnnouncement(0)).toBe("Time's up");
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    render(<RoundView round={round({ endsAt: 115_000 })} players={inGame} you="b" offset={0} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />);
    expect(screen.queryByRole("timer")).toBeNull();
    const live = screen.getByTestId("time-announcer");
    expect(live).toHaveAttribute("aria-live", "assertive");
    expect(live).toHaveTextContent(/^$/);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(live).toHaveTextContent("10 seconds left");
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(live).toHaveTextContent("10 seconds left"); // unchanged: not re-announced every second
    act(() => {
      vi.advanceTimersByTime(6_500);
    });
    expect(live).toHaveTextContent("Time's up");
    expect(screen.getByTestId("lock-in")).toHaveTextContent("Time's up");
  });

  it("PR #21: on a phone, the lock strip and Lock it in live in the fixed bottom bar (static on desktop)", () => {
    render(<RoundView round={round({ endsAt: Date.now() + 30_000 })} players={inGame} you="b" offset={0} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />);
    const bar = screen.getByTestId("round-actions");
    expect(bar.className).toMatch(/(^| )fixed( |$)/);
    expect(bar.className).toContain("md:static");
    expect(bar.className).toContain("pb-safe-plus");
    expect(within(bar).getByTestId("lock-in")).toBeInTheDocument();
    expect(within(bar).getByTestId("lock-strip")).toBeInTheDocument();
  });

  it("a late joiner watches this round", () => {
    const late = [...inGame, P("d", "Dee", { joinedRound: 3 })];
    render(<RoundView round={round()} players={late} you="d" offset={0} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />);
    expect(screen.getByTestId("late-join")).toBeInTheDocument();
    expect(screen.queryByTestId("lock-in")).toBeNull();
  });
});

const reveal: RevealMsg = {
  type: "reveal",
  n: 2,
  listingId: "L2",
  actualPrice: 600_000,
  streetAddress: "12 Elm St",
  exact: null,
  results: [
    { playerId: "a", guess: 640_000, score: 94, tier: "nailed", errorPct: 0.067 },
    { playerId: "b", guess: 450_000, score: 70, tier: "ballpark", errorPct: 0.25 },
    { playerId: "c", guess: null, score: 0, tier: null, errorPct: null },
  ],
  standings: [
    { playerId: "a", total: 180, rank: 1, roundScores: [86, 94] },
    { playerId: "b", total: 150, rank: 2, roundScores: [80, 70] },
    { playerId: "c", total: 60, rank: 3, roundScores: [60, 0] },
  ],
  nextAt: 0,
};

describe("RevealView", () => {
  it("everyone's result from the server, the price, the closest, and Next for the host only", () => {
    vi.useFakeTimers();
    vi.setSystemTime(reveal.nextAt - 9_000);
    const r = { ...reveal };
    const onNext = vi.fn();
    const { rerender } = render(<RevealView reveal={r} listing={listing} total={5} players={inGame} you="b" offset={0} isHost onNext={onNext} />);
    expect(screen.getByTestId("reveal")).toHaveAttribute("data-stage", "round");
    expect(screen.getByTestId("actual-price")).toHaveAttribute("data-value", "600000");
    expect(screen.getByText("12 Elm St")).toBeInTheDocument();
    expect(screen.getByTestId("round-winner")).toHaveTextContent("Ana was closest");
    const rows = screen.getAllByTestId("result-row");
    expect(rows.map((x) => x.getAttribute("data-name"))).toEqual(["Ana", "Bo", "Cy"]);
    expect(within(rows[2]).getByText("No guess")).toBeInTheDocument();
    expect(screen.getAllByTestId("axis-label")).toHaveLength(2); // no-guess isn't on the axis
    fireEvent.click(screen.getByTestId("next"));
    expect(onNext).toHaveBeenCalled();
    rerender(<RevealView reveal={r} listing={listing} total={5} players={inGame} you="b" offset={0} isHost={false} onNext={onNext} />);
    expect(screen.queryByTestId("next")).toBeNull();
  });

  it("PR #21 a11y: a labelled modal dialog that takes focus when it opens", () => {
    vi.useFakeTimers();
    vi.setSystemTime(reveal.nextAt - 9_000);
    render(<RevealView reveal={reveal} listing={listing} total={5} players={inGame} you="b" offset={0} isHost={false} onNext={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "House 2 of 5: the reveal" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toBe(screen.getByTestId("reveal"));
    expect(document.activeElement).toBe(dialog);
  });

  it("PR #21 a11y: the round behind the reveal is inert (not just aria-hidden)", () => {
    render(
      <Inert>
        <button type="button">Lock it in</button>
      </Inert>,
    );
    const bg = screen.getByTestId("inert-background");
    expect(bg).toHaveAttribute("inert");
    expect(bg).not.toHaveAttribute("aria-hidden");
  });

  it("switches to the standings for the last seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(reveal.nextAt - 3_000);
    render(<RevealView reveal={reveal} listing={listing} total={5} players={inGame} you="b" offset={0} isHost={false} onNext={() => {}} />);
    expect(screen.getByTestId("reveal")).toHaveAttribute("data-stage", "standings");
    const rows = screen.getAllByTestId("standing-row");
    expect(rows.map((x) => [x.getAttribute("data-name"), x.getAttribute("data-total")])).toEqual([
      ["Ana", "180"],
      ["Bo", "150"],
      ["Cy", "60"],
    ]);
  });
});

describe("FinalView", () => {
  const final: FinalMsg = {
    type: "final",
    standings: reveal.standings,
    rounds: [
      { n: 1, listingId: "L1", actualPrice: 410_000, photoUrl: null, results: [] },
      { n: 2, listingId: "L2", actualPrice: 600_000, photoUrl: null, results: [] },
    ],
    openHouseGameId: "g",
  };

  it("podium, breakdown, Play again for the host, a sign-up nudge for guests", () => {
    const onRematch = vi.fn();
    render(<FinalView final={final} players={inGame} you="a" isHost hostName="Ana" signedIn={false} onRematch={onRematch} onLeave={() => {}} />);
    expect(screen.getByTestId("final-winner")).toHaveTextContent("You win");
    expect(screen.getAllByTestId("podium-place").map((x) => x.getAttribute("data-rank"))).toEqual(["2", "1", "3"]);
    expect(within(screen.getByTestId("breakdown")).getAllByRole("row")).toHaveLength(4);
    expect(screen.getByText("Create an account")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("rematch"));
    expect(onRematch).toHaveBeenCalled();
  });

  it("a guest waits for the host; a signed-in player sees it saved", () => {
    render(<FinalView final={final} players={inGame} you="b" isHost={false} hostName="Ana" signedIn onRematch={() => {}} onLeave={() => {}} />);
    expect(screen.getByTestId("final-winner")).toHaveTextContent("Ana wins");
    expect(screen.queryByTestId("rematch")).toBeNull();
    expect(screen.getByTestId("waiting-rematch")).toHaveTextContent("Ana can start another game.");
    expect(screen.getByText("Saved to your profile.")).toBeInTheDocument();
  });
});
