"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { httpTicketFetcher, useOpenHouse } from "@/lib/open-house/useOpenHouse";
import { isReconnecting, screenOf } from "@/lib/open-house/client/view-model";
import { END_COPY } from "@/lib/open-house/client/view-model";
import { Lobby } from "@/components/open-house/Lobby";
import { RoundView } from "@/components/open-house/RoundView";
import { RevealView } from "@/components/open-house/RevealView";
import { FinalView } from "@/components/open-house/FinalView";
import { Countdown, EndedView, Joining, NameStep, ReconnectOverlay } from "@/components/open-house/screens";
import { ErrorToast } from "@/components/open-house/ErrorToast";
import { Inert } from "@/components/open-house/parts";
import { NAME_STORAGE_KEY, hostSettingsKey, joinedKey, readStored, writeStored } from "@/components/open-house/storage";
import { Settings, type Settings as SettingsT } from "@/lib/open-house/protocol";

export interface JoinPreview {
  status: "ok" | "not_found" | "ended";
  hostName: string | null;
}

interface Props {
  code: string;
  preview: JoinPreview;
  signedIn: boolean;
  username: string | null;
}

/**
 * /join/[code]: one client page for the whole open house (spec §8 Pages): name step → lobby →
 * countdown → rounds/reveals → final, plus reconnecting and the ways a session ends.
 */
