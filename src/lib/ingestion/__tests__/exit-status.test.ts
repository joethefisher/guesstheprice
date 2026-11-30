import { describe, expect, it } from "vitest";
import { ingestFailureReason } from "../exit-status";

const stats = (listingsFound: number, listingsIngested: number) => ({ listingsFound, listingsIngested });

describe("ingestFailureReason (ingest:full exit policy)", () => {
  it("fails when nothing was found (API rejected us)", () => {
    expect(ingestFailureReason(stats(0, 0), { dryRun: false })).toMatch(/fetched 0 listings/);
    expect(ingestFailureReason(stats(0, 0), { dryRun: true })).toMatch(/fetched 0 listings/);
  });

  it("fails when listings were found but every persist failed (e.g. unapplied migration)", () => {
    const reason = ingestFailureReason(stats(5_867, 0), { dryRun: false });
    expect(reason).toMatch(/found 5867 listings but persisted 0/);
    expect(reason).toMatch(/P2022/);
  });

  it("passes when at least one listing was persisted", () => {
    expect(ingestFailureReason(stats(5_867, 1), { dryRun: false })).toBeNull();
    expect(ingestFailureReason(stats(5_867, 4_200), { dryRun: false })).toBeNull();
  });

  it("passes a dry run that found listings (dry runs never persist)", () => {
    expect(ingestFailureReason(stats(5_867, 0), { dryRun: true })).toBeNull();
  });
});
