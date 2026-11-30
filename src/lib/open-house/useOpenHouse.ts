"use client";

/**
 * useOpenHouse (spec multiplayer §10): one live open house in a React tree.
 *
 * Wraps `OpenHouseConnection` (ticket per connect, reconnect, heartbeat, clock) and the pure
 * `mirror` reducer. Exposes the mirrored state, the connection status, the clock offset and
 * the player's actions. Server-authoritative: actions only SEND; state changes only when the
 * server answers (a guess becomes "locked" on the server's `locked`, never on click).
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ClientMsg, EmoteId, PublicPlayer, Settings } from "@/lib/open-house/protocol";
import {
  OpenHouseConnection,
  TicketError,
  type ConnStatus,
  type FetchTicket,
  type Ticket,
  type WsFactory,
} from "@/lib/open-house/client/connection";
import { applyServerMsg, guessToResend, initialMirror, markGuessSent, pruneEmotes, type Mirror } from "@/lib/open-house/client/mirror";

/** A guess with no `locked` (or error) this long after it was sent: probe the socket. */
export const GUESS_ACK_MS = 5_000;
import type { ServerMsg } from "@/lib/open-house/protocol";

type Action =
  | { type: "msg"; msg: ServerMsg; now: number }
  | { type: "guess_sent"; n: number; value: number }
  | { type: "prune"; now: number }
  | { type: "reset"; code: string };

function reducer(s: Mirror, a: Action): Mirror {
  switch (a.type) {
    case "msg":
      return applyServerMsg(s, a.msg, a.now);
    case "guess_sent":
      return markGuessSent(s, a.n, a.value);
    case "prune":
      return pruneEmotes(s, a.now);
    case "reset":
      return initialMirror(a.code);
  }
}

/** POST /api/open-house/{code}/ticket. `name` is required for anonymous players. */
export function httpTicketFetcher(code: string, getName: () => string | null): FetchTicket {
  return async (signal) => {
    const name = getName();
    const res = await fetch(`/api/open-house/${encodeURIComponent(code)}/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(name ? { name } : {}),
      signal,
      credentials: "same-origin",
    });
    if (!res.ok) {
      let err = "error";
      try {
        err = ((await res.json()) as { error?: string }).error ?? err;
      } catch {
        /* not json */
      }
      throw new TicketError(res.status, err);
    }
    return (await res.json()) as Ticket;
  };
}

export interface OpenHouseActions {
  setSettings(patch: Partial<Settings>): boolean;
  start(): boolean;
  /** Lock in a guess for round `n` (final; the server confirms with `locked`). */
  guess(n: number, value: number): boolean;
  revealNow(): boolean;
  next(): boolean;
  kick(playerId: string): boolean;
  makeHost(playerId: string): boolean;
  rematch(): boolean;
  rename(name: string): boolean;
  emote(emote: EmoteId): boolean;
  leave(): void;
}

export interface UseOpenHouse {
  state: Mirror;
  status: ConnStatus;
  /** True once a welcome has arrived on some socket (separates "joining" from "reconnecting"). */
  everOpen: boolean;
  /** serverNow − Date.now(), ms. */
  offset: number;
  me: PublicPlayer | null;
  isHost: boolean;
  actions: OpenHouseActions;
}

export interface UseOpenHouseOpts {
  code: string;
  fetchTicket: FetchTicket;
  /** False = don't connect yet (e.g. the name step is showing). */
  enabled: boolean;
  /** Bump to start a fresh session after one ended (new name, "play in this tab"). */
  session?: number;
  createSocket?: WsFactory;
}

export function useOpenHouse({ code, fetchTicket, enabled, session = 0, createSocket }: UseOpenHouseOpts): UseOpenHouse {
  const [state, dispatch] = useReducer(reducer, code, initialMirror);
  const [status, setStatus] = useState<ConnStatus>({ kind: "idle" });
  const [offset, setOffset] = useState(0);
  const [everOpen, setEverOpen] = useState(false);
  const connRef = useRef<OpenHouseConnection | null>(null);
  const ticketRef = useRef(fetchTicket);
  useEffect(() => {
    ticketRef.current = fetchTicket;
  }, [fetchTicket]);

  useEffect(() => {
    if (!enabled) return;
    const conn = new OpenHouseConnection({
      fetchTicket: (signal) => ticketRef.current(signal),
      onMessage: (msg) => dispatch({ type: "msg", msg, now: Date.now() }),
      onStatus: (st) => {
        setStatus(st);
        if (st.kind === "open") setEverOpen(true);
      },
      onClock: setOffset,
      createSocket,
    });
    connRef.current = conn;
    conn.start();
    // Back online / tab visible again: reconnect now if waiting, else probe the socket (a phone
    // that switched networks or slept keeps a half-open socket that looks open).
    const wake = () => conn.probe();
    const onVisible = () => {
      if (document.visibilityState === "visible") conn.probe();
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", onVisible);
      conn.stop();
      if (connRef.current === conn) connRef.current = null;
    };
  }, [enabled, code, session, createSocket]);

  // Emote bursts fade on their own.
  const hasEmotes = state.emotes.length > 0;
  useEffect(() => {
    if (!hasEmotes) return;
    const t = setInterval(() => dispatch({ type: "prune", now: Date.now() }), 1_000);
    return () => clearInterval(t);
  }, [hasEmotes]);

  const send = useCallback((msg: ClientMsg) => connRef.current?.send(msg) ?? false, []);

  // A guess that went into a socket which died before the server read it: the reconnect's welcome
  // kept it pending (round still open, no guess of mine on the server), so send it again, once per
  // welcome. If this send fails too, the next welcome retries.
  const resentAt = useRef(0);
  useEffect(() => {
    if (state.welcomes === resentAt.current) return;
    resentAt.current = state.welcomes;
    const g = guessToResend(state);
    if (g) send({ type: "guess", n: g.n, value: g.value });
  }, [state, send]);

  // A guess unanswered for GUESS_ACK_MS: the socket may be half-open. Probe it (no pong = reconnect,
  // and the welcome above resends the guess). Restarts on every (re)send.
  const pendingKey = state.pendingGuess ? `${state.pendingGuess.n}:${state.pendingGuess.value}:${state.welcomes}` : null;
  useEffect(() => {
    if (!pendingKey) return;
    const t = setTimeout(() => connRef.current?.probe(), GUESS_ACK_MS);
    return () => clearTimeout(t);
  }, [pendingKey]);

  const actions = useMemo<OpenHouseActions>(
    () => ({
      setSettings: (settings) => send({ type: "set_settings", settings }),
      start: () => send({ type: "start" }),
      guess: (n, value) => {
        const ok = send({ type: "guess", n, value: Math.round(value) });
        if (ok) dispatch({ type: "guess_sent", n, value: Math.round(value) });
        return ok;
      },
      revealNow: () => send({ type: "reveal_now" }),
      next: () => send({ type: "next" }),
      kick: (playerId) => send({ type: "kick", playerId }),
      makeHost: (playerId) => send({ type: "make_host", playerId }),
      rematch: () => send({ type: "rematch" }),
      rename: (name) => send({ type: "rename", name }),
      emote: (emote) => send({ type: "emote", emote }),
      leave: () => connRef.current?.leave(),
    }),
    [send],
  );

  const me = useMemo(() => state.players.find((p) => p.id === state.you) ?? null, [state.players, state.you]);
  const isHost = !!state.you && state.hostId === state.you;

  return { state, status, everOpen, offset, me, isHost, actions };
}
