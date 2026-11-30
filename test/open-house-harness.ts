/** Shared helpers for the Open House route tests. */
import { vi } from "vitest";
import { NextRequest } from "next/server";
import { signInternal } from "@/lib/open-house/internal-auth";

export const INTERNAL_SECRET = "internal-test-secret-0123456789abcdef-xyz";
export const TOKEN_SECRET = "token-test-secret-0123456789abcdef-abcdefgh";
export const AUTH_SECRET = "auth-test-secret-0123456789abcdef";

export function stubOpenHouseEnv(over: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = {
    FEATURE_OPEN_HOUSE: "1",
    OPEN_HOUSE_INTERNAL_SECRET: INTERNAL_SECRET,
    OPEN_HOUSE_TOKEN_SECRET: TOKEN_SECRET,
    OPEN_HOUSE_WS_URL: "wss://live.example.test",
    AUTH_SECRET,
    STAFF_FLAG_TOKEN: undefined,
    VERCEL_ENV: "production",
    ...over,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v as string);
}

export function signedReq(
  path: string,
  payload: unknown,
  o: { secret?: string; nowMs?: number; ts?: number; signature?: string | null; timestamp?: string | null; cookie?: string; rawBody?: string } = {},
): NextRequest {
  const body = o.rawBody ?? JSON.stringify(payload);
  const ts = o.ts ?? Math.floor((o.nowMs ?? Date.now()) / 1000);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const sig = o.signature === undefined ? signInternal(o.secret ?? INTERNAL_SECRET, ts, body) : o.signature;
  const tsh = o.timestamp === undefined ? String(ts) : o.timestamp;
  if (sig !== null) headers["x-oh-signature"] = sig;
  if (tsh !== null) headers["x-oh-timestamp"] = tsh;
  if (o.cookie) headers.cookie = o.cookie;
  return new NextRequest(`http://localhost${path}`, { method: "POST", body, headers });
}

export function jsonReq(path: string, method: string, body?: unknown, cookie?: string): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  return new NextRequest(`http://localhost${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

/** Decode a JWT payload without verifying (the contract test verifies with the worker's code). */
export function jwtClaims(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
}
