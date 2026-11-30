/**
 * Sentry event scrubber, shared by the server/edge init (`instrumentation.ts`)
 * and the browser init (`instrumentation-client.ts`). Used as both
 * `beforeSend` (error events) and `beforeSendTransaction`.
 *
 * 1. Drops request body, cookies and headers. /api/score payloads carry
 *    `gameId` (a bearer token for anonymous round writes) and cookies carry
 *    the NextAuth session and the signed `gtp_staff` / `gtp_pid` cookies.
 * 2. Redacts any `token` query parameter. `GET /api/flags/staff?token=…`
 *    puts `STAFF_FLAG_TOKEN` in the URL, so it would otherwise reach Sentry
 *    via `request.url`, `request.query_string`, the transaction name,
 *    breadcrumbs (navigation / fetch URLs) and span attributes
 *    (`url.full`, `url.query`, `http.target`, …).
 *
 * Pure apart from mutating and returning the event it is given (the
 * contract Sentry expects). Never throws on unexpected shapes.
 */

export const FILTERED = "[Filtered]";

/** Query parameter names whose values never leave the app. Case-insensitive. */
const SECRET_PARAMS = ["token"];

const SECRET_PARAM_RE = new RegExp(
  // a param starts the string, or follows ? & or ; (so `mytoken=` is untouched)
  `(^|[?&;])(${SECRET_PARAMS.join("|")})=[^&#;\\s]*`,
  "gi",
);

/** `…?token=abc&x=1` → `…?token=[Filtered]&x=1`. Non-strings pass through. */
export function redactSecretParams<T>(value: T): T {
  if (typeof value !== "string" || value === "") return value;
  return value.replace(SECRET_PARAM_RE, `$1$2=${FILTERED}`) as T;
}

function isSecretKey(key: unknown): boolean {
  return typeof key === "string" && SECRET_PARAMS.includes(key.toLowerCase());
}

/** Sentry's `QueryParams`: a raw string, a key/value object, or `[key, value]` pairs. */
function redactQueryString(qs: unknown): unknown {
  if (typeof qs === "string") return redactSecretParams(qs);
  if (Array.isArray(qs)) {
    return qs.map((pair) =>
      Array.isArray(pair) && isSecretKey(pair[0]) ? [pair[0], FILTERED] : pair,
    );
  }
  if (qs && typeof qs === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(qs as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? FILTERED : redactSecretParams(v);
    }
    return out;
  }
  return qs;
}

/** Redacts every string value of a flat record (span attributes, breadcrumb data). */
function redactRecordStrings(rec: unknown): void {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return;
  const r = rec as Record<string, unknown>;
  for (const k of Object.keys(r)) {
    if (isSecretKey(k)) r[k] = FILTERED;
    else if (typeof r[k] === "string") r[k] = redactSecretParams(r[k]);
  }
}

export type ScrubbableEvent = {
  request?: {
    url?: string;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
    headers?: unknown;
  };
  transaction?: string;
  breadcrumbs?: Array<{ message?: string; data?: unknown }>;
  contexts?: { trace?: { data?: unknown } };
  spans?: Array<{ description?: string; data?: unknown }>;
};

export function scrubEvent<E extends ScrubbableEvent | null>(event: E): E {
  if (!event) return event;

  const req = event.request;
  if (req) {
    delete req.data;
    delete req.cookies;
    delete req.headers;
    if (req.url !== undefined) req.url = redactSecretParams(req.url);
    if (req.query_string !== undefined) req.query_string = redactQueryString(req.query_string);
  }

  if (event.transaction !== undefined) event.transaction = redactSecretParams(event.transaction);

  if (Array.isArray(event.breadcrumbs)) {
    for (const crumb of event.breadcrumbs) {
      if (!crumb) continue;
      if (crumb.message !== undefined) crumb.message = redactSecretParams(crumb.message);
      redactRecordStrings(crumb.data);
    }
  }

  redactRecordStrings(event.contexts?.trace?.data);

  if (Array.isArray(event.spans)) {
    for (const span of event.spans) {
      if (!span) continue;
      if (span.description !== undefined) span.description = redactSecretParams(span.description);
      redactRecordStrings(span.data);
    }
  }

  return event;
}
