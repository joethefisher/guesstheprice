/**
 * The dry run's "read-only verified" flag must come from Postgres's own
 * `SHOW transaction_read_only`, never from having called enforceReadOnly.
 * No database: a fake session that behaves like Postgres for the four
 * statement shapes the dry run issues. If the enforceReadOnly call is
 * removed from runMetroBackfill, the first test fails (the session stays
 * read-write, so the run refuses instead of reporting "verified").
 */
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { runMetroBackfill } from "../backfill-metro-run";

function sqlText(arg: unknown): string {
  if (Array.isArray(arg)) return arg.join("?"); // tagged template: TemplateStringsArray
  const sql = (arg as { sql?: string })?.sql; // Prisma.sql(...)
  return typeof sql === "string" ? sql : String(arg);
}

/** A fake Postgres session. `honoursSet: false` simulates a SET TRANSACTION that silently doesn't take. */
function fakeDb({ honoursSet = true } = {}) {
  const statements: string[] = [];
  let readOnly = false;
  const tx = {
    async $executeRawUnsafe(sql: string) {
      statements.push(sql);
      if (honoursSet && /^SET TRANSACTION .*READ ONLY/i.test(sql)) readOnly = true;
      return 0;
    },
    async $queryRaw(first: unknown) {
      const sql = sqlText(first);
      statements.push(sql.replace(/\s+/g, " ").trim());
      if (/SHOW transaction_read_only/i.test(sql)) return [{ transaction_read_only: readOnly ? "on" : "off" }];
      if (/information_schema\.columns/i.test(sql)) return [{ n: 1 }];
      if (/FROM "Listing"/.test(sql)) return []; // empty table: one probe, then done
      throw new Error(`unexpected statement: ${sql}`);
    },
    async $executeRaw() {
      throw new Error("dry run must not write");
    },
  };
  const db = {
    async $transaction(fn: (t: typeof tx) => Promise<unknown>) {
      return fn(tx);
    },
  };
  return { db: db as unknown as PrismaClient, statements };
}

describe("runMetroBackfill dry run: read-only flag", () => {
  it("is set from SHOW transaction_read_only after the transaction was made read-only first", async () => {
    const { db, statements } = fakeDb();
    const res = await runMetroBackfill(db, { apply: false });
    expect(res.readOnlyVerified).toBe(true);
    expect(res.complete).toBe(true);
    expect(statements[0]).toMatch(/^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY$/);
    expect(statements.slice(1).some((s) => /SHOW transaction_read_only/.test(s))).toBe(true);
  });

  it("refuses to scan (and never reports verified) when Postgres says the transaction is not read-only", async () => {
    const { db, statements } = fakeDb({ honoursSet: false });
    await expect(runMetroBackfill(db, { apply: false })).rejects.toThrow(/refusing to run: transaction_read_only = off/);
    expect(statements.some((s) => /FROM "Listing"/.test(s))).toBe(false);
  });
});
