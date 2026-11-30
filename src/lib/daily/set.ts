/**
 * Daily-7 set selection and freezing. Spec daily-7-and-distribution §3
 * ("Set selection", "Freezing"), §4.1, §8.
 *
 * Pick (seedVersion 2): seed_i = HMAC-SHA256(DAILY_SEED_SECRET, seedInput + ":" + i)
 * for i = 0, 1, 2, ...; offset = seed_i mod count over the playable catalog
 * ORDER BY id; skip duplicates, excluded ids, and any third listing from the
 * same state; stop at 7. Play order = pick order. No price stratification.
 * seedInput is the ET date for live days and "preview:" + date for the staff
 * preview set, so the two never coincide.
 *
 * Freeze: the first request of the day inserts the DailySet row
 * (INSERT ... ON CONFLICT DO NOTHING via createMany skipDuplicates), then
 * everyone reads the stored row. The row holds the 7 ids and a snapshot of
 * the 7 answers (listPrice), so a mid-day backfill, deactivation, deploy or
 * secret rotation can't move today's target.
 *
 * SECURITY: `answers` is server-only. Public reads use SET_PUBLIC_SELECT;
 * only `loadSetAnswers` (scoring) selects the snapshot.
 */
import { createHmac } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { PLAYABLE_SQL } from "@/lib/listing-fetch";
import { answerPrice } from "@/lib/answer-price";
import { DAILY_PREVIEW_OFFSET } from "@/lib/flags";
import { rememberFrozenSet } from "@/lib/daily/guard";

export const SEED_VERSION = 2;
export const DAILY_SET_SIZE = 7;
export const MAX_PER_STATE = 2;
/** Upper bound on seed draws; a catalog that can't fill 7 within it is "insufficient". */
export const MAX_SEED_WALK = 10_000;

export type SetDb = Pick<PrismaClient, "dailySet" | "listing" | "$queryRaw">;

export interface CatalogEntry {
  id: string;
  state: string;
}

export interface DailySetPublic {
  dailyNumber: number;
  dateET: string;
  listingIds: string[];
  seedVersion: number;
}

/** The only DailySet columns that may leave the server. Never add `answers`. */
export const SET_PUBLIC_SELECT = {
  dailyNumber: true,
  dateET: true,
  listingIds: true,
  seedVersion: true,
} as const satisfies Prisma.DailySetSelect;

export type DailySetErrorCode = "no_secret" | "insufficient_listings" | "snapshot_failed";

export class DailySetError extends Error {
  constructor(public readonly code: DailySetErrorCode) {
    super(`daily set: ${code}`);
    this.name = "DailySetError";
  }
}

export function isPreviewNumber(dailyNumber: number): boolean {
  return dailyNumber >= DAILY_PREVIEW_OFFSET;
}

export function previewNumberFor(liveNumber: number): number {
  return DAILY_PREVIEW_OFFSET + liveNumber;
}

export function seedInputFor(dateET: string, preview: boolean): string {
  return preview ? `preview:${dateET}` : dateET;
}

/** offset_i = HMAC-SHA256(secret, seedInput + ":" + i) mod count, over the full 256-bit digest. */
export function seedOffset(secret: string, seedInput: string, i: number, count: number): number {
  if (!(count > 0)) throw new RangeError("seedOffset: count must be positive");
  const hex = createHmac("sha256", secret).update(`${seedInput}:${i}`).digest("hex");
  return Number(BigInt("0x" + hex) % BigInt(count));
}

/**
 * Pure pick. `catalog` must already be in the canonical order (playable
 * listings ORDER BY id). Returns 7 ids in play order, or null when the
 * catalog can't supply 7 distinct ids with at most 2 per state.
 */
export function pickDailySet(
  catalog: readonly CatalogEntry[],
  secret: string,
  seedInput: string,
  opts: { exclude?: Iterable<string> } = {},
): string[] | null {
  if (catalog.length === 0) return null;
  const exclude = new Set(opts.exclude ?? []);
  const picked: string[] = [];
  const chosen = new Set<string>();
  const perState = new Map<string, number>();
  for (let i = 0; i < MAX_SEED_WALK && picked.length < DAILY_SET_SIZE; i++) {
    const l = catalog[seedOffset(secret, seedInput, i, catalog.length)];
    if (chosen.has(l.id) || exclude.has(l.id)) continue;
    const n = perState.get(l.state) ?? 0;
    if (n >= MAX_PER_STATE) continue;
    picked.push(l.id);
    chosen.add(l.id);
    perState.set(l.state, n + 1);
  }
  return picked.length === DAILY_SET_SIZE ? picked : null;
}

/**
 * Returns the frozen set for `dailyNumber`, creating it on first call.
 * Idempotent under concurrency: every caller returns the one stored row,
 * whichever insert won. Throws DailySetError (or a DB error).
 */
export async function freezeDailySet(
  db: SetDb,
  opts: {
    dailyNumber: number;
    dateET: string;
    preview: boolean;
    secret: string | null;
    exclude?: Iterable<string>;
  },
): Promise<DailySetPublic> {
  const { dailyNumber, dateET, preview } = opts;
  if (preview !== isPreviewNumber(dailyNumber)) {
    throw new RangeError(`freezeDailySet: preview=${preview} but dailyNumber=${dailyNumber}`);
  }

  const existing = await db.dailySet.findUnique({ where: { dailyNumber }, select: SET_PUBLIC_SELECT });
  if (existing) return frozen(checkDate(existing, dateET));

  if (!opts.secret) throw new DailySetError("no_secret");
  const catalog = await db.$queryRaw<CatalogEntry[]>(
    Prisma.sql`SELECT id, state FROM "Listing" WHERE ${PLAYABLE_SQL} ORDER BY id`,
  );
  const ids = pickDailySet(catalog, opts.secret, seedInputFor(dateET, preview), { exclude: opts.exclude });
  if (!ids) throw new DailySetError("insufficient_listings");

  const priced = await db.listing.findMany({
    where: { id: { in: ids } },
    select: { id: true, listPrice: true },
  });
  const priceById = new Map(priced.map((l) => [l.id, answerPrice(l)]));
  const answers = ids.map((id) => priceById.get(id) ?? null);
  if (answers.some((a) => a == null)) throw new DailySetError("snapshot_failed");

  await db.dailySet.createMany({
    data: [{ dailyNumber, dateET, listingIds: ids, answers: answers as number[], seedVersion: SEED_VERSION }],
    skipDuplicates: true,
  });
  const row = await db.dailySet.findUnique({ where: { dailyNumber }, select: SET_PUBLIC_SELECT });
  if (!row) throw new DailySetError("snapshot_failed");
  return frozen(checkDate(row, dateET));
}

/** Tell the answer-leak guard about a frozen set, so this instance guards it at once. */
function frozen(row: DailySetPublic): DailySetPublic {
  rememberFrozenSet(row.dailyNumber, row.listingIds);
  return row;
}

function checkDate(row: DailySetPublic, dateET: string): DailySetPublic {
  if (row.dateET !== dateET || row.listingIds.length !== DAILY_SET_SIZE) {
    throw new DailySetError("snapshot_failed");
  }
  return row;
}

/** SERVER-ONLY: the answer snapshot, for scoring. Never serialize the result. */
export async function loadSetAnswers(
  db: Pick<PrismaClient, "dailySet">,
  dailyNumber: number,
): Promise<{ dateET: string; listingIds: string[]; answers: number[] } | null> {
  return db.dailySet.findUnique({
    where: { dailyNumber },
    select: { dateET: true, listingIds: true, answers: true },
  });
}
