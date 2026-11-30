"use client";

import { useEffect, useRef, useState } from "react";
import type { PublicPlayer, Settings } from "@/lib/open-house/protocol";
import { lobbyInfo, roster } from "@/lib/open-house/client/view-model";
import type { Mirror } from "@/lib/open-house/client/mirror";
import { SettingsPanel } from "./SettingsPanel";
import { settingsSummary } from "@/lib/open-house/client/format";
import { Avatar, OpenHouseHeader } from "./parts";

export interface LobbyActions {
  setSettings(patch: Partial<Settings>): boolean;
  start(): boolean;
  kick(playerId: string): boolean;
  makeHost(playerId: string): boolean;
}

interface Props {
  state: Mirror;
  code: string;
  joinUrl: string;
  isHost: boolean;
  actions: LobbyActions;
  onExit: () => void;
}

/** Host edits are applied locally at once and sent after a short pause (the server allows 1 write/s, burst 5). */
const SETTINGS_DEBOUNCE_MS = 350;
const DRAFT_MAX_MS = 1_500;

export function Lobby({ state, code, joinUrl, isHost, actions, onExit }: Props) {
  const info = lobbyInfo(state);
  const host = state.players.find((p) => p.id === state.hostId) ?? null;

  // Host settings draft: shown immediately, sent debounced, dropped once the server echoes it
  // (or after DRAFT_MAX_MS, e.g. when the server refused it: the server's settings win).
  const [draft, setDraft] = useState<Partial<Settings> | null>(null);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shown: Settings = { ...state.settings, ...(draft ?? {}) };
  useEffect(
    () => () => {
      if (sendTimer.current) clearTimeout(sendTimer.current);
      if (dropTimer.current) clearTimeout(dropTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!draft || sendTimer.current) return;
    const echoed = (Object.keys(draft) as (keyof Settings)[]).every((k) => state.settings[k] === draft[k]);
    if (echoed) setDraft(null);
  }, [state.settings, draft]);
  function onSettings(patch: Partial<Settings>) {
    const next = { ...(draft ?? {}), ...patch };
    setDraft(next);
    if (sendTimer.current) clearTimeout(sendTimer.current);
    if (dropTimer.current) clearTimeout(dropTimer.current);
    sendTimer.current = setTimeout(() => {
      sendTimer.current = null;
      actions.setSettings(next);
      dropTimer.current = setTimeout(() => setDraft(null), DRAFT_MAX_MS);
    }, SETTINGS_DEBOUNCE_MS);
  }

  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader onExit={onExit} />
      <main className="flex-1 w-full max-w-wide mx-auto px-4 md:px-7 pt-6 md:pt-12 pb-32 md:pb-12 grid gap-10 md:gap-14 md:grid-cols-[1.2fr_1fr] items-start">
        <section aria-labelledby="oh-invite">
          <h1 id="oh-invite" className="h2 !mb-2">
            Invite friends
          </h1>
          <p className="body text-ink-mute m-0 mb-5 max-w-[46ch]">Send the invite link, or read out the invite code. Up to {info.max} players.</p>
          <InviteBlock code={code} joinUrl={joinUrl} />

          <div className="mt-10">
            <div className="flex items-baseline justify-between mb-2">
              <h2 className="h3">Players</h2>
              <span className="tnum text-sm text-ink-mute" data-testid="player-count">
                {info.count}/{info.max}
              </span>
            </div>
            <PlayerList players={state.players} hostId={state.hostId} you={state.you} viewerIsHost={isHost} onKick={actions.kick} onMakeHost={actions.makeHost} />
          </div>
        </section>

        <aside aria-labelledby="oh-settings" className="md:sticky md:top-8">
          <div className="flex items-baseline justify-between mb-2">
            <h2 id="oh-settings" className="h3">
              Settings
            </h2>
            {!isHost && <span className="text-sm text-ink-mute">Set by the host</span>}
          </div>
          <SettingsPanel settings={shown} editable={isHost} onChange={onSettings} />
          <p className="text-sm text-ink-mute mt-3 mb-0" data-testid="settings-summary">
            {settingsSummary(shown)}
          </p>

          <div className="fixed md:static inset-x-0 bottom-0 z-20 bg-paper md:bg-transparent border-t border-rule md:border-0 px-4 md:px-0 pt-3 md:pt-8 pb-safe-plus [--pad:12px] md:pb-0">
            {isHost ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary w-full text-md justify-between"
                  disabled={!info.canStart || !!draft}
                  onClick={() => actions.start()}
                  data-testid="start-game"
                >
                  <span>Start the game</span>
                  <span aria-hidden="true">→</span>
                </button>
                {info.startHint && <p className="text-sm text-ink-mute text-center mt-2 mb-0">{info.startHint}</p>}
              </>
            ) : (
              <p className="body text-ink-mute text-center md:text-left m-0 py-3" data-testid="waiting-for-host">
                Waiting for {host ? host.name : "the host"} to start the game.
              </p>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}

function InviteBlock({ code, joinUrl }: { code: string; joinUrl: string }) {
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
    } catch {
      /* clipboard blocked: the link stays selectable */
    }
  }
  async function share() {
    try {
      await navigator.share({ title: "Join my open house", text: "Guess the price of the same houses, at the same time.", url: joinUrl });
    } catch {
      /* dismissed */
    }
  }
  return (
    <div className="rounded-6 bg-cream px-5 py-6 md:px-8 md:py-8">
      <div className="text-sm text-ink-mute">Invite code</div>
      <div className="font-semibold tnum text-display-l leading-none tracking-[0.06em] text-ink mt-2 select-all" data-testid="invite-code">
        {code}
      </div>
      <div className="mt-6 flex flex-col sm:flex-row gap-2">
        <div className="flex-1 min-w-0 rounded-2 bg-paper px-4 py-3.5 text-base text-ink truncate select-all" data-testid="invite-link" title={joinUrl}>
          {joinUrl.replace(/^https?:\/\//, "")}
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-ink flex-1 sm:flex-none" onClick={copy} data-testid="copy-link">
            {copied ? "Copied" : "Copy link"}
          </button>
          {canShare && (
            <button type="button" className="btn btn-secondary flex-1 sm:flex-none" onClick={share}>
              Share
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function PlayerList({
  players,
  hostId,
  you,
  viewerIsHost,
  onKick,
  onMakeHost,
}: {
  players: PublicPlayer[];
  hostId: string | null;
  you: string | null;
  viewerIsHost: boolean;
  onKick: (id: string) => void;
  onMakeHost: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const list = roster(players);
  return (
    <ul className="m-0 p-0 list-none divide-y divide-rule border-y border-rule" data-testid="player-list">
      {list.map((p) => {
        const isMe = p.id === you;
        const manage = viewerIsHost && !isMe;
        return (
          <li key={p.id} className="py-3" data-testid="player-row" data-name={p.name}>
            <div className="flex items-center gap-3 min-w-0">
              <Avatar name={p.name} me={isMe} dim={!p.connected} />
              <span className={`font-semibold text-base truncate ${p.connected ? "text-ink" : "text-ink-mute"}`}>{p.name}</span>
              {isMe && <span className="text-sm text-ink-mute flex-none">you</span>}
              {p.id === hostId && <span className="rounded-pill bg-ink-06 text-ink text-xs font-semibold px-2.5 py-[3px] flex-none">Host</span>}
              <span className="ml-auto flex items-center gap-2 flex-none">
                {!p.connected && <span className="text-sm text-gold font-medium">Reconnecting</span>}
                {manage && (
                  <button
                    type="button"
                    className="btn-ghost text-sm text-ink-mute !p-0 w-11 h-11 -my-1 grid place-items-center rounded-pill hover:bg-ink-06"
                    aria-expanded={open === p.id}
                    aria-label={`Manage ${p.name}`}
                    onClick={() => setOpen(open === p.id ? null : p.id)}
                  >
                    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" fill="currentColor">
                      <circle cx="5" cy="12" r="1.8" />
                      <circle cx="12" cy="12" r="1.8" />
                      <circle cx="19" cy="12" r="1.8" />
                    </svg>
                  </button>
                )}
              </span>
            </div>
            {manage && open === p.id && (
              <div className="flex gap-2 pl-[48px] pt-2">
                <button
                  type="button"
                  className="btn btn-secondary text-sm !px-4 !py-2"
                  disabled={!p.connected}
                  onClick={() => {
                    onMakeHost(p.id);
                    setOpen(null);
                  }}
                >
                  Make host
                </button>
                <button
                  type="button"
                  className="btn btn-ghost text-sm text-flag !px-4 !py-2"
                  onClick={() => {
                    onKick(p.id);
                    setOpen(null);
                  }}
                >
                  Remove from game
                </button>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
