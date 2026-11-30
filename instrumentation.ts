/**
 * Sentry server + edge init.
 *
 * tracesSampleRate=0.1 means roughly 10% of requests get a full transaction
 * captured. /api/score payloads carry `gameId`, which acts as a bearer
 * token for anonymous round writes (see src/app/api/score/route.ts) — and
 * cookies/headers leak the NextAuth session token, and
 * `/api/flags/staff?token=…` puts STAFF_FLAG_TOKEN in the URL. Both
 * `beforeSendTransaction` and `beforeSend` (error events) run `scrubEvent`,
 * which strips request data + cookies + headers and redacts `token` query
 * params everywhere a URL can appear, so Sentry org members can't read
 * those off captured events even if the org or a token is compromised.
 */
import { scrubEvent } from "./src/lib/sentry-scrub";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { init } = await import("@sentry/nextjs");
    init({
      dsn: process.env.SENTRY_DSN,
      tracesSampleRate: 0.1,
      debug: false,
      beforeSend: scrubEvent,
      beforeSendTransaction: scrubEvent,
    });
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    const { init } = await import("@sentry/nextjs");
    init({
      dsn: process.env.SENTRY_DSN,
      tracesSampleRate: 0.1,
      debug: false,
      beforeSend: scrubEvent,
      beforeSendTransaction: scrubEvent,
    });
  }
}
