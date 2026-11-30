/**
 * In-memory OpenHouseRepo with the Prisma repo's semantics (unique codes, unique (openHouseId,
 * seq), the completedAt results gate, upsert on (openHouseGameId, playerKey)). The real SQL is
 * exercised by src/lib/open-house/__tests__/open-house.pg.test.ts against a local Postgres.
 */
import type { DealRow, OpenHouseRepo, OpenHouseRow, OpenHouseStatus, ResultsGameWrite, ResultsWrite } from "@/lib/open-house/repo";
import type { DealHouse } from "@/lib/listing-fetch";
import { buildMapBlock } from "@/lib/map";

export interface FakeListing {
  id: string;
  state: string;
  city: string;
  listPrice: number | null;
  playable: boolean;
  streetAddress: string;
  lat: number | null;
  lng: number | null;
}

export function listing(i: number, over: Partial<FakeListing> = {}): FakeListing {
  const states = ["TX", "CA", "NY", "FL", "WA", "CO", "IL", "GA", "OR", "AZ"];
  return {
    id: `lst_${String(i).padStart(3, "0")}`,
    state: states[i % states.length],
    city: `City${i}`,
    listPrice: 400_000 + i * 1_111,
    playable: true,
    streetAddress: `${100 + i} Secret Lane`,
    lat: 30.12345 + i / 1000,
    lng: -97.54321 - i / 1000,
    ...over,
  };
}

const p2002 = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });

export interface FakeGame {
  id: string;
  playerKey: string;
  userId: string | null;
  openHouseGameId: string;
  totalScore: number;
  totalRounds: number;
  gameType: string;
  completedAt: Date;
  aggregates: ResultsGameWrite["aggregates"];
}

