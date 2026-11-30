/**
 * Oracle closure for live Open House rounds (spec §8, §9.2): while a listing is in a live game
 * (`oh:active:{id}` exists), /api/score refuses to score it and /api/saved + /api/saved/migrate
 * store it without a price, so nobody can look up the answer mid-round.
 *
 * Inactive while FEATURE_OPEN_HOUSE is off: returns null WITHOUT touching the store, so the
 * guarded routes run exactly their previous code path (and make no Upstash call). With the flag
 * on but no store configured, nothing can be live (the deal needs the store), so it also
 * returns null. A store error throws: the caller fails closed.
 */
import { openHouseServerOn } from "@/lib/open-house/config";
import { getOpenHouseStore } from "@/lib/open-house/store";

/** 409 like the existing "can't score this listing" contract: free play swaps in another home. */
export const IN_LIVE_GAME = { error: "in_live_game" } as const;

export async function liveOpenHouseListings(
  listingIds: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<Set<string> | null> {
  if (!openHouseServerOn(env) || listingIds.length === 0) return null;
  const store = getOpenHouseStore(env);
  if (!store) return null;
  return store.activeListings([...new Set(listingIds)]);
}
