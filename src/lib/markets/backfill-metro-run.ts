/**
 * The database loop behind scripts/backfill-metro.ts (spec market-modes §6).
 * Planning and formatting are pure, in ./backfill-metro.ts.
 *
 * DRY RUN (default): the whole scan runs inside ONE transaction that first
 * issues `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY` and then
 * checks `SHOW transaction_read_only` = on before any other statement; it
 * aborts otherwise. Postgres rejects any write inside such a transaction, and
 * the dry-run path has no write statement anyway. Works before the migration
 * is applied (stored metro read as NULL). Safe to point at production.
 *
 * APPLY: keyset batches by id (default 500). Each batch is its own short
 * transaction (lock_timeout 5s, statement_timeout 60s): read the batch, plan,
 * then one UPDATE … FROM (VALUES …) that only touches rows whose stored metro
 * differs AND whose city/state/zipCode still equal what the plan read (so a
 * concurrent ingest can't get a stale value). Row locks only, on changed rows
 * only, for milliseconds; never a table lock. Touches only Listing.metro
 * (not updatedAt, not lastSeenAt). Logs a progress line with the cursor after
 * every committed batch.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { PLAYABLE_SQL } from "../listing-fetch";
import { addBatch, newTally, planMetroBatch, type MetroChange, type MetroRow, type MetroTally } from "./backfill-metro";

export const MARKET_METRO_MIGRATION = "20261204000000_market_metro";
export const DEFAULT_BATCH = 500;

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

export interface BackfillOptions {
  apply: boolean;
  batchSize?: number;
  /** Resume: start strictly after this Listing.id (the cursor a previous run logged). */
  after?: string | null;
  /** Stop after N batches (a deliberate partial run; resume later). */
  maxBatches?: number;
  log?: (line: string) => void;
}

export interface BackfillResult {
  mode: "dry-run" | "apply";
  tally: MetroTally;
  batches: number;
  complete: boolean;
  lastCursor: string | null;
  columnPresent: boolean;
  readOnlyVerified: boolean;
  written: number;
  skipped: number;
}

export async function metroColumnPresent(db: Db): Promise<boolean> {
  const r = await db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'Listing' AND column_name = 'metro'`;
  return Number(r[0]?.n ?? 0) > 0;
}

/** Postgres's own answer for the current transaction: "on" | "off" (or "?" if the row is missing). */
export async function showTransactionReadOnly(tx: Tx): Promise<string> {
  const ro = await tx.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
  return ro[0]?.transaction_read_only ?? "?";
}

/** Must be the first statement in the transaction. Throws unless Postgres confirms read-only. */
export async function enforceReadOnly(tx: Tx): Promise<void> {
  await tx.$executeRawUnsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
  const value = await showTransactionReadOnly(tx);
  if (value !== "on") {
    throw new Error(`refusing to run: transaction_read_only = ${value}`);
  }
}

async function readBatch(db: Db, after: string | null, n: number, columnPresent: boolean): Promise<MetroRow[]> {
  const metroCol = columnPresent ? Prisma.sql`"metro"` : Prisma.sql`NULL::text`;
  const where = after === null ? Prisma.empty : Prisma.sql`WHERE id > ${after}`;
  return db.$queryRaw<MetroRow[]>(Prisma.sql`
    SELECT id, city, state, "zipCode", ${metroCol} AS metro, (${PLAYABLE_SQL}) AS playable
    FROM "Listing"
    ${where}
    ORDER BY id
    LIMIT ${n}
  `);
}

/** Guarded write: only rows whose address is unchanged and whose metro still differs. Returns rows updated. */
export async function writeChanges(db: Db, changes: readonly MetroChange[]): Promise<number> {
  if (!changes.length) return 0;
  const values = Prisma.join(
    changes.map(
      (c) => Prisma.sql`(${c.id}, CAST(${c.to} AS text), ${c.city}, ${c.state}, CAST(${c.zipCode} AS text))`,
    ),
  );
  return db.$executeRaw(Prisma.sql`
    UPDATE "Listing" AS l
    SET "metro" = v.metro
    FROM (VALUES ${values}) AS v(id, metro, city, state, zip)
    WHERE l.id = v.id
      AND l.city = v.city
      AND l.state = v.state
      AND l."zipCode" IS NOT DISTINCT FROM v.zip
      AND l."metro" IS DISTINCT FROM v.metro
  `);
}

export async function runMetroBackfill(db: PrismaClient, opts: BackfillOptions): Promise<BackfillResult> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 5000) throw new Error(`bad batch size ${batchSize}`);
  const maxBatches = opts.maxBatches ?? Infinity;
  const log = opts.log ?? (() => {});
  const tally = newTally();
  const res: BackfillResult = {
    mode: opts.apply ? "apply" : "dry-run",
    tally,
    batches: 0,
    complete: false,
    lastCursor: opts.after ?? null,
    columnPresent: false,
    readOnlyVerified: false,
    written: 0,
    skipped: 0,
  };

  if (!opts.apply) {
    await db.$transaction(
      async (tx) => {
        await enforceReadOnly(tx);
        // The flag is Postgres's answer, re-read here: never inferred from having
        // called enforceReadOnly. Fail closed: no scan unless it says "on".
        const readOnly = await showTransactionReadOnly(tx);
        res.readOnlyVerified = readOnly === "on";
        if (!res.readOnlyVerified) {
          throw new Error(`refusing to run: transaction_read_only = ${readOnly} (dry run must be read-only)`);
        }
        res.columnPresent = await metroColumnPresent(tx);
        let cursor = res.lastCursor;
        while (res.batches < maxBatches) {
          const rows = await readBatch(tx, cursor, batchSize, res.columnPresent);
          if (!rows.length) {
            res.complete = true;
            break;
          }
          res.batches++;
          addBatch(tally, rows, planMetroBatch(rows));
          cursor = rows[rows.length - 1].id;
          res.lastCursor = cursor;
          log(`  batch ${res.batches}: scanned ${tally.scanned} · would write ${tally.set + tally.moved + tally.cleared} so far · cursor ${cursor}`);
          if (rows.length < batchSize) {
            res.complete = true;
            break;
          }
        }
      },
      { maxWait: 30_000, timeout: 600_000 },
    );
    return res;
  }

  res.columnPresent = await metroColumnPresent(db);
  if (!res.columnPresent) {
    throw new Error(`refusing --apply: Listing.metro does not exist. Apply migration ${MARKET_METRO_MIGRATION} first.`);
  }
  let cursor = res.lastCursor;
  while (res.batches < maxBatches) {
    const { rows, changes, written } = await db.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '60s'");
        const rows = await readBatch(tx, cursor, batchSize, true);
        const changes = planMetroBatch(rows);
        const written = await writeChanges(tx, changes);
        return { rows, changes, written };
      },
      { maxWait: 30_000, timeout: 120_000 },
    );
    if (!rows.length) {
      res.complete = true;
      break;
    }
    res.batches++;
    addBatch(tally, rows, changes);
    res.written += written;
    res.skipped += changes.length - written;
    cursor = rows[rows.length - 1].id;
    res.lastCursor = cursor;
    log(
      `  batch ${res.batches}: scanned ${tally.scanned} · planned ${changes.length} · wrote ${written}` +
        `${changes.length - written ? ` (skipped ${changes.length - written})` : ""} · total written ${res.written} · cursor ${cursor}`,
    );
    if (rows.length < batchSize) {
      res.complete = true;
      break;
    }
  }
  return res;
}
