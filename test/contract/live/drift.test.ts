/**
 * Keeps the vendored worker files honest:
 *  - src/lib/open-house/{protocol,codes}.ts (the app's shared copies, spec §5) must equal the
 *    vendored worker files byte for byte;
 *  - every vendored file must equal its live/src original (on main since #14; required, not
 *    skipped, so deleting live/ can't turn the check off), so a worker-side contract change fails
 *    here until the copies (and this app) are updated.
 * Refresh: scripts/sync-live-contract.sh [git-ref].
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const root = path.resolve(__dirname, "../../..");
const vendored = (f: string) => readFileSync(path.join(__dirname, `${f}.ts`), "utf8");
const LIVE = path.join(root, "live/src");

describe("vendored live contract", () => {
  it.each(["protocol", "codes"])("src/lib/open-house/%s.ts equals the vendored worker copy", (f) => {
    expect(readFileSync(path.join(root, `src/lib/open-house/${f}.ts`), "utf8")).toBe(vendored(f));
  });

  it("live/src exists (the worker is in this repo)", () => {
    expect(existsSync(LIVE)).toBe(true);
  });

  it.each(["dealer", "ticket", "protocol", "codes"])("test/contract/live/%s.ts equals its live/src original", (f) => {
    expect(vendored(f)).toBe(readFileSync(path.join(LIVE, `${f}.ts`), "utf8"));
  });
});
