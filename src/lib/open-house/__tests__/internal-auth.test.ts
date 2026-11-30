/**
 * The internal-route signature check must be the worker's verifyInternalHmac (format, ±60 s,
 * constant-time). The byte-for-byte parity with the worker's WebCrypto signer is in the
 * contract test (test/contract/live/http-dealer.contract.test.ts).
 */
import { describe, it, expect, vi } from "vitest";

const h = vi.hoisted(() => ({ tse: 0 }));
vi.mock("node:crypto", async (orig) => {
  const real = await orig<typeof import("node:crypto")>();
  return {
    ...real,
    default: real,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      h.tse++;
      return real.timingSafeEqual(a, b);
    },
  };
});

import { HMAC_WINDOW_S, signInternal, verifyInternalSignature } from "../internal-auth";

const S = "k".repeat(40);
const now = 1_800_000_000_000;
const ts = now / 1000;
const body = JSON.stringify({ code: "K7Q4XM", seq: 1 });

describe("verifyInternalSignature", () => {
  it("accepts hex HMAC-SHA256 of `${ts}.${body}` within ±60 s", () => {
    const sig = signInternal(S, ts, body);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyInternalSignature(S, String(ts), sig, body, now)).toBe(true);
    expect(verifyInternalSignature(S, String(ts - HMAC_WINDOW_S), signInternal(S, ts - 60, body), body, now)).toBe(true);
    expect(verifyInternalSignature(S, String(ts + HMAC_WINDOW_S), signInternal(S, ts + 60, body), body, now)).toBe(true);
    expect(verifyInternalSignature(S, String(ts - 61), signInternal(S, ts - 61, body), body, now)).toBe(false);
    expect(verifyInternalSignature(S, String(ts + 61), signInternal(S, ts + 61, body), body, now)).toBe(false);
  });

  it("rejects a wrong secret, a changed body or timestamp, and malformed headers", () => {
    const sig = signInternal(S, ts, body);
    expect(verifyInternalSignature("x".repeat(40), String(ts), sig, body, now)).toBe(false);
    expect(verifyInternalSignature(S, String(ts), sig, body + " ", now)).toBe(false);
    expect(verifyInternalSignature(S, String(ts + 1), sig, body, now)).toBe(false);
    for (const bad of [null, "", "zz", sig.toUpperCase(), sig.slice(1), sig + "0"]) expect(verifyInternalSignature(S, String(ts), bad, body, now)).toBe(false);
    for (const badTs of [null, "", "-1", "1e9", " 1", "1234567890123"]) expect(verifyInternalSignature(S, badTs, sig, body, now)).toBe(false);
  });

  it("compares with crypto.timingSafeEqual (constant time), and only for well-formed input", () => {
    h.tse = 0;
    const sig = signInternal(S, ts, body);
    verifyInternalSignature(S, String(ts), sig, body, now); // match
    verifyInternalSignature(S, String(ts), "0".repeat(64), body, now); // same length, mismatch
    expect(h.tse).toBe(2);
    verifyInternalSignature(S, String(ts), "short", body, now); // refused by the format check first
    verifyInternalSignature(S, String(ts - 3600), sig, body, now); // refused by the window first
    expect(h.tse).toBe(2);
  });
});
