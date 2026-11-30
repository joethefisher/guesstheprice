// @vitest-environment jsdom
/**
 * useOpenHouse end to end over a fake socket (PR #21 review, BLOCKER 1 and MAJOR 3): a guess sent
 * into a socket that dies is resent after the reconnect's welcome; a guess left unanswered probes
 * the socket and a half-open one is replaced; `online` / tab visible probe it too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { GUESS_ACK_MS, useOpenHouse } from "@/lib/open-house/useOpenHouse";
import { BACKOFF_MAX_MS, PROBE_TIMEOUT_MS, type WsLike } from "@/lib/open-house/client/connection";
import { DEFAULT_SETTINGS, HEARTBEAT, type PublicPlayer, type ServerMsg } from "@/lib/open-house/protocol";

class FakeWs implements WsLike {
  static all: FakeWs[] = [];
  readyState = 0;
  sent: string[] = [];
  closedWith: { code?: number } | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeWs.all.push(this);
  }
  send(d: string) {
    this.sent.push(d);
  }
  close(code?: number) {
    this.closedWith = { code };
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  recv(msg: ServerMsg) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }
  json(): Record<string, unknown>[] {
    return this.sent.filter((s) => s !== HEARTBEAT).map((s) => JSON.parse(s));
  }
  guesses() {
    return this.json().filter((m) => m.type === "guess");
  }
  pings() {
    return this.json().filter((m) => m.type === "ping");
  }
}

const player = (id: string, name: string): PublicPlayer => ({ id, name, team: null, isHost: id === "p1", connected: true, joinedRound: 1, signedIn: false, left: false });
const players = [player("p1", "Hana"), player("p2", "Gus")];
const ROUND_ENDS = 1_000_000 + 45_000;

function welcome(myGuess: number | null = null, lockedIds: string[] = []): ServerMsg {
  const serverNow = Date.now();
  return {
    type: "welcome",
    v: 1,
    you: "p2",
    serverNow,
    snapshot: {
      type: "snapshot",
      phase: "round",
      code: "K7Q4XM",
      settings: DEFAULT_SETTINGS,
      players,
      hostId: "p1",
      standings: [],
      serverNow,
      round: {
        n: 1,
        total: 3,
        endsAt: ROUND_ENDS,
        lockedIds,
        myGuess,
        listing: {
          roundToken: "tok",
          neighborhood: null,
          city: "Austin",
          state: "TX",
          beds: 3,
          baths: 2,
          sqft: 1800,
          lotSqft: null,
          yearBuilt: 1990,
          yearSold: null,
          homeType: null,
          photos: [],
          map: null,
        },
      },
    },
  };
}

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
};
const last = () => FakeWs.all[FakeWs.all.length - 1];

// Stable across renders: the hook reconnects when createSocket changes.
const createSocket = (u: string) => new FakeWs(u);

async function joined() {
  const fetchTicket = vi.fn(async () => ({ token: `t${FakeWs.all.length + 1}`, wsUrl: "ws://live.test/parties/open-house/K7Q4XM", expiresAt: Date.now() + 600_000 }));
  const hook = renderHook(() => useOpenHouse({ code: "K7Q4XM", fetchTicket, enabled: true, createSocket }));
  await flush();
  const ws = last();
  await act(async () => {
    ws.open();
    ws.recv(welcome());
  });
  return { hook, fetchTicket, ws };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  FakeWs.all = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useOpenHouse: a guess survives a dying socket", () => {
  it("BLOCKER 1: the socket dies right after Lock it in; the reconnect's welcome (no guess on the server) resends it once", async () => {
    const { hook, ws } = await joined();
    let ok = false;
    act(() => {
      ok = hook.result.current.actions.guess(1, 610_000);
    });
    expect(ok).toBe(true);
    expect(ws.guesses()).toEqual([{ type: "guess", n: 1, value: 610_000 }]);
    expect(hook.result.current.state.pendingGuess).toEqual({ n: 1, value: 610_000 });

    // the socket dies before the server read the guess
    act(() => ws.serverClose(1006));
    expect(hook.result.current.status.kind).toBe("waiting");
    await advance(BACKOFF_MAX_MS);
    const ws2 = last();
    expect(ws2).not.toBe(ws);
    await act(async () => {
      ws2.open();
      ws2.recv(welcome(null));
    });
    expect(ws2.guesses()).toEqual([{ type: "guess", n: 1, value: 610_000 }]);
    expect(hook.result.current.state.pendingGuess).toEqual({ n: 1, value: 610_000 }); // still "Locking in…"

    // the server locks it
    act(() => ws2.recv({ type: "locked", playerId: "p2", n: 1 }));
    expect(hook.result.current.state.round!.myGuess).toBe(610_000);
    expect(hook.result.current.state.pendingGuess).toBeNull();
    // nothing more is sent on later renders
    await advance(1_000);
    expect(ws2.guesses()).toHaveLength(1);
  });

  it("the server already has the guess: the welcome confirms it and nothing is resent", async () => {
    const { hook, ws } = await joined();
    act(() => {
      hook.result.current.actions.guess(1, 610_000);
    });
    act(() => ws.serverClose(1006));
    await advance(BACKOFF_MAX_MS);
    const ws2 = last();
    await act(async () => {
      ws2.open();
      ws2.recv(welcome(610_000, ["p2"]));
    });
    expect(ws2.guesses()).toEqual([]);
    expect(hook.result.current.state.round!.myGuess).toBe(610_000);
    expect(hook.result.current.state.pendingGuess).toBeNull();
  });
});

describe("useOpenHouse: half-open sockets", () => {
  it(`MAJOR 3: a guess unanswered for ${GUESS_ACK_MS / 1000} s probes the socket; no pong → reconnect, and the welcome resends the guess`, async () => {
    const { hook, ws } = await joined();
    await advance(3_500); // the welcome's two clock pings are out of the way
    const before = ws.pings().length;
    act(() => {
      hook.result.current.actions.guess(1, 610_000);
    });
    // the socket is half-open: nothing comes back
    await advance(GUESS_ACK_MS - 1);
    expect(ws.pings()).toHaveLength(before);
    await advance(1);
    expect(ws.pings()).toHaveLength(before + 1); // the probe
    await advance(PROBE_TIMEOUT_MS);
    expect(ws.closedWith).not.toBeNull();
    const ws2 = last();
    expect(ws2).not.toBe(ws);
    await act(async () => {
      ws2.open();
      ws2.recv(welcome(null));
    });
    expect(ws2.guesses()).toEqual([{ type: "guess", n: 1, value: 610_000 }]);
    // detected and resent within GUESS_ACK_MS + PROBE_TIMEOUT_MS of the click
    expect(Date.now() - 1_000_000 - 3_500).toBeLessThanOrEqual(GUESS_ACK_MS + PROBE_TIMEOUT_MS + 100);
    act(() => ws2.recv({ type: "locked", playerId: "p2", n: 1 }));
    expect(hook.result.current.state.round!.myGuess).toBe(610_000);
  });

  it("a guess locked in time doesn't probe", async () => {
    const { hook, ws } = await joined();
    await advance(3_500);
    const before = ws.pings().length;
    act(() => {
      hook.result.current.actions.guess(1, 610_000);
    });
    act(() => ws.recv({ type: "locked", playerId: "p2", n: 1 }));
    await advance(GUESS_ACK_MS + PROBE_TIMEOUT_MS);
    expect(ws.pings()).toHaveLength(before);
    expect(ws.closedWith).toBeNull();
  });

  it("`online` and tab-visible probe the socket: a pong keeps it, silence replaces it", async () => {
    const { ws } = await joined();
    await advance(3_500);
    const before = ws.pings().length;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(ws.pings()).toHaveLength(before + 1);
    const ping = ws.pings().at(-1)!;
    act(() => ws.recv({ type: "pong", t: ping.t as number, serverNow: Date.now() }));
    await advance(PROBE_TIMEOUT_MS + 100);
    expect(ws.closedWith).toBeNull();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(ws.pings()).toHaveLength(before + 2);
    await advance(PROBE_TIMEOUT_MS);
    expect(ws.closedWith).not.toBeNull();
    expect(last()).not.toBe(ws);
  });
});
