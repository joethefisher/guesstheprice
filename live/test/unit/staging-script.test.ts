/**
 * scripts/staging-test.sh always closes workers.dev (review 2, finding 3). The script runs for real
 * (bash, in its own process group like a terminal job) with `npx` and `curl` stubbed: the stub
 * `wrangler deploy` is a node process that, like the real wrangler, handles SIGINT/TERM/HUP itself,
 * so a signal that reaches it stops the deploy. Signals go to the whole group, as a Ctrl-C at the
 * terminal does. A first signal during the test run, then more during the closing redeploy, must
 * still end with the URL closed and /health non-200; so must a failing test run.
 */
import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const LIVE = new URL("../..", import.meta.url).pathname;
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const NPX_STUB = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = process.env.STUB_DIR;
const log = (s) => fs.appendFileSync(path.join(dir, "log"), s + "\\n");
const [tool, cmd, ...rest] = process.argv.slice(2);
const what = tool === "wrangler" ? "deploy " + (rest.includes("--config") ? "public" : "closed") : "tests";
// like wrangler: its own signal handlers (a signal that reaches it ends it, ignored or not upstream)
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { log(what + " got " + sig); process.exit(130); });
log(what + " start");
const ms = Number(tool === "wrangler" ? process.env.STUB_DEPLOY_MS : process.env.STUB_TEST_MS);
setTimeout(() => {
  if (tool === "wrangler") fs.writeFileSync(path.join(dir, "state"), what === "deploy public" ? "public" : "closed");
  log(what + " done");
  process.exit(tool === "wrangler" ? 0 : Number(process.env.STUB_TEST_RC || 0));
}, ms);
`;
const CURL_STUB = `#!/usr/bin/env bash
[ "$(cat "$STUB_DIR/state" 2>/dev/null)" = public ] && printf 200 || printf 404
`;

function setup() {
  const d = mkdtempSync(join(tmpdir(), "gtp-staging-sh-"));
  dirs.push(d);
  mkdirSync(join(d, "live/scripts"), { recursive: true });
  mkdirSync(join(d, "bin"));
  copyFileSync(join(LIVE, "scripts/staging-test.sh"), join(d, "live/scripts/staging-test.sh"));
  copyFileSync(join(LIVE, "wrangler.toml"), join(d, "live/wrangler.toml"));
  writeFileSync(join(d, "bin/npx"), NPX_STUB);
  writeFileSync(join(d, "bin/curl"), CURL_STUB);
  chmodSync(join(d, "bin/npx"), 0o755);
  chmodSync(join(d, "bin/curl"), 0o755);
  writeFileSync(join(d, "state"), "closed");
  return d;
}

async function run(opts: { signals: { when: string; sig: NodeJS.Signals; times?: number }[]; testRc?: number }) {
  const d = setup();
  const child = spawn("bash", [join(d, "live/scripts/staging-test.sh")], {
    detached: true, // its own process group: signals to -pid reach every process in it, like a Ctrl-C
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PATH: `${join(d, "bin")}:${process.env.PATH}`, STUB_DIR: d, STAGING_URL: "https://stub.invalid", LIVE_TOKEN_SECRET: "x", STUB_DEPLOY_MS: "1500", STUB_TEST_MS: "4000", STUB_TEST_RC: String(opts.testRc ?? 0) },
  });
  let out = "";
  child.stdout.on("data", (b) => (out += b));
  child.stderr.on("data", (b) => (out += b));
  const exited = new Promise<number>((res) => child.on("exit", (code, sig) => res(code ?? (sig ? 128 : -1))));
  const log = () => (existsSync(join(d, "log")) ? readFileSync(join(d, "log"), "utf8") : "");
  for (const s of opts.signals) {
    const end = Date.now() + 15_000;
    while (!log().includes(s.when)) {
      if (Date.now() > end) throw new Error(`never saw "${s.when}"; log:\n${log()}\nout:\n${out}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    for (let i = 0; i < (s.times ?? 1); i++) {
      try {
        process.kill(-child.pid!, s.sig);
      } catch {
        /* group gone */
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  const rc = await exited;
  return { rc, state: readFileSync(join(d, "state"), "utf8"), log: log(), out };
}

describe.skipIf(process.platform === "win32")("staging-test.sh always closes workers.dev", () => {
  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)("%s during the test run, then three more during the closing redeploy: closed", async (sig, code) => {
    const r = await run({ signals: [{ when: "tests start", sig }, { when: "deploy closed start", sig, times: 3 }] });
    expect(r.state, r.out).toBe("closed");
    expect(r.rc, r.out).toBe(code);
    expect(r.log).toContain("deploy closed done");
    expect(r.log).not.toContain("deploy closed got"); // the redeploy never saw the signals
    expect(r.out).toContain("/health -> 404");
  }, 30_000);

  it("a failing test run closes too, with the test's exit status", async () => {
    const r = await run({ signals: [], testRc: 1 });
    expect(r.state, r.out).toBe("closed");
    expect(r.rc).toBe(1);
    expect(r.out).toContain("/health -> 404");
  }, 30_000);
});
