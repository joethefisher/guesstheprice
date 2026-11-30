/**
 * Display names for Open House (spec §8 ticket rules, §9.5): 2–20 chars of letters, digits,
 * space and `._-` (the live protocol's `cleanName`), plus a blocklist and a few reserved names.
 * No free text exists anywhere else in Open House, so this is the only moderation surface.
 *
 * Duplicates are not handled here: the live engine suffixes a duplicate name inside the room
 * (engine.uniqueName), the only place that knows who is in it.
 */
import { cleanName } from "@/lib/open-house/protocol";

export type NameCheck = { ok: true; name: string } | { ok: false; reason: "invalid" | "blocked" | "reserved" };

/** Names a player could use to impersonate the site or the host role. Exact match, any case. */
const RESERVED = new Set([
  "admin", "administrator", "mod", "moderator", "staff", "system", "support", "official",
  "host", "guesstheprice", "guess the price", "guesstheprice.ai",
]);

/**
 * Matched anywhere in the squashed name (letters only, leetspeak folded): unambiguous terms
 * that don't occur inside ordinary words or names.
 */
const BLOCK_ANYWHERE = [
  "fuck", "shit", "cunt", "nigger", "nigga", "faggot", "whore", "kike", "tranny", "bitch",
  "pussy", "porn", "jizz", "hitler", "rapist", "molest",
];

/** Matched as a whole word only (they occur inside innocent words: grape, peacock, torpedo). */
const BLOCK_WORD = new Set([
  "ass", "asshole", "cock", "fag", "cum", "tit", "tits", "rape", "spic", "chink", "dyke",
  "retard", "pedo", "penis", "vagina", "anal", "slut", "twat", "wank", "wanker", "nazi", "sex",
]);

/** Ordinary words that contain a BLOCK_ANYWHERE term (the Scunthorpe problem). */
const ALLOW_WORDS = new Set(["scunthorpe", "shitake", "therapist", "therapists", "pussycat", "pussywillow"]);

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g" };

/** Lower-case, diacritics stripped, leetspeak digits folded, everything but a–z dropped. */
function squash(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[0-9]/g, (d) => LEET[d] ?? "")
    .replace(/[^a-z]/g, "");
}

export function isBlockedName(name: string): boolean {
  const words = name.split(/[\s._-]+/).map(squash).filter(Boolean);
  // Squashed across word breaks, so "f u c k" and "sh.it" are caught; allowlisted words are
  // left out of it so they can't form a match.
  const whole = words.filter((w) => !ALLOW_WORDS.has(w)).join("");
  if (BLOCK_ANYWHERE.some((w) => whole.includes(w))) return true;
  return words.some((w) => BLOCK_WORD.has(w)) || BLOCK_WORD.has(squash(name));
}

export function validateDisplayName(raw: unknown): NameCheck {
  if (typeof raw !== "string" || raw.length > 64) return { ok: false, reason: "invalid" };
  const name = cleanName(raw);
  if (!name) return { ok: false, reason: "invalid" };
  if (RESERVED.has(name.toLowerCase())) return { ok: false, reason: "reserved" };
  if (isBlockedName(name)) return { ok: false, reason: "blocked" };
  return { ok: true, name };
}
