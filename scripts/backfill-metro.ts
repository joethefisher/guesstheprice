/**
 * Backfill Listing.metro from the static metro map (src/lib/markets/metros.ts).
 * Spec market-modes §6. Re-run after every METRO_MAP_VERSION bump.
 *
 * DRY RUN BY DEFAULT, READ-ONLY ENFORCED: one REPEATABLE READ, READ ONLY
 * transaction, verified with SHOW transaction_read_only before anything else
 * (see src/lib/markets/backfill-metro-run.ts). Prints the rows per metro it
 * WOULD set, the resulting per-metro counts and the unmapped city values.
 * Works before the migration is applied. Safe against production.
 *
 * --apply (OWNER-GATED on production; needs migration 20261204000000_market_metro):
 * keyset batches of 500 by id, each its own short transaction, one guarded
 * UPDATE per batch that only touches rows whose computed metro differs.
 * Idempotent (a second run writes 0), resumable (re-run, or pass the logged
 * --after cursor), progress line per batch. Touches only Listing.metro.
 *
 * Connection: DIRECT_URL (falls back to DATABASE_URL). The masked target is
 * printed before anything runs.
 *
 * Usage:
 *   set -a; source .env; set +a
 *   npx tsx scripts/backfill-metro.ts                       # dry run (read-only)
 *   npx tsx scripts/backfill-metro.ts --out=summary.txt     # also write the summary to a file
 *   npx tsx scripts/backfill-metro.ts --apply               # write (owner-gated on prod)
 *   npx tsx scripts/backfill-metro.ts --apply --after=<id>  # resume after a logged cursor
 *   options: --batch=500  --max-batches=N (stop early)  --unmapped-top=40
 *
 * Exit codes: 0 complete · 1 error (nothing past the last logged batch was
 * written) · 2 stopped early (--max-batches): resume with the printed --after.
 */
import { writeFileSync } from "fs";
import { PrismaClient } from "@prisma/client";
import { formatBackfillSummary, maskDbUrl } from "../src/lib/markets/backfill-metro";
import { DEFAULT_BATCH, runMetroBackfill } from "../src/lib/markets/backfill-metro-run";

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function intArg(name: string): number | undefined {
  const v = arg(name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer, got ${JSON.stringify(v)}`);
  return n;
}

const KNOWN = /^--(apply|batch=|after=|max-batches=|out=|unmapped-top=)/;

async function main() {
  const unknown = process.argv.slice(2).filter((a) => !KNOWN.test(a));
  if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(" ")}`);
  const apply = process.argv.includes("--apply");
  const batchSize = intArg("batch") ?? DEFAULT_BATCH;
  const maxBatches = intArg("max-batches");
  const after = arg("after") ?? null;
  if (after !== null && !/^[a-z0-9]{20,32}$/.test(after)) throw new Error(`--after must be a Listing id, got ${JSON.stringify(after)}`);
  const out = arg("out");
  const unmappedTop = intArg("unmapped-top");

  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DIRECT_URL / DATABASE_URL not set");
  const target = maskDbUrl(url);
  console.log(`target   ${target}`);
  console.log(`mode     ${apply ? "APPLY (writes Listing.metro)" : "DRY RUN (read-only transaction, nothing written)"}`);

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const res = await runMetroBackfill(prisma, {
      apply,
      batchSize,
      after,
      maxBatches,
      log: (l) => console.log(l),
    });
    const text = formatBackfillSummary(
      res.tally,
      {
        mode: res.mode,
        generatedAt: new Date().toISOString(),
        target,
        readOnlyVerified: res.readOnlyVerified,
        columnPresent: res.columnPresent,
        batchSize,
        batches: res.batches,
        complete: res.complete,
        startAfter: after,
        lastCursor: res.lastCursor,
        written: res.written,
        skipped: res.skipped,
      },
      { unmappedTop },
    );
    console.log("");
    process.stdout.write(text);
    if (out) {
      writeFileSync(out, text);
      console.log(`\nsummary written to ${out}`);
    }
    if (!res.complete) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
