/**
 * Runtime dependencies of the Open House routes, in one place so route tests swap in the
 * in-memory repo and store (vi.mock("@/lib/open-house/deps")).
 */
import { prisma } from "@/lib/db";
import { prismaRepo, type OpenHouseRepo } from "@/lib/open-house/repo";
import { getOpenHouseStore, type OpenHouseStore } from "@/lib/open-house/store";

export interface OpenHouseDeps {
  repo: OpenHouseRepo;
  /** null when Upstash isn't configured. */
  store: OpenHouseStore | null;
  now: () => number;
}

export function openHouseDeps(): OpenHouseDeps {
  return { repo: prismaRepo(prisma), store: getOpenHouseStore(), now: Date.now };
}
