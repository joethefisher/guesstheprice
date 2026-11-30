import { describe, expect, it } from "vitest";
import {
  NO_METRO,
  addBatch,
  formatBackfillSummary,
  maskDbUrl,
  newTally,
  planMetroBatch,
  plannedWrites,
  type MetroRow,
  type SummaryMeta,
} from "../backfill-metro";
import { resolveMetro } from "../metros";

let seq = 0;
function row(city: string, state: string, zipCode: string | null, metro: string | null = null, playable = true): MetroRow {
  seq++;
  return { id: `c${String(seq).padStart(24, "0")}`, city, state, zipCode, metro, playable };
}

const rows: MetroRow[] = [
  row("Brooklyn", "NY", "11215"), // set → nyc
  row("Ny", "NY", "10001"), // junk label, ZIP → nyc
  row("Glendale", "CA", "91203"), // → la
  row("Glendale", "AZ", "85301"), // → phoenix
  row("Newark", "CA", "94560"), // → sf-bay
  row("Newark", "NJ", "07102", null, false), // → nyc? no: NYC is 5 boroughs only → null
  row("Floral Park", "NY", "11001"), // Nassau side → null
  row("Floral Park", "NY", "11004"), // Queens side → nyc
  row("Stockton", "CA", "95204"), // unmapped in a metro state
  row("Ames", "IA", "50010"), // unmapped, IA has no metro
  row("Los Angeles", "CA", "90012", "la"), // already correct
  row("Bakersfield", "CA", "93301", "la"), // stale → clear
  row("Oakland", "CA", "94607", "la"), // wrong → move to sf-bay
  row("Seattle", "WA", "98101", "bogus"), // unknown stored value → move to seattle
];

describe("planMetroBatch", () => {
  const changes = planMetroBatch(rows);

  it("plans a write only where the computed metro differs from the stored one", () => {
    const want = rows.filter((r) => resolveMetro(r) !== r.metro).map((r) => r.id);
    expect(changes.map((c) => c.id)).toEqual(want);
    expect(changes.find((c) => c.city === "Los Angeles")).toBeUndefined();
  });

  it("carries from/to and the address it was computed from", () => {
    const byCity = Object.fromEntries(changes.map((c) => [`${c.city},${c.state},${c.zipCode}`, c]));
    expect(byCity["Ny,NY,10001"]).toMatchObject({ from: null, to: "nyc" });
    expect(byCity["Newark,NJ,07102"]).toBeUndefined(); // null → null: no write
    expect(byCity["Floral Park,NY,11001"]).toBeUndefined();
    expect(byCity["Floral Park,NY,11004"]).toMatchObject({ from: null, to: "nyc" });
    expect(byCity["Bakersfield,CA,93301"]).toMatchObject({ from: "la", to: null });
    expect(byCity["Oakland,CA,94607"]).toMatchObject({ from: "la", to: "sf-bay" });
    expect(byCity["Seattle,WA,98101"]).toMatchObject({ from: "bogus", to: "seattle" });
  });

  it("is idempotent: after applying the plan, a second plan is empty", () => {
    const applied = rows.map((r) => {
      const c = changes.find((x) => x.id === r.id);
      return c ? { ...r, metro: c.to } : r;
    });
    expect(planMetroBatch(applied)).toEqual([]);
  });

  it("is resumable: applying any prefix leaves exactly the remainder to plan", () => {
    const half = new Set(changes.slice(0, 4).map((c) => c.id));
    const partial = rows.map((r) => {
      const c = changes.find((x) => x.id === r.id);
      return c && half.has(c.id) ? { ...r, metro: c.to } : r;
    });
    expect(planMetroBatch(partial).map((c) => c.id)).toEqual(changes.slice(4).map((c) => c.id));
  });
});