export default function OpenHouseClient({ code, preview, signedIn, username }: Props) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [session, setSession] = useState(0);
  const [initialName, setInitialName] = useState(username ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const nameRef = useRef<string | null>(null);

  // First paint: reload of a tab that already joined → straight back in (spec §4 Reconnect).
  useEffect(() => {
    if (preview.status !== "ok") return;
    const stored = readStored("local", NAME_STORAGE_KEY);
    const joined = readStored("session", joinedKey(code)) === "1";
    nameRef.current = stored;
    if (stored) setInitialName(stored);
    if (joined && (stored || signedIn)) setEnabled(true);
    setReady(true);
  }, [code, preview.status, signedIn]);

  const fetchTicket = useMemo(() => httpTicketFetcher(code, () => nameRef.current), [code]);
  const oh = useOpenHouse({ code, fetchTicket, enabled, session });
  const { state, status, everOpen, offset, isHost, actions } = oh;

  useEffect(() => {
    if (status.kind === "open") writeStored("session", joinedKey(code), "1");
    if (status.kind === "ended" && status.reason !== "replaced") writeStored("session", joinedKey(code), null);
    if (status.kind === "ended" && (status.reason === "name_required" || status.reason === "invalid_name")) {
      setEnabled(false);
      setNameError(status.reason === "invalid_name" ? "That name isn't allowed. Try another." : null);
    }
  }, [status, code]);

  // The host's /open-house settings: applied once, on the first lobby the host sees.
  useEffect(() => {
    if (status.kind !== "open" || !isHost || state.phase !== "lobby") return;
    const raw = readStored("session", hostSettingsKey(code));
    if (!raw) return;
    writeStored("session", hostSettingsKey(code), null);
    let wanted: SettingsT;
    try {
      wanted = Settings.parse(JSON.parse(raw));
    } catch {
      return;
    }
    const patch = Object.fromEntries((Object.keys(wanted) as (keyof SettingsT)[]).filter((k) => wanted[k] !== state.settings[k]).map((k) => [k, wanted[k]]));
    if (Object.keys(patch).length > 0) actions.setSettings(patch as Partial<SettingsT>);
  }, [status.kind, isHost, state.phase, state.settings, code, actions]);

  // A new screen starts at the top (a phone is usually scrolled down to "Lock it in" when the
  // reveal or the final arrives). The reveal is an overlay: the round underneath keeps its place.
  const screenKey = enabled ? `${screenOf(state, status).kind}:${state.round?.n ?? 0}` : "off";
  useEffect(() => {
    if (!screenKey.startsWith("reveal")) window.scrollTo(0, 0);
  }, [screenKey]);

  const join = useCallback((name: string) => {
    nameRef.current = name;
    writeStored("local", NAME_STORAGE_KEY, name);
    setNameError(null);
    setSession((n) => n + 1);
    setEnabled(true);
  }, []);

  const leave = useCallback(() => {
    const inGame = state.phase === "countdown" || state.phase === "round" || state.phase === "reveal";
    if (inGame && !window.confirm("Leave this game? Your scores so far stay on the scoreboard.")) return;
    actions.leave();
    writeStored("session", joinedKey(code), null);
    router.push("/");
  }, [actions, code, router, state.phase]);

  if (preview.status !== "ok") return <EndedView reason="gone" />;
  if (!ready) return <Joining />;
  if (!enabled) {
    return (
      <NameStep
        code={code}
        hostName={preview.hostName}
        initialName={initialName}
        signedIn={signedIn}
        error={nameError}
        busy={false}
        onJoin={join}
      />
    );
  }

  const screen = screenOf(state, status);
  const hostName = state.players.find((p) => p.id === state.hostId)?.name ?? preview.hostName;
  const joinUrl = `${typeof window === "undefined" ? "" : window.location.origin}/join/${code}`;

  let body: React.ReactNode;
  switch (screen.kind) {
    case "ended":
      body =
        screen.reason === "name_required" || screen.reason === "invalid_name" ? (
          <NameStep code={code} hostName={preview.hostName} initialName={initialName} signedIn={signedIn} error={END_COPY[screen.reason].body} busy={false} onJoin={join} />
        ) : (
          <EndedView reason={screen.reason} onRetry={() => setSession((n) => n + 1)} />
        );
      break;
    case "joining":
      body = <Joining />;
      break;
    case "lobby":
      body = <Lobby state={state} code={code} joinUrl={joinUrl} isHost={isHost} actions={actions} onExit={leave} />;
      break;
    case "countdown":
      body = <Countdown startsAt={state.startsAt} offset={offset} total={state.settings.rounds} onExit={leave} />;
      break;
    case "round": {
      const r = state.round!;
      body = (
        <RoundView
          key={r.n}
          round={r}
          players={state.players}
          you={state.you}
          offset={offset}
          isHost={isHost}
          pending={state.pendingGuess?.n === r.n}
          onLock={(v) => actions.guess(r.n, v)}
          onRevealNow={() => actions.revealNow()}
          onExit={leave}
        />
      );
      break;
    }
    case "reveal": {
      const rv = state.reveal!;
      const r = state.round && state.round.n === rv.n ? state.round : null;
      body = (
        <>
          {r && (
            <Inert>
              <RoundView key={r.n} round={r} players={state.players} you={state.you} offset={offset} isHost={false} pending={false} onLock={() => {}} onRevealNow={() => {}} onExit={() => {}} />
            </Inert>
          )}
          {!r && <div className="min-h-[100dvh] bg-paper" />}
          <RevealView
            key={rv.n}
            reveal={rv}
            listing={state.revealedListing}
            total={r?.total ?? state.settings.rounds}
            players={state.players}
            you={state.you}
            offset={offset}
            isHost={isHost}
            onNext={() => actions.next()}
          />
        </>
      );
      break;
    }
    case "final":
      body = (
        <FinalView
          final={state.final!}
          players={state.players}
          you={state.you}
          isHost={isHost}
          hostName={hostName}
          signedIn={state.players.find((p) => p.id === state.you)?.signedIn ?? signedIn}
          onRematch={() => actions.rematch()}
          onLeave={leave}
        />
      );
      break;
  }

  return (
    <>
      {body}
      {screen.kind !== "ended" && isReconnecting(status, everOpen) && <ReconnectOverlay />}
      {screen.kind !== "ended" && <ErrorToast error={state.lastError} />}
    </>
  );
}
