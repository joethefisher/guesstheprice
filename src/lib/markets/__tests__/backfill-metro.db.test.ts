/**
 * Integration tests for the metro backfill + persist against a REAL, LOCAL
 * Postgres. Skipped unless M2_TEST_DATABASE_URL is set (CI has no database).
 *
 *   M2_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:54340/m2_test \
 *     npx vitest run src/lib/markets/__tests__/backfill-metro.db.test.ts
 *
 * The database must already be migrated to this branch (prisma migrate
 * deploy). The suite TRUNCATEs "Listing" (CASCADE) and creates/drops a
 * scratch schema, so it refuses unless BOTH the host is localhost/127.0.0.1
 * AND the database name contains test, local or rehearsal.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { enforceReadOnly, runMetroBackfill, writeChanges } from "../backfill-metro-run";
import { planMetroBatch, type MetroRow } from "../backfill-metro";
import { resolveMetro } from "../metros";
import { persistOne } from "../../ingestion/stages/persist";
import type { MirroredListing } from "../../ingestion/types";

const URL_ = process.env.M2_TEST_DATABASE_URL;

/** The TRUNCATE guard: both conditions, never either. Its tests below run without a database. */
function assertLocalTestDb(url: string) {
  const u = new URL(url);
  const host = u.hostname;
  const dbName = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`M2_TEST_DATABASE_URL must point at a local database, got host ${host}`);
  }
  if (!/test|local|rehearsal/i.test(dbName)) {
    throw new Error(
      `M2_TEST_DATABASE_URL database name must contain test, local or rehearsal, got "${dbName}"`,
    );
  }
}

describe("assertLocalTestDb (the TRUNCATE guard)", () => {
  it("accepts a local host with a test database name", () => {
    expect(() => assertLocalTestDb("postgresql://postgres@127.0.0.1:54340/m2_test")).not.toThrow();
    expect(() => assertLocalTestDb("postgresql://postgres@localhost:5432/pricetag_local")).not.toThrow();
    expect(() => assertLocalTestDb("postgresql://postgres@127.0.0.1:5432/m2_rehearsal")).not.toThrow();
  });

  it("refuses a local host whose database name isn't a test database", () => {
    expect(() => assertLocalTestDb("postgresql://postgres@127.0.0.1:5432/postgres")).toThrow(/database name/);
    expect(() => assertLocalTestDb("postgresql://postgres@localhost:5432/pricetag")).toThrow(/database name/);
  });

  it("refuses a remote host even with a test-looking database name", () => {
    expect(() => assertLocalTestDb("postgresql://u:p@db.example.supabase.co:5432/m2_test")).toThrow(/local database/);
  });
});

// Representative address mix (prod-like): metro cores, ZIP-only matches,
// name clashes across states, unmapped cities, unplayable rows.
const MIX: Array<[city: string, state: string, zip: string | null, weight: number]> = [
  ["Brooklyn", "NY", "11215", 40],
  ["New York", "NY", "10022", 30],
  ["Ny", "NY", "10001", 3],
  ["Astoria", "NY", "11102", 6],
  ["Floral Park", "NY", "11001", 4],
  ["Floral Park", "NY", "11004", 2],
  ["Buffalo", "NY", "14201", 12],
  ["Albany", "NY", "12203", 9],
  ["Los Angeles", "CA", "90012", 35],
  ["Woodland Hills", "CA", "91364", 8],
  ["Glendale", "CA", "91203", 6],
  ["San Francisco", "CA", "94110", 20],
  ["Newark", "CA", "94560", 4],
  ["San Jose", "CA", "95112", 15],
  ["Stockton", "CA", "95204", 11],
  ["Fresno", "CA", "93701", 9],
  ["Glendale", "AZ", "85301", 7],
  ["Phoenix", "AZ", "85004", 25],
  ["Flagstaff", "AZ", "86001", 5],
  ["Newark", "NJ", "07102", 6],
  ["Charlotte", "NC", "28202", 22],
  ["Asheville", "NC", "28801", 10],
  ["Des Moines", "IA", "50309", 12],
  ["Austin", "TX", "78701", 18],
  ["Nashville", "TN", "37203", 16],
  ["Knoxville", "TN", "37902", 8],
  ["Denver", "CO", "80202", 14],
  ["Boise", "ID", null, 5],
];

