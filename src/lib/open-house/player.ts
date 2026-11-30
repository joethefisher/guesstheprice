/**
 * Who is calling an Open House public route (spec §8): the session user ("u:<id>"), else the
 * anonymous gtp_pid ("a:<pid>"), minted on first use. Never from the request body.
 */
import type { NextRequest, NextResponse } from "next/server";
import { mintPid, PID_COOKIE, pidCookieOptions, playerKeyFor, readPid, signPid } from "@/lib/identity";

export interface Caller {
  pk: string;
  userId: string | null;
  signedIn: boolean;
  /** Set the freshly minted gtp_pid cookie on the response (null when nothing was minted). */
  applyCookie: ((res: NextResponse) => void) | null;
}

/** Null when the anonymous cookie can't be signed (AUTH_SECRET missing): the caller answers 503. */
export function resolveCaller(req: NextRequest, sessionUserId: string | null | undefined): Caller | null {
  if (sessionUserId) return { pk: playerKeyFor({ userId: sessionUserId })!, userId: sessionUserId, signedIn: true, applyCookie: null };
  const existing = readPid(req);
  if (existing) return { pk: playerKeyFor({ pid: existing })!, userId: null, signedIn: false, applyCookie: null };
  const pid = mintPid();
  let value: string;
  try {
    value = signPid(pid);
  } catch {
    return null;
  }
  return {
    pk: playerKeyFor({ pid })!,
    userId: null,
    signedIn: false,
    applyCookie: (res) => {
      res.cookies.set(PID_COOKIE, value, pidCookieOptions());
    },
  };
}
