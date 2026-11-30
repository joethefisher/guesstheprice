"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { SettingsPanel } from "@/components/open-house/SettingsPanel";
import { settingsSummary } from "@/lib/open-house/client/format";
import { OpenHouseHeader } from "@/components/open-house/parts";
import { NAME_STORAGE_KEY, hostSettingsKey, joinedKey, readStored, writeStored } from "@/components/open-house/storage";
import { normalizeCode } from "@/lib/open-house/codes";
import { DEFAULT_SETTINGS, NAME_MAX, NAME_MIN, cleanName, type Settings } from "@/lib/open-house/protocol";

/**
 * /open-house (spec §3): host a new open house. Pick a name and the settings, create it, and go
 * straight to its lobby (the host is the first player in). Also: join one with a typed code.
 */
export default function HostClient({ username }: { username: string | null }) {
  const router = useRouter();
  const [name, setName] = useState(username ?? "");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typedCode, setTypedCode] = useState("");
  const clean = cleanName(name);
  const typed = normalizeCode(typedCode.replace(/[^0-9a-z]/gi, ""));

  useEffect(() => {
    const stored = readStored("local", NAME_STORAGE_KEY);
    if (stored && !username) setName(stored);
  }, [username]);

  async function host() {
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/open-house", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings }),
      });
      if (res.status === 429) throw new Error("You've started several open houses in a row. Try again in a few minutes.");
      if (!res.ok) throw new Error("Couldn't start an open house. Try again.");
      const { code } = (await res.json()) as { code: string };
      writeStored("local", NAME_STORAGE_KEY, clean);
      writeStored("session", joinedKey(code), "1");
      writeStored("session", hostSettingsKey(code), JSON.stringify(settings));
      router.push(`/join/${code}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start an open house. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="min-h-[100dvh] flex flex-col bg-paper">
      <OpenHouseHeader />
      <main className="flex-1 w-full max-w-wide mx-auto px-4 md:px-7 pt-8 md:pt-16 pb-32 md:pb-16 grid gap-10 md:gap-x-16 md:gap-y-10 md:grid-cols-2 items-start">
        <section className="md:col-start-1 md:row-start-1" data-testid="host-start">
          <h1 className="h1 md:text-display-l !mb-5">Host an open house</h1>
          <p className="lede text-ink-mute m-0 mb-8 max-w-[40ch]">
            Your friends guess the same houses at the same time. Every guess lands on the price together, and the closest one wins the round.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void host();
            }}
          >
            <label htmlFor="oh-host-name" className="block font-semibold text-base mb-2">
              Your name
            </label>
            <input
              id="oh-host-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={NAME_MAX + 4}
              autoComplete="nickname"
              placeholder="How others will see you"
              className="w-full max-w-[420px] px-4 py-3.5 rounded-2 border-[1.5px] border-rule bg-paper text-md font-semibold outline-none focus:border-ink"
              data-testid="host-name"
            />
            <p className={`text-sm mt-2 mb-0 ${error ? "text-flag" : "text-ink-mute"}`} role={error ? "alert" : undefined}>
              {error ?? `${NAME_MIN} to ${NAME_MAX} letters, numbers or spaces.`}
            </p>
            <div className="fixed md:static inset-x-0 bottom-0 z-20 bg-paper md:bg-transparent border-t border-rule md:border-0 px-4 md:px-0 pt-3 md:pt-8 pb-safe-plus [--pad:12px] md:pb-0">
              <button type="submit" className="btn btn-primary w-full md:w-auto md:min-w-[320px] text-md justify-between" disabled={!clean || busy} data-testid="host">
                <span>{busy ? "Creating…" : "Host an open house"}</span>
                <span aria-hidden="true">→</span>
              </button>
              <p className="md:hidden text-xs text-ink-mute text-center mt-2 mb-0">{settingsSummary(settings)}</p>
            </div>
          </form>
        </section>

        <aside className="md:col-start-2 md:row-start-1 md:row-span-2" aria-labelledby="oh-host-settings">
          <h2 id="oh-host-settings" className="h3 !mb-2">
            Settings
          </h2>
          <SettingsPanel settings={settings} editable onChange={(p) => setSettings((s) => ({ ...s, ...p }))} />
          <p className="text-sm text-ink-mute mt-3 mb-0">You can still change these in the lobby.</p>
        </aside>

        <section className="md:col-start-1 md:row-start-2 border-t border-rule pt-6" aria-labelledby="oh-join-code">
          <h2 id="oh-join-code" className="font-semibold text-base mb-1">
            Got an invite code?
          </h2>
          <form
            className="flex gap-2 max-w-[420px] mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (typed) router.push(`/join/${typed}`);
            }}
          >
            <input
              value={typedCode}
              onChange={(e) => setTypedCode(e.target.value.toUpperCase())}
              maxLength={8}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              placeholder="6 characters"
              aria-label="Invite code"
              className="flex-1 min-w-0 tnum tracking-[0.06em] px-4 py-3 rounded-2 border-[1.5px] border-rule bg-paper text-md font-semibold outline-none focus:border-ink"
              data-testid="code-input"
            />
            <button type="submit" className="btn btn-secondary !py-3" disabled={!typed} data-testid="join-code">
              Join
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
