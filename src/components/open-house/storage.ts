/** Small, failure-tolerant wrappers over local/session storage (private mode, quota, disabled). */

/** The last display name this browser used in an open house (prefills the name step). */
export const NAME_STORAGE_KEY = "gtp_oh_name";
/** Set once this tab joined `code`: a reload goes straight back in (spec §4 Reconnect). */
export const joinedKey = (code: string) => `gtp_oh_joined:${code}`;
/**
 * The settings the host picked on /open-house. The live worker starts every open house at the
 * defaults (it never reads the DB row), so the host's first lobby connect applies these with
 * `set_settings`, then clears them.
 */
export const hostSettingsKey = (code: string) => `gtp_oh_settings:${code}`;

type Area = "local" | "session";

function area(a: Area): Storage | null {
  try {
    return a === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function readStored(a: Area, key: string): string | null {
  try {
    return area(a)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function writeStored(a: Area, key: string, value: string | null): void {
  try {
    const s = area(a);
    if (!s) return;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    /* storage full or disabled */
  }
}