async function seed(db: PrismaClient): Promise<number> {
  await db.$executeRawUnsafe(`TRUNCATE "Listing" CASCADE`);
  const data = [];
  let i = 0;
  for (const [city, state, zip, w] of MIX) {
    for (let k = 0; k < w; k++, i++) {
      data.push({
        externalId: `m2-${i}`,
        source: "seed",
        streetAddress: `${i} Test St`,
        city,
        state,
        zipCode: zip,
        beds: 3,
        baths: 2,
        soldPrice: 500_000,
        listPrice: i % 17 === 0 ? null : 600_000, // some unplayable
        qualityScore: i % 11 === 0 ? 40 : 80, // some unplayable
      });
    }
  }
  await db.listing.createMany({ data });
  return data.length;
}

async function allRows(db: PrismaClient) {
  return db.$queryRaw<Array<MetroRow & { xmin: string }>>`
    SELECT id, city, state, "zipCode", metro, true AS playable, xmin::text AS xmin FROM "Listing" ORDER BY id`;
}

describe.skipIf(!URL_)("backfill-metro + persist on a local Postgres", () => {
  let db: PrismaClient;
  let total = 0;
  let expectedWrites = 0;

  beforeAll(async () => {
    assertLocalTestDb(URL_!);
    db = new PrismaClient({ datasources: { db: { url: URL_! } } });
    total = await seed(db);
    expectedWrites = (await allRows(db)).filter((r) => resolveMetro(r) !== null).length;
  });

  afterAll(async () => {
    await db?.$disconnect();
  });

  describe("dry run vs apply, idempotency, resumability", () => {
    beforeAll(async () => {
      await db.$executeRawUnsafe(`UPDATE "Listing" SET metro = NULL`);
    });

    it("dry run: read-only, reports every planned write, writes nothing", async () => {
      const before = await allRows(db);
      const res = await runMetroBackfill(db, { apply: false, batchSize: 50 });
      expect(res.readOnlyVerified).toBe(true);
      expect(res.columnPresent).toBe(true);
      expect(res.complete).toBe(true);
      expect(res.batches).toBe(Math.ceil(total / 50));
      expect(res.tally.scanned).toBe(total);
      expect(res.tally.set).toBe(expectedWrites);
      expect(res.tally.moved + res.tally.cleared).toBe(0);
      expect(res.tally.after.get("nyc")?.rows).toBe(40 + 30 + 3 + 6 + 2);
      expect(res.tally.after.get("phoenix")?.rows).toBe(25 + 7);
      expect(res.written).toBe(0);
      const after = await allRows(db);
      expect(after).toEqual(before); // same metro (all NULL) and same xmin: no row was rewritten
    });

    it("the read-only transaction makes Postgres reject a write", async () => {
      await expect(
        db.$transaction(async (tx) => {
          await enforceReadOnly(tx);
          await tx.$executeRawUnsafe(`UPDATE "Listing" SET metro = 'nyc'`);
        }),
      ).rejects.toThrow(/read-only transaction/);
      const n = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Listing" WHERE metro IS NOT NULL`;
      expect(n[0].n).toBe(0);
    });

    let partialWritten = 0;
    let partialCursor: string | null = null;

    it("apply, interrupted after 3 batches: writes only those batches and reports a resume cursor", async () => {
      const logs: string[] = [];
      const res = await runMetroBackfill(db, { apply: true, batchSize: 50, maxBatches: 3, log: (l) => logs.push(l) });
      expect(res.complete).toBe(false);
      expect(res.batches).toBe(3);
      expect(res.tally.scanned).toBe(150);
      const rows = await allRows(db);
      const first150 = rows.slice(0, 150);
      expect(res.lastCursor).toBe(first150[149].id);
      expect(res.written).toBe(first150.filter((r) => resolveMetro(r) !== null).length);
      expect(rows.slice(150).every((r) => r.metro === null)).toBe(true);
      expect(logs).toHaveLength(3);
      expect(logs[2]).toMatch(new RegExp(`cursor ${res.lastCursor}$`));
      partialWritten = res.written;
      partialCursor = res.lastCursor;
    });

    it("resume with --after: finishes exactly the remainder", async () => {
      const res = await runMetroBackfill(db, { apply: true, batchSize: 50, after: partialCursor });
      expect(res.complete).toBe(true);
      expect(res.tally.scanned).toBe(total - 150);
      expect(partialWritten + res.written).toBe(expectedWrites);
      expect(res.skipped).toBe(0);
      for (const r of await allRows(db)) expect(r.metro).toBe(resolveMetro(r));
    });

    it("second full run writes 0 and rewrites no row (xmin unchanged)", async () => {
      const before = await allRows(db);
      const res = await runMetroBackfill(db, { apply: true, batchSize: 50 });
      expect(res.complete).toBe(true);
      expect(res.tally.scanned).toBe(total);
      expect(res.written).toBe(0);
      expect(res.tally.set + res.tally.moved + res.tally.cleared).toBe(0);
      expect(await allRows(db)).toEqual(before);
    });

    it("re-running from the start after an interruption also converges (no --after needed)", async () => {
      await db.$executeRawUnsafe(`UPDATE "Listing" SET metro = NULL`);
      const a = await runMetroBackfill(db, { apply: true, batchSize: 64, maxBatches: 2 });
      const b = await runMetroBackfill(db, { apply: true, batchSize: 64 });
      expect(a.written + b.written).toBe(expectedWrites);
      expect(b.tally.scanned).toBe(total);
      const c = await runMetroBackfill(db, { apply: true, batchSize: 64 });
      expect(c.written).toBe(0);
    });

    it("a map change rewrites ONLY the rows whose metro moved (others keep their xmin)", async () => {
      // Simulate stale values from an older map: a wrong metro, an unknown id, a metro on an unmapped city.
      const rows = await allRows(db);
      const sf = rows.find((r) => r.city === "San Francisco")!;
      const stockton = rows.find((r) => r.city === "Stockton")!;
      const denver = rows.find((r) => r.city === "Denver")!;
      await db.$executeRaw`UPDATE "Listing" SET metro = 'la' WHERE id = ${sf.id}`;
      await db.$executeRaw`UPDATE "Listing" SET metro = 'sf-bay' WHERE id = ${stockton.id}`;
      await db.$executeRaw`UPDATE "Listing" SET metro = 'old-metro' WHERE id = ${denver.id}`;
      const before = new Map((await allRows(db)).map((r) => [r.id, r.xmin]));

      const res = await runMetroBackfill(db, { apply: true, batchSize: 50 });
      expect(res.written).toBe(3);
      expect(res.tally.moved).toBe(2);
      expect(res.tally.cleared).toBe(1);
      expect(Object.fromEntries(res.tally.transitions)).toEqual({
        "la → sf-bay": 1,
        "sf-bay → (no metro)": 1,
        "old-metro → denver": 1,
      });
      const after = await allRows(db);
      const rewritten = after.filter((r) => r.xmin !== before.get(r.id)).map((r) => r.id).sort();
      expect(rewritten).toEqual([sf.id, stockton.id, denver.id].sort());
      for (const r of after) expect(r.metro).toBe(resolveMetro(r));
    });

    it("the write is guarded: a row whose address changed after the read is skipped, not overwritten", async () => {
      const [r] = await db.$queryRaw<MetroRow[]>`
        SELECT id, city, state, "zipCode", metro, true AS playable FROM "Listing" WHERE city = 'Brooklyn' LIMIT 1`;
      await db.$executeRaw`UPDATE "Listing" SET metro = NULL WHERE id = ${r.id}`;
      const plan = planMetroBatch([{ ...r, metro: null }]);
      expect(plan).toHaveLength(1);
      // Concurrent ingest moved the row before the write landed.
      await db.$executeRaw`UPDATE "Listing" SET city = 'Albany', "zipCode" = '12203' WHERE id = ${r.id}`;
      expect(await writeChanges(db, plan)).toBe(0);
      const [now] = await db.$queryRaw<{ metro: string | null }[]>`SELECT metro FROM "Listing" WHERE id = ${r.id}`;
      expect(now.metro).toBeNull();
      await db.$executeRaw`UPDATE "Listing" SET city = 'Brooklyn', "zipCode" = '11215', metro = 'nyc' WHERE id = ${r.id}`;
    });
  });

  describe("before the migration (column absent)", () => {
    const SCHEMA = "m2_premigration";
    let pre: PrismaClient;

    beforeAll(async () => {
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
      await db.$executeRawUnsafe(`CREATE SCHEMA ${SCHEMA}`);
      // The pre-M2 shape of the columns the backfill reads.
      await db.$executeRawUnsafe(`
        CREATE TABLE ${SCHEMA}."Listing" AS
        SELECT id, city, state, "zipCode", "isActive", "qualityScore", "listPrice" FROM public."Listing"`);
      const u = new URL(URL_!);
      u.searchParams.set("schema", SCHEMA);
      pre = new PrismaClient({ datasources: { db: { url: u.toString() } } });
    });

    afterAll(async () => {
      await pre?.$disconnect();
      await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    });

    it("dry run works and treats every stored metro as NULL", async () => {
      const res = await runMetroBackfill(pre, { apply: false });
      expect(res.columnPresent).toBe(false);
      expect(res.readOnlyVerified).toBe(true);
      expect(res.complete).toBe(true);
      expect(res.tally.scanned).toBe(total);
      expect(res.tally.set).toBe(expectedWrites);
    });

    it("--apply refuses", async () => {
      await expect(runMetroBackfill(pre, { apply: true })).rejects.toThrow(/refusing --apply: Listing.metro does not exist/);
    });
  });

  describe("persistOne writes metro + lastSeenAt on create and update", () => {
    const T1 = new Date("2026-12-01T10:00:00.000Z");
    const T2 = new Date("2026-12-08T10:00:00.000Z");

    function mirrored(over: Partial<MirroredListing>): MirroredListing {
      const photos = [0, 1, 2].map((i) => ({
        url: `https://cdn.example/${i}.jpg`,
        thumbnailUrl: `https://cdn.example/${i}_t.jpg`,
        sourceUrl: `https://src.example/${i}.jpg`,
        ordering: i,
      }));
      return {
        externalId: "m2-persist-1",
        source: "realtor",
        streetAddress: "9 Persist Ave",
        city: "Woodland Hills",
        state: "CA",
        zipCode: "91364",
        beds: 4,
        baths: 3,
        listPrice: 1_400_000,
        soldPrice: 1_000_000,
        qualityScore: 82,
        photos,
        ...over,
      } as MirroredListing;
    }

    it("create sets both; update refreshes lastSeenAt and keeps metro on the stored address", async () => {
      expect(await persistOne(mirrored({}), db, () => T1)).toBe(true);
      const created = await db.listing.findUniqueOrThrow({ where: { externalId: "m2-persist-1" } });
      expect(created.metro).toBe("la");
      expect(created.lastSeenAt).toEqual(T1);

      // Simulate a stale metro (older map), then re-ingest with a payload that claims another state.
      await db.listing.update({ where: { id: created.id }, data: { metro: null } });
      expect(await persistOne(mirrored({ city: "Phoenix", state: "AZ", zipCode: "85004", listPrice: 1_450_000 }), db, () => T2)).toBe(true);
      const row = await db.listing.findUniqueOrThrow({ where: { externalId: "m2-persist-1" }, include: { photos: true } });
      expect(row.city).toBe("Woodland Hills"); // update never rewrites the address
      expect(row.metro).toBe("la");
      expect(row.lastSeenAt).toEqual(T2);
      expect(row.listPrice).toBe(1_450_000);
      expect(row.photos).toHaveLength(3);

      // And the backfill agrees with what persist wrote.
      const res = await runMetroBackfill(db, { apply: false });
      expect(res.tally.set + res.tally.moved + res.tally.cleared).toBe(0);
    });
  });
});
