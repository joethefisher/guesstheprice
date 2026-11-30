// Local / CI environment for the Open House end-to-end suite (playwright.open-house.config.ts and
// scripts/open-house-local.sh). Everything points at LOCAL services: a throwaway Postgres
// (OH_E2E_DATABASE_URL, default the worktree's .pg cluster on 54337), `next dev` on 3250 and
// `wrangler dev` on 8792. No production URL or secret appears here, and the database URL is
// refused unless it is on localhost.

export const NEXT_PORT = Number(process.env.OH_E2E_NEXT_PORT ?? 3250);
export const LIVE_PORT = Number(process.env.OH_E2E_LIVE_PORT ?? 8792);
export const LIVE_INSPECTOR_PORT = Number(process.env.OH_E2E_LIVE_INSPECTOR_PORT ?? 9232);
export const NEXT_ORIGIN = `http://127.0.0.1:${NEXT_PORT}`;

export const DATABASE_URL = process.env.OH_E2E_DATABASE_URL ?? "postgresql://gtp@127.0.0.1:54337/gtp";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(DATABASE_URL)) {
  throw new Error(`open-house e2e: refusing a non-local database (${DATABASE_URL.replace(/\/\/[^@]*@/, "//***@")})`);
}

// The worker's top-level (dev-only) ticket secret, wrangler.toml [vars]; refused by any non-dev build.
export const TOKEN_SECRET = "dev-only-gtp-live-local-secret-not-for-deploy";
// Local-only HMAC key between wrangler dev and next dev.
export const INTERNAL_SECRET = "local-e2e-internal-secret-0123456789abcdef";

/** next dev's environment: every Upstash/production variable explicitly blank. */
export const nextEnv = {
  DATABASE_URL,
  DIRECT_URL: DATABASE_URL,
  AUTH_SECRET: "local-e2e-auth-secret-0123456789abcdef0123456789",
  AUTH_TRUST_HOST: "true",
  AUTH_URL: NEXT_ORIGIN,
  FEATURE_OPEN_HOUSE: "1",
  OPEN_HOUSE_TOKEN_SECRET: TOKEN_SECRET,
  OPEN_HOUSE_INTERNAL_SECRET: INTERNAL_SECRET,
  OPEN_HOUSE_WS_URL: `ws://127.0.0.1:${LIVE_PORT}`,
  OPEN_HOUSE_DEV_MEMORY_STORE: "1",
  UPSTASH_REDIS_REST_URL: "",
  UPSTASH_REDIS_REST_TOKEN: "",
  NEXT_PUBLIC_SENTRY_DSN: "",
  SENTRY_DSN: "",
  NEXT_TELEMETRY_DISABLED: "1",
};

export const nextCommand = `npx next dev --port ${NEXT_PORT} --hostname 127.0.0.1`;

/** wrangler dev with the HttpDealer pointed at the local Next (the real P1 deal/results routes). */
export function liveCommand(persistDir) {
  return [
    "npx wrangler dev",
    `--ip 127.0.0.1 --port ${LIVE_PORT} --inspector-port ${LIVE_INSPECTOR_PORT}`,
    `--persist-to ${persistDir}`,
    "--var DEALER:http",
    `--var DEAL_URL:${NEXT_ORIGIN}`,
    `--var OPEN_HOUSE_INTERNAL_SECRET:${INTERNAL_SECRET}`,
    "--var PERSIST_RESULTS:1",
  ].join(" ");
}
