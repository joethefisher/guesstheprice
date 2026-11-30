import { defineConfig } from "vitest/config";

// Two projects:
//  - unit: pure Node (engine, protocol, shell with a fake DO ctx, router, ticket, dealer, fuse).
//  - integration: real WebSockets against `wrangler dev` (started by globalSetup on 127.0.0.1:8790)
//    or, with LIVE_URL set, against a deployed env (staging).
// @cloudflare/vitest-pool-workers is not used: the shell is written against small interfaces
// (like voiceracer's) so the DO logic runs in Node, and the integration project covers workerd.
// local servers (the HMAC mock, wrangler dev) must never go through an HTTP(S)_PROXY
const env = { NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" };

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/unit/**/*.test.ts"],
          environment: "node",
          env,
        },
      },
      {
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          environment: "node",
          env,
          globalSetup: ["test/integration/global-setup.ts"],
          testTimeout: 120_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
