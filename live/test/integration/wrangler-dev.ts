/**
 * Start a local `wrangler dev` on 127.0.0.1 and wait for /health; stop() ends it and the workerd
 * it spawns. global-setup.ts starts the suite's; fuse-latency.test.ts a second one on a test-only
 * entry.
 */
import { spawn } from "node:child_process";

export interface WranglerDev {
  url: string;
  /** everything it printed so far (stdout + stderr) */
  log(): string;
  stop(): Promise<void>;
}

export async function startWranglerDev(o: { port: number; inspector: number; persistDir: string; entry?: string; vars?: Record<string, string>; logLevel?: string }): Promise<WranglerDev> {
  const args = ["dev", ...(o.entry ? [o.entry] : []), "--ip", "127.0.0.1", "--port", String(o.port), "--inspector-port", String(o.inspector), "--persist-to", o.persistDir, "--log-level", o.logLevel ?? "warn"];
  for (const [k, v] of Object.entries(o.vars ?? {})) args.push("--var", `${k}:${v}`);
  // detached: its own process group, so stop() ends wrangler AND the workerd it spawns
  const child = spawn("node_modules/.bin/wrangler", args, {
    cwd: new URL("../..", import.meta.url).pathname,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_PROXY: "127.0.0.1,localhost" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  const stop = async () => {
    const pid = child.pid;
    if (!pid) return;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      return; // already gone
    }
    await new Promise((r) => setTimeout(r, 800));
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* exited cleanly */
    }
  };
  const url = `http://127.0.0.1:${o.port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`wrangler dev did not start:\n${out.slice(-3000)}`);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { url, log: () => out, stop };
}
