/**
 * Integration target. LIVE_URL set → that deployment (e.g. staging; LIVE_TOKEN_SECRET must be its
 * ticket secret). Otherwise → `wrangler dev` started here on 127.0.0.1:8790 (inspector 9230) with a
 * fresh persist dir, stopped on teardown.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { DEV_TOKEN_SECRET } from "../../src/router";
import { startWranglerDev } from "./wrangler-dev";

declare module "vitest" {
  export interface ProvidedContext {
    liveUrl: string;
    tokenSecret: string;
    local: boolean;
    /** local only: wrangler dev's --persist-to dir (the fuse row is read from it: fuse-row.ts) */
    persistDir: string;
  }
}

export default async function setup(project: TestProject) {
  const remote = process.env.LIVE_URL;
  if (remote) {
    if (!process.env.LIVE_TOKEN_SECRET) throw new Error("LIVE_URL needs LIVE_TOKEN_SECRET");
    project.provide("liveUrl", remote.replace(/\/$/, ""));
    project.provide("tokenSecret", process.env.LIVE_TOKEN_SECRET);
    project.provide("local", false);
    project.provide("persistDir", "");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "gtp-live-it-"));
  let dev;
  try {
    dev = await startWranglerDev({ port: Number(process.env.LIVE_PORT ?? 8790), inspector: Number(process.env.LIVE_INSPECTOR_PORT ?? 9230), persistDir: dir });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  project.provide("liveUrl", dev.url);
  project.provide("tokenSecret", DEV_TOKEN_SECRET);
  project.provide("local", true);
  project.provide("persistDir", dir);
  return async () => {
    await dev.stop();
    rmSync(dir, { recursive: true, force: true });
  };
}
