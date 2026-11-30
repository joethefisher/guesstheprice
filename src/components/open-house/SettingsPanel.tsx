"use client";

import type { Settings } from "@/lib/open-house/protocol";
import { ROUNDS_MAX, ROUNDS_MIN, TIMER_MAX_S, TIMER_MIN_S } from "@/lib/open-house/protocol";
import { stepTimer } from "@/lib/open-house/client/format";

const TIMER_ON_DEFAULT_S = 45;

interface Props {
  settings: Settings;
  editable: boolean;
  onChange?: (patch: Partial<Settings>) => void;
}

/**
 * The host's settings (spec §4): mode, rounds 1–20, timer off or 10–300 s, emotes on/off.
 * Read-only for guests. Rows on hairlines, no cards.
 */
export function SettingsPanel({ settings, editable, onChange }: Props) {
  const set = (patch: Partial<Settings>) => editable && onChange?.(patch);
  return (
    <div className="divide-y divide-rule border-y border-rule" data-testid="settings-panel">
      <Row label="Mode" hint={settings.mode === "solo" ? "Everyone plays for themselves" : "Two teams, combined score"}>
        <div className="flex gap-1" role="radiogroup" aria-label="Mode">
          <Segment active={settings.mode === "solo"} disabled={!editable} onClick={() => set({ mode: "solo" })}>
            Solo
          </Segment>
          <Segment active={settings.mode === "teams"} disabled title="Teams arrive in a later update">
            Teams <span className="font-normal opacity-70">· soon</span>
          </Segment>
        </div>
      </Row>

      <Row label="Houses" hint="One house per round">
        <Stepper
          label="houses"
          value={settings.rounds}
          display={String(settings.rounds)}
          editable={editable}
          canDec={settings.rounds > ROUNDS_MIN}
          canInc={settings.rounds < ROUNDS_MAX}
          onDec={() => set({ rounds: settings.rounds - 1 })}
          onInc={() => set({ rounds: settings.rounds + 1 })}
        />
      </Row>

      <Row label="Timer" hint={settings.timerSec === null ? "The host reveals each house" : "Time to look and guess"}>
        <div className="flex items-center gap-4">
          {settings.timerSec !== null && (
            <Stepper
              label="seconds"
              value={settings.timerSec}
              display={`${settings.timerSec} s`}
              editable={editable}
              canDec={settings.timerSec > TIMER_MIN_S}
              canInc={settings.timerSec < TIMER_MAX_S}
              onDec={() => set({ timerSec: stepTimer(settings.timerSec!, -1) })}
              onInc={() => set({ timerSec: stepTimer(settings.timerSec!, 1) })}
            />
          )}
          <Switch
            label="Timer"
            on={settings.timerSec !== null}
            editable={editable}
            onToggle={() => set({ timerSec: settings.timerSec === null ? TIMER_ON_DEFAULT_S : null })}
          />
        </div>
      </Row>

      <Row label="Emotes" hint="Quick reactions during the game">
        <Switch label="Emotes" on={settings.emotes} editable={editable} onToggle={() => set({ emotes: !settings.emotes })} />
      </Row>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3.5 min-h-[72px]">
      <div className="min-w-0">
        <div className="font-semibold text-base text-ink">{label}</div>
        <div className="text-sm text-ink-mute">{hint}</div>
      </div>
      <div className="flex-none">{children}</div>
    </div>
  );
}

function Segment({
  active,
  disabled,
  onClick,
  title,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`rounded-pill px-3.5 py-2 text-sm font-semibold transition-colors duration-200 ${
        active ? "bg-ink text-paper" : "bg-ink-06 text-ink-mute"
      } ${disabled && !active ? "cursor-not-allowed" : ""} ${disabled ? "cursor-default" : "cursor-pointer"}`}
    >
      {children}
    </button>
  );
}

function Stepper({
  label,
  value,
  display,
  editable,
  canDec,
  canInc,
  onDec,
  onInc,
}: {
  label: string;
  value: number;
  display: string;
  editable: boolean;
  canDec: boolean;
  canInc: boolean;
  onDec: () => void;
  onInc: () => void;
}) {
  if (!editable) {
    return (
      <span className="tnum font-semibold text-md text-ink" data-value={value}>
        {display}
      </span>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn-icon disabled:opacity-40" aria-label={`Fewer ${label}`} disabled={!canDec} onClick={onDec}>
        <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M5 12h14" />
        </svg>
      </button>
      <span className="tnum font-semibold text-md text-ink w-[4.2ch] text-center" aria-live="polite" data-value={value}>
        {display}
      </span>
      <button type="button" className="btn-icon disabled:opacity-40" aria-label={`More ${label}`} disabled={!canInc} onClick={onInc}>
        <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M5 12h14M12 5v14" />
        </svg>
      </button>
    </div>
  );
}

function Switch({ label, on, editable, onToggle }: { label: string; on: boolean; editable: boolean; onToggle: () => void }) {
  if (!editable) return <span className="font-semibold text-md text-ink">{on ? "On" : "Off"}</span>;
  // The button is the 52x44 hit area; the 52x30 track inside is the look.
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className="group relative w-[52px] h-11 grid place-items-center cursor-pointer rounded-pill focus-visible:outline-none"
    >
      <span
        className={`relative block w-[52px] h-[30px] rounded-pill transition-colors duration-200 group-focus-visible:outline group-focus-visible:outline-[3px] group-focus-visible:outline-ink group-focus-visible:outline-offset-2 ${
          on ? "bg-ink" : "bg-ink-12"
        }`}
      >
        <span
          className={`absolute top-[3px] w-6 h-6 rounded-pill bg-paper shadow-icon-sm transition-[left] duration-200 ${on ? "left-[25px]" : "left-[3px]"}`}
        />
      </span>
    </button>
  );
}
