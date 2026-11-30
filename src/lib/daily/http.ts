import { NextResponse } from "next/server";
import { DailyHttpError } from "@/lib/daily/attempt";
import { DailySetError } from "@/lib/daily/set";

export const NO_STORE = { "cache-control": "no-store" } as const;

/** Maps daily-route failures to JSON responses. Never echoes internals. */
export function dailyErrorResponse(e: unknown): NextResponse {
  if (e instanceof DailyHttpError) {
    return NextResponse.json({ error: e.code, ...e.extra }, { status: e.status, headers: NO_STORE });
  }
  if (e instanceof DailySetError) {
    console.error(`[daily] set unavailable: ${e.code}`);
    return NextResponse.json({ error: "daily unavailable" }, { status: 503, headers: NO_STORE });
  }
  console.error("[daily] unexpected error", e instanceof Error ? e.message : e);
  return NextResponse.json({ error: "server error" }, { status: 500, headers: NO_STORE });
}

/** Parses an optional JSON body: empty = {}. Returns undefined on malformed JSON. */
export async function readJsonBody(req: Request): Promise<unknown | undefined> {
  const text = await req.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
