"use client";

import Link from "next/link";
import { useState } from "react";
import type { EndReason } from "@/lib/open-house/client/connection";
import { END_COPY } from "@/lib/open-house/client/view-model";
import { NAME_MAX, NAME_MIN, cleanName } from "@/lib/open-house/protocol";
import { OpenHouseHeader, Spinner } from "./parts";
import { useNow } from "./useNow";

export function Countdown({ startsAt, offset, total, onExit }: { startsAt: number | null; offset: number; total: number; onExit: () => void }) {
  const now = useNow(100);
  const left = startsAt === null ? null : Math.max(0, Math.ceil((startsAt - (now + offset)) / 1000));
  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader onExit={onExit} />
      <main className="flex-1 grid place-items-center px-4" data-testid="countdown">
        <div className="text-center">
          <div className="text-md text-ink-mute tnum">
            House 1 of {total}
          </div>
          <div className="display tnum text-display-xl text-accent my-4" aria-live="polite">
            {left === null || left === 0 ? <Spinner size={56} /> : left}
          </div>
          <div className="body text-ink-mute">Dealing the houses</div>
        </div>
      </main>
    </div>
  );
}

export function Joining({ label = "Joining the open house" }: { label?: string }) {
  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader />
      <main className="flex-1 grid place-items-center px-4">
        <div className="flex items-center gap-3 text-ink-mute body" role="status" data-testid="joining">
          <Spinner /> {label}
        </div>
      </main>
    </div>
  );
}

export function ReconnectOverlay() {
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-paper-80" style={{ backdropFilter: "blur(6px)" }} role="alertdialog" aria-live="assertive" data-testid="reconnecting">
      <div className="flex flex-col items-center gap-3 text-center px-6">
        <Spinner size={28} />
        <div className="h3">Reconnecting</div>
        <p className="body text-ink-mute m-0 max-w-[32ch]">You&apos;re still in the game. We&apos;ll pick up where you left off.</p>
      </div>
    </div>
  );
}

export function EndedView({ reason, onRetry }: { reason: EndReason; onRetry?: () => void }) {
  const copy = END_COPY[reason];
  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader />
      <main className="flex-1 grid place-items-center px-4 py-12">
        <div className="max-w-narrow w-full text-center" data-testid="ended" data-reason={reason}>
          <h1 className="h2 !mb-3">{copy.title}</h1>
          <p className="body text-ink-mute m-0 mb-8">{copy.body}</p>
          <div className="flex flex-col gap-3">
            {reason === "replaced" && onRetry ? (
              <button type="button" className="btn btn-primary text-md" onClick={onRetry}>
                Play in this tab
              </button>
            ) : (
              <Link href="/open-house" className="btn btn-primary text-md">
                Host your own open house
              </Link>
            )}
            <Link href="/" className="btn btn-secondary text-sm">
              Back to home
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}

/** Name step (spec §3): anonymous players pick the name other players see. */
export function NameStep({
  code,
  hostName,
  initialName,
  signedIn,
  error,
  busy,
  onJoin,
}: {
  code: string;
  hostName: string | null;
  initialName: string;
  signedIn: boolean;
  error: string | null;
  busy: boolean;
  onJoin: (name: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const clean = cleanName(name);
  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader />
      <main className="flex-1 grid place-items-center px-4 py-12">
        <form
          className="max-w-narrow w-full"
          onSubmit={(e) => {
            e.preventDefault();
            if (clean && !busy) onJoin(clean);
          }}
          data-testid="name-step"
        >
          <div className="text-sm text-ink-mute mb-2 tnum">Invite code {code}</div>
          <h1 className="h1 !mb-4">{hostName ? `Join ${hostName}'s open house` : "Join the open house"}</h1>
          <p className="body text-ink-mute m-0 mb-8">Everyone guesses the same houses at the same time, then sees every guess land on the price together.</p>
          <label htmlFor="oh-name" className="block font-semibold text-base mb-2">
            Your name
          </label>
          <input
            id="oh-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX + 4}
            autoComplete="nickname"
            autoFocus
            placeholder="How others will see you"
            className="w-full px-4 py-3.5 rounded-2 border-[1.5px] border-rule bg-paper text-md font-semibold outline-none focus:border-ink"
            aria-describedby="oh-name-hint"
            data-testid="name-input"
          />
          <p id="oh-name-hint" className={`text-sm mt-2 mb-6 ${error ? "text-flag" : "text-ink-mute"}`}>
            {error ?? `${NAME_MIN} to ${NAME_MAX} letters, numbers or spaces.`}
          </p>
          <button type="submit" className="btn btn-primary w-full text-md justify-between" disabled={!clean || busy} data-testid="join">
            <span>{busy ? "Joining…" : "Join"}</span>
            <span aria-hidden="true">→</span>
          </button>
          {!signedIn && (
            <p className="text-sm text-ink-mute mt-5 mb-0 text-center">
              Playing as a guest.{" "}
              <Link href={`/auth/signin?callbackUrl=${encodeURIComponent(`/join/${code}`)}`} className="text-ink underline underline-offset-4">
                Sign in
              </Link>{" "}
              to save your scores.
            </p>
          )}
        </form>
      </main>
    </div>
  );
}