export function fakeRepo(opts: { listings?: FakeListing[]; users?: Record<string, string>; daily?: string[] } = {}) {
  const listings = new Map((opts.listings ?? Array.from({ length: 40 }, (_, i) => listing(i))).map((l) => [l.id, l]));
  const users = new Map(Object.entries(opts.users ?? {}));
  const openHouses = new Map<string, OpenHouseRow & { settings: unknown; lastActiveAt: Date; createdAt: Date }>();
  const deals = new Map<string, DealRow & { standings: unknown }>();
  const games: FakeGame[] = [];
  const rounds: (ResultsGameWrite["rounds"][number] & { gameId: string })[] = [];
  const calls = { createOpenHouse: 0, pickPool: [] as string[][], dailyDates: [] as string[][] };
  let failCodes = 0;
  let n = 0;

  const toHouse = (l: FakeListing): DealHouse => ({
    listing: {
      id: l.id,
      neighborhood: null,
      city: l.city,
      state: l.state,
      beds: 3,
      baths: 2,
      sqft: 1800,
      lotSqft: null,
      yearBuilt: 1999,
      yearSold: null,
      homeType: "single_family",
      photos: [{ url: `https://photos.example/${l.id}/0.jpg`, thumbnailUrl: null, caption: null }],
      map: buildMapBlock(l.lat, l.lng),
    },
    answer: l.listPrice ?? 0,
    streetAddress: l.streetAddress,
    exact: l.lat != null && l.lng != null ? { lat: l.lat, lng: l.lng } : null,
  });

  const repo: OpenHouseRepo = {
    async createOpenHouse(d) {
      calls.createOpenHouse++;
      if (failCodes > 0) {
        failCodes--;
        throw p2002();
      }
      if (openHouses.has(d.code)) throw p2002();
      const row = { id: `oh_${++n}`, code: d.code, hostKey: d.hostKey, createdByUserId: d.createdByUserId, status: "lobby", expiresAt: d.expiresAt, settings: d.settings, lastActiveAt: new Date(), createdAt: new Date() };
      openHouses.set(d.code, row);
      return { id: row.id, code: row.code };
    },
    async findOpenHouse(code) {
      const r = openHouses.get(code);
      return r ? { id: r.id, code: r.code, hostKey: r.hostKey, createdByUserId: r.createdByUserId, status: r.status, expiresAt: r.expiresAt } : null;
    },
    async username(id) {
      return users.get(id) ?? null;
    },
    async findDeal(openHouseId, seq) {
      return [...deals.values()].find((d) => d.openHouseId === openHouseId && d.seq === seq) ?? null;
    },
    async findDealById(id) {
      return deals.get(id) ?? null;
    },
    async usedListingIds(openHouseId) {
      return [...deals.values()].filter((d) => d.openHouseId === openHouseId).flatMap((d) => d.listingIds);
    },
    async incompleteDeals(openHouseId) {
      return [...deals.values()].filter((d) => d.openHouseId === openHouseId && !d.completedAt).map((d) => ({ id: d.id, listingIds: d.listingIds }));
    },
    async dailyListingIds(dates) {
      calls.dailyDates.push(dates);
      return opts.daily ?? [];
    },
    async pickPool(exclude, limit) {
      calls.pickPool.push(exclude);
      const ex = new Set(exclude);
      await Promise.resolve();
      return [...listings.values()].filter((l) => l.playable && l.listPrice != null && !ex.has(l.id)).slice(0, limit).map((l) => ({ id: l.id, state: l.state }));
    },
    async dealHouses(ids, o) {
      await Promise.resolve();
      return ids.map((id) => listings.get(id)).filter((l): l is FakeListing => !!l && (!o.playableOnly || (l.playable && l.listPrice != null))).map(toHouse);
    },
    async createDeal(d) {
      await Promise.resolve();
      const oh = [...openHouses.values()].find((o) => o.id === d.openHouseId)!;
      if ([...deals.values()].some((x) => x.openHouseId === d.openHouseId && x.seq === d.seq)) throw p2002();
      deals.set(d.id, { ...d, code: oh.code, startedAt: new Date(), completedAt: null, standings: null });
    },
    async setStatus(openHouseId, status: OpenHouseStatus, at) {
      const oh = [...openHouses.values()].find((o) => o.id === openHouseId);
      if (!oh || oh.status === "expired") return;
      oh.status = status;
      oh.lastActiveAt = at;
      if (status === "expired") oh.expiresAt = at;
    },
    async listingLocales(ids) {
      return new Map(ids.map((id) => listings.get(id)).filter((l): l is FakeListing => !!l).map((l) => [l.id, { city: l.city, state: l.state }]));
    },
    async existingUserIds(ids) {
      return new Set(ids.filter((id) => users.has(id)));
    },
    async persistResults(w: ResultsWrite) {
      const d = deals.get(w.dealId)!;
      if (d.completedAt) return false;
      d.completedAt = w.completedAt;
      d.standings = w.standings;
      for (const g of w.games) {
        let row = games.find((x) => x.openHouseGameId === w.dealId && x.playerKey === g.playerKey);
        if (!row) {
          row = { id: `g_${++n}`, playerKey: g.playerKey, userId: g.userId, openHouseGameId: w.dealId, totalScore: g.totalScore, totalRounds: g.totalRounds, gameType: "openhouse", completedAt: w.completedAt, aggregates: g.aggregates };
          games.push(row);
        }
        for (const r of g.rounds) if (!rounds.some((x) => x.gameId === row!.id && x.roundNumber === r.roundNumber)) rounds.push({ ...r, gameId: row.id });
      }
      const oh = [...openHouses.values()].find((o) => o.id === w.openHouseId);
      if (oh && oh.status !== "expired") oh.status = "finished";
      return true;
    },
    async staleStagingDeals(before, limit) {
      return [...deals.values()]
        .filter((d) => (d.settings as { env?: string })?.env === "staging" && d.startedAt < before)
        .slice(0, limit)
        .map((d) => ({ id: d.id, listingIds: d.listingIds, completedAt: d.completedAt }));
    },
    async deleteDeals(ids) {
      let k = 0;
      for (const id of ids) if (deals.delete(id)) k++;
      return k;
    },
    async deleteStaleStagingOpenHouses(before, limit) {
      const victims = [...openHouses.values()].filter((o) => (o.settings as { env?: string })?.env === "staging" && o.createdAt < before).slice(0, limit);
      for (const o of victims) {
        openHouses.delete(o.code);
        for (const [id, d] of deals) if (d.openHouseId === o.id) deals.delete(id); // cascade
      }
      return victims.length;
    },
  };

  return {
    repo,
    listings,
    users,
    openHouses,
    deals,
    games,
    rounds,
    calls,
    failNextCodes(k: number) {
      failCodes = k;
    },
    /** Seed an open house directly (tests of the internal routes). */
    seedOpenHouse(code: string, over: Partial<OpenHouseRow & { settings: unknown; createdAt: Date }> = {}) {
      const row = { id: `oh_${++n}`, code, hostKey: "a:" + "0".repeat(32), createdByUserId: null, status: "lobby", expiresAt: new Date(Date.now() + 86_400_000), settings: {} as unknown, lastActiveAt: new Date(), createdAt: new Date(), ...over };
      openHouses.set(code, row);
      return row;
    },
  };
}
export type FakeRepo = ReturnType<typeof fakeRepo>;
