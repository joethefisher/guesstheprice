/**
 * Connect-time refusals the Durable Object decides BEFORE it accepts a socket (review 5).
 *
 * A socket the object accepts and then closes is not gone: until its peer answers the Close
 * frame, workerd still delivers what it sends, so a client ignoring the close could keep talking
 * to the object (and, at shell.LATE_MAX frames, reset it). A refused connect therefore never gets
 * a socket in the object: the object answers the upgrade with a plain HTTP response carrying the
 * close it would have made (`x-oh-refuse` + this JSON body), and the Worker (router.ts) answers the
 * client on a socket of its own, accepted and closed in the Worker. Frames sent to that socket
 * reach the Worker only; the object never sees them.
 *
 * A browser can't read the HTTP status of a failed upgrade, but it can read a close code and the
 * frames before it, so the client sees exactly what an accepted-then-closed socket showed it.
 */
import { CLOSE, type ServerMsg } from "./protocol";

export interface Refusal {
  /** the close code (protocol CLOSE) */
  code: number;
  reason: string;
  /** sent before the close (e.g. `error full`, `kicked`) */
  frames: ServerMsg[];
}

export const REFUSE_HEADER = "x-oh-refuse";

/** The HTTP status that goes with each close (logs only: no client reads it). */
const STATUS: Record<number, number> = { 4003: 409, 4004: 404, 4008: 403, 4029: 429, 4503: 503 };

/** The object's answer to a refused upgrade: not a 101, so no socket exists in the object. */
export function refusalResponse(r: Refusal): Response {
  return new Response(JSON.stringify(r), {
    status: STATUS[r.code] ?? 403,
    headers: { "content-type": "application/json", "cache-control": "no-store", [REFUSE_HEADER]: String(r.code) },
  });
}

/** The refusal in the object's answer, or null when the object accepted the socket. */
export async function readRefusal(res: Response): Promise<Refusal | null> {
  const h = res.headers.get(REFUSE_HEADER);
  if (h === null) return null;
  const app = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 4000 && (n as number) <= 4999;
  const code = app(Number(h)) ? Number(h) : CLOSE.break;
  try {
    const b = (await res.json()) as Partial<Refusal>;
    return {
      code: app(b.code) ? b.code : code,
      reason: typeof b.reason === "string" ? b.reason.slice(0, 100) : "refused",
      frames: Array.isArray(b.frames) ? b.frames.slice(0, 4) : [],
    };
  } catch {
    return { code, reason: "refused", frames: [] };
  }
}