describe("tally", () => {
  const t = newTally();
  // Two batches, like the DB loop.
  addBatch(t, rows.slice(0, 7), planMetroBatch(rows.slice(0, 7)));
  addBatch(t, rows.slice(7), planMetroBatch(rows.slice(7)));

  it("counts set / move / clear / unchanged", () => {
    expect(t.scanned).toBe(rows.length);
    expect(t.playable).toBe(rows.length - 1);
    expect(t.set).toBe(6); // Brooklyn, Ny, Glendale CA, Glendale AZ, Newark CA, Floral Park 11004
    expect(t.moved).toBe(2); // Oakland la→sf-bay, Seattle bogus→seattle
    expect(t.cleared).toBe(1); // Bakersfield
    expect(t.unchanged).toBe(5); // Newark NJ, Floral Park 11001, Stockton, Ames, Los Angeles
    expect(plannedWrites(t)).toBe(9);
  });

  it("buckets every row by its computed metro, with playable counts", () => {
    expect(t.after.get("nyc")).toEqual({ rows: 3, playable: 3 });
    expect(t.after.get("la")).toEqual({ rows: 2, playable: 2 });
    expect(t.after.get(NO_METRO)).toEqual({ rows: 5, playable: 4 });
    expect(t.writesTo.get("nyc")).toBe(3);
    expect(t.writesTo.get("la")).toBe(1); // Glendale CA; Los Angeles was already la
    expect(t.writesTo.get(NO_METRO)).toBe(1);
  });

  it("records map transitions and unmapped values only in metro states", () => {
    expect(Object.fromEntries(t.transitions)).toEqual({
      "la → sf-bay": 1,
      "bogus → seattle": 1,
      [`la → ${NO_METRO}`]: 1,
    });
    const unmapped = [...t.unmapped.keys()].sort();
    expect(unmapped).toContain("CA|Stockton");
    expect(unmapped).toContain("CA|Bakersfield");
    expect(unmapped).toContain("NJ|Newark"); // NJ has a metro (philadelphia), so it's flagged
    expect(unmapped).not.toContain("IA|Ames");
  });
});

describe("formatBackfillSummary", () => {
  const t = newTally();
  addBatch(t, rows, planMetroBatch(rows));
  const meta: SummaryMeta = {
    mode: "dry-run",
    generatedAt: "2026-11-30T00:00:00.000Z",
    target: "postgresql://u:****@localhost:5432/db",
    readOnlyVerified: true,
    columnPresent: false,
    batchSize: 500,
    batches: 1,
    complete: true,
    startAfter: null,
    lastCursor: rows[rows.length - 1].id,
  };

  it("prints the read-only banner, the column state, the result and rows per metro", () => {
    const s = formatBackfillSummary(t, meta);
    expect(s).toContain("DRY RUN · READ ONLY transaction (transaction_read_only = on) · nothing written");
    expect(s).toContain("Listing.metro ABSENT");
    expect(s).toContain("would write 9 rows: set 6 · move 2 · clear 1 · unchanged 5");
    expect(s).toMatch(/\n {2}nyc +3 +3 +3\n/);
    expect(s).toMatch(/\n {2}\(no metro\) +1 +5 +4\n/);
    expect(s).toContain("la → sf-bay");
    expect(s).toMatch(/metros with 0 rows \(\d+\): chicago,/);
    expect(s).toContain("UNMAPPED CITY VALUES in states that have a metro");
    expect(s).toMatch(/CA {2}Stockton +1 rows/);
  });

  it("flags a partial scan with its resume cursor, and apply totals", () => {
    const s = formatBackfillSummary(t, { ...meta, mode: "apply", complete: false, written: 8, skipped: 1, columnPresent: true });
    expect(s).toContain("backfill-metro APPLY");
    expect(s).toContain(`PARTIAL, resume with --after=${meta.lastCursor}`);
    expect(s).toContain("wrote 8 · skipped 1");
    expect(s).toContain("Listing.metro present");
  });

  it("caps the unmapped list", () => {
    const s = formatBackfillSummary(t, meta, { unmappedTop: 1 });
    expect(s).toContain("(top 1)");
  });
});

describe("maskDbUrl", () => {
  it("hides the password and drops the query string", () => {
    expect(maskDbUrl("postgresql://postgres.ref:s3cr3t@aws-0.pooler.supabase.com:6543/postgres?pgbouncer=true")).toBe(
      "postgresql://postgres.ref:****@aws-0.pooler.supabase.com:6543/postgres",
    );
    expect(maskDbUrl("postgresql://postgres@127.0.0.1:54340/m2")).toBe("postgresql://postgres:****@127.0.0.1:54340/m2");
    expect(maskDbUrl(undefined)).toBe("(unset)");
    expect(maskDbUrl("not a url")).toBe("(unparseable URL)");
  });
});
