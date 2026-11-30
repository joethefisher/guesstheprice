/**
 * Integration target. LIVE_URL set → that deployment (e.g. staging; LIVE_TOKEN_SECRET must be its
 * ticket secret). Otherwise → `wrangler dev` started here on 127.0.0.1:8790 (inspector 9230) with a
 * fresh persist dir, stopped on teardown.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { DEV_TOKEN_SECRET } from "../../src/router";

declare module "vitest" {
  export interface ProvidedContext {
    liveUrl: string;
    tokenSecret: string;
    local: boolean;
    /** local only: wrangler dev's --persist-to dir (the fuse row is read from it: fuse-row.ts) */
    persistDir: string;
  }
}

let child: ChildProcess | null = null;
let dir = "";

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
  const port = Number(process.env.LIVE_PORT ?? 8790);
  const inspector = Number(process.env.LIVE_INSPECTOR_PORT ?? 9230);
  dir = mkdtempSync(join(tmpdir(), "gtp-live-it-"));
  // detached: its own process group, so teardown stops wrangler AND the workerd it spawns
  child = spawn("node_modules/.bin/wrangler", ["dev", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspector), "--persist-to", dir, "--log-level", "warn"], {
    cwd: new URL("../..", import.meta.url).pathname,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_PROXY: "127.0.0.1,localhost" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  child.stdout?.on("data", (d) => (log += d));
  child.stderr?.on("data", (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`wrangler dev did not start:\n${log.slice(-3000)}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  project.provide("liveUrl", url);
  project.provide("tokenSecret", DEV_TOKEN_SECRET);
  project.provide("local", true);
  project.provide("persistDir", dir);
  return async () => {
    const pid = child?.pid;
    if (pid) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        /* already gone */
      }
      await new Promise((r) => setTimeout(r, 800));
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* exited cleanly */
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  };
}
