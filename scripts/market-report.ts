/**
 * Market report: playable listings per state and per metro under the current
 * metro map (src/lib/markets/metros.ts), which markets clear the selectable
 * threshold, and every city value that maps to no metro (to grow the map).
 *
 * READ-ONLY, ENFORCED. Everything runs inside one Prisma interactive
 * transaction that first issues `SET TRANSACTION READ ONLY` and then checks
 * `SHOW transaction_read_only` = on before any other statement; it aborts if
 * that check fails. Postgres rejects any write inside such a transaction.
 * The only data statement is one SELECT ... GROUP BY (counts; no rows, no
 * addresses, no prices). Safe to point at production. No writes, no DDL,
 * no migrations.
 *
 * Usage:
 *   set -a; source .env; set +a
 *   npx tsx scripts/market-report.ts                 # or: npm run markets:report
 *   MARKET_MIN_PLAYABLE=300 npx tsx scripts/market-report.ts   # what-if threshold
 *
 * Statuses are shown as if FEATURE_MARKET_MODES were on (the flag doesn't
 * change counts). Output is plain text on stdout.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../src/lib/db";
import { PLAYABLE_SQL } from "../src/lib/listing-fetch";
import { readAvailabilityConfig } from "../src/lib/markets/availability";
import { buildMarketReport, formatMarketReport, type CountRow } from "../src/lib/markets/report";

async function main() {
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const ro = await tx.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
    if (ro[0]?.transaction_read_only !== "on") {
      throw new Error(`refusing to run: transaction_read_only = ${ro[0]?.transaction_read_only ?? "?"}`);
    }
    return tx.$queryRaw<CountRow[]>(Prisma.sql`
      SELECT state, city, "zipCode", count(*)::int AS n
      FROM "Listing"
      WHERE ${PLAYABLE_SQL}
      GROUP BY state, city, "zipCode"
    `);
  });

  const report = buildMarketReport(rows);
  const cfg = { ...readAvailabilityConfig(), enabled: true };
  process.stdout.write(
    formatMarketReport(report, cfg, { generatedAt: new Date().toISOString(), readOnlyVerified: true }),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
