import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { persistOne } from "../stages/persist";
import type { MirroredListing } from "../types";

const NOW = new Date("2026-11-30T12:00:00.000Z");

function listing(over: Partial<MirroredListing> = {}): MirroredListing {
  const photo = (i: number) => ({
    url: `https://cdn.example/${i}.jpg`,
    thumbnailUrl: `https://cdn.example/${i}_t.jpg`,
    sourceUrl: `https://src.example/${i}.jpg`,
    width: 1600,
    height: 1067,
    mirroredWidth: 1600,
    mirroredHeight: 1067,
    ordering: i,
  });
  return {
    externalId: "ext-1",
    source: "realtor",
    streetAddress: "1 Main St",
    neighborhood: null,
    city: "Brooklyn",
    state: "NY",
    zipCode: "11215",
    latitude: null,
    longitude: null,
    beds: 3,
    baths: 2,
    sqft: 1500,
    lotSqft: null,
    yearBuilt: 1920,
    homeType: "single_family",
    listPrice: 1_250_000,
    soldPrice: 900_000,
    soldDate: null,
    qualityScore: 80,
    photos: [photo(0), photo(1), photo(2)],
    ...over,
  } as unknown as MirroredListing;
}

type Existing = { id: string; city: string; state: string; zipCode: string | null } | null;

function mockPrisma(existing: Existing) {
  const upsert = vi.fn(async (args: unknown) => args);
  const tx = {
    listing: { findUnique: vi.fn(async () => existing), upsert },
    photo: { deleteMany: vi.fn(async () => ({ count: 0 })) },
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;
  return { prisma, tx, upsert };
}

type UpsertArgs = {
  create: Record<string, unknown>;
  update: Record<string, unknown>;
};

describe("persistOne: market modes (metro + lastSeenAt)", () => {
  it("sets metro and lastSeenAt on create AND update for a new listing", async () => {
    const { prisma, upsert } = mockPrisma(null);
    expect(await persistOne(listing(), prisma, () => NOW)).toBe(true);
    const args = upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.create.metro).toBe("nyc");
    expect(args.create.lastSeenAt).toEqual(NOW);
    expect(args.update.metro).toBe("nyc");
    expect(args.update.lastSeenAt).toEqual(NOW);
    expect(args.update.updatedAt).toEqual(NOW);
  });

  it("resolves by ZIP whatever the city label (junk 'Ny' in 10001 → nyc)", async () => {
    const { prisma, upsert } = mockPrisma(null);
    await persistOne(listing({ city: "Ny", zipCode: "10001" }), prisma, () => NOW);
    expect((upsert.mock.calls[0][0] as UpsertArgs).create.metro).toBe("nyc");
  });

  it("an existing row's metro follows its STORED address (update never rewrites city/state/zip)", async () => {
    // Stored: Glendale, CA → la. Incoming payload claims Glendale, AZ (→ phoenix).
    const { prisma, tx, upsert } = mockPrisma({ id: "row1", city: "Glendale", state: "CA", zipCode: "91203" });
    await persistOne(listing({ city: "Glendale", state: "AZ", zipCode: "85301" }), prisma, () => NOW);
    const args = upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.update.metro).toBe("la");
    expect(args.update.lastSeenAt).toEqual(NOW);
    expect(args.update).not.toHaveProperty("city");
    expect(tx.photo.deleteMany).toHaveBeenCalledWith({ where: { listingId: "row1" } });
    expect(tx.listing.findUnique).toHaveBeenCalledWith({
      where: { externalId: "ext-1" },
      select: { id: true, city: true, state: true, zipCode: true },
    });
  });

  it("writes metro = null (not undefined) for a city in no metro, so a stale value is cleared", async () => {
    const { prisma, upsert } = mockPrisma({ id: "row2", city: "Stockton", state: "CA", zipCode: "95204" });
    await persistOne(listing({ city: "Stockton", state: "CA", zipCode: "95204" }), prisma, () => NOW);
    const args = upsert.mock.calls[0][0] as UpsertArgs;
    expect(args.update.metro).toBeNull();
    expect(args.create.metro).toBeNull();
    expect(args.update.lastSeenAt).toEqual(NOW);
  });

  it("skips listings with fewer than 3 photos without touching the DB", async () => {
    const { prisma, upsert } = mockPrisma(null);
    const l = listing();
    expect(await persistOne({ ...l, photos: l.photos.slice(0, 2) } as MirroredListing, prisma, () => NOW)).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("defaults the clock to now", async () => {
    const { prisma, upsert } = mockPrisma(null);
    const before = Date.now();
    await persistOne(listing(), prisma);
    const seen = (upsert.mock.calls[0][0] as UpsertArgs).create.lastSeenAt as Date;
    expect(seen.getTime()).toBeGreaterThanOrEqual(before);
    expect(seen.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
