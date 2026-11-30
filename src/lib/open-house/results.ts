/**
 * Results (spec §7, §8 `POST /api/internal/open-house/results`) and status sync
 * (`POST /api/internal/open-house/status`). Contract: live/src/dealer.ts ResultsPayload /
 * StatusPayload.
 *
 * Results: each participant who guessed at least once gets a `Game` (gameType "openhouse",
 * userId when signed in, aggregates) with `Round` rows. Scores are recomputed here from the
 * deal's answer snapshot (Postgres is the system of record; the worker's numbers are checked
 * against the same snapshot, never trusted for a price). One transaction, gated on the deal's
 * completedAt, so a retry writes nothing twice. Staging results (env "staging") keep only the
 * standings snapshot: no Game/Round rows in the shared prod DB (spec §9.8). Then the deal's
 * `oh:active` guards are released.
 */
import { z } from "zod";
import { ROUNDS_MAX, Settings } from "@/lib/open-house/protocol";
import { normalizeCode } from "@/lib/open-house/codes";
import { PLAYER_KEY_RE } from "@/lib/open-house/ticket";
import type { OpenHouseRepo, ResultsGameWrite } from "@/lib/open-house/repo";
import type { OpenHouseStore } from "@/lib/open-house/store";
import { accuracyFromGuess, computeGameAggregates, scoreGuess } from "@/lib/scoring";
import type { ServiceResult } from "@/lib/open-house/deal";

export const RESULTS_MAX_BYTES = 1024 * 1024;
export const STATUS_MAX_BYTES = 4 * 1024;
/** Players who leave or are kicked stay in the payload (live README, finding 7): bound it loosely. */
const MAX_RESULT_PLAYERS = 1000;

const PlayerKey = z.string().regex(PLAYER_KEY_RE);
const Id = z.string().min(1).max(64);

const ResultsBody = z.object({
  code: z.string().max(16),
  seq: z.number().int().min(1),
  openHouseGameId: Id,
  completedAt: z.number(),
  settings: Settings,
  players: z
    .array(
      z.object({
        playerId: Id,
        playerKey: PlayerKey,
        name: z.string().max(64),
        signedIn: z.boolean(),
        left: z.boolean(),
        total: z.number(),
        rank: z.number().int(),
        roundScores: z.array(z.number().nullable()).max(ROUNDS_MAX),
      }),
    )
    .max(MAX_RESULT_PLAYERS),
  rounds: z
    .array(
      z.object({
        n: z.number().int().min(1).max(ROUNDS_MAX),
        listingId: Id,
        actualPrice: z.number().int(),
        results: z
          .array(
            z.object({
              playerId: Id,
              guess: z.number().int().min(1).max(1_000_000_000).nullable(),
              score: z.number(),
              tier: z.string().max(16).nullable(),
              errorPct: z.number().nullable(),
              playerKey: PlayerKey,
              lockMs: z.number().nullable(),
            }),
          )
          .max(MAX_RESULT_PLAYERS),
      }),
    )
    .max(ROUNDS_MAX),
  env: z.string().max(32).optional(),
});

const fail = (status: number, error: string) => ({ status, body: { error } });

export async function persistOpenHouseResults(
  deps: { repo: OpenHouseRepo; store: OpenHouseStore; nowMs: number; log?: (msg: string, meta: object) => void },
  input: unknown,
): Promise<ServiceResult<{ ok: true; duplicate: boolean; games: number }>> {
  const parsed = ResultsBody.safeParse(input);
  if (!parsed.success) return fail(400, "invalid_request");
  const p = parsed.data;
  const { repo, store, nowMs } = deps;

  const deal = await repo.findDealById(p.openHouseGameId);
  if (!deal) return fail(404, "not_found");
  if (deal.code !== normalizeCode(p.code) || deal.seq !== p.seq) return fail(409, "mismatch");

  // Every round must be one of this deal's houses, at its dealt position, with its snapshot price.
  const seen = new Set<number>();
  for (const r of p.rounds) {
    if (seen.has(r.n) || r.n > deal.listingIds.length) return fail(422, "round_mismatch");
    seen.add(r.n);
    if (r.listingId !== deal.listingIds[r.n - 1] || r.actualPrice !== deal.answers[r.n - 1]) return fail(422, "round_mismatch");
  }

  const release = async () => {
    try {
      await store.releaseListings(deal.listingIds, deal.id);
    } catch (e) {
      // The keys expire on their own (6 h); results are already safe.
      deps.log?.("open_house_release_failed", { deal: deal.id, err: String(e) });
    }
  };

  if (deal.completedAt) {
    await release();
    return { status: 200, body: { ok: true, duplicate: true, games: 0 } };
  }

  const startedAt = deal.startedAt;
  // The worker's clock: accepted when plausible, otherwise ours.
  const completedMs = Number.isFinite(p.completedAt) && p.completedAt <= nowMs + 5 * 60_000 && p.completedAt >= startedAt.getTime() - 60_000 ? p.completedAt : nowMs;
  const completedAt = new Date(completedMs);
  const dealEnv = (deal.settings as { env?: unknown } | null)?.env;
  const staging = p.env === "staging" || dealEnv === "staging";

  const games: ResultsGameWrite[] = [];
  if (!staging) {
    const locales = await repo.listingLocales(deal.listingIds);
    // playerKey → that player's rounds (first result per round wins; the worker sends one).
    const byKey = new Map<string, ResultsGameWrite["rounds"]>();
    for (const r of [...p.rounds].sort((a, b) => a.n - b.n)) {
      const answer = deal.answers[r.n - 1];
      const loc = locales.get(r.listingId) ?? null;
      for (const x of r.results) {
        const rows = byKey.get(x.playerKey) ?? [];
        if (rows.some((row) => row.roundNumber === r.n)) continue;
        rows.push({
          listingId: r.listingId,
          roundNumber: r.n,
          guess: x.guess,
          score: x.guess != null ? scoreGuess(x.guess, answer).score : 0,
          accuracy: x.guess != null ? accuracyFromGuess(x.guess, answer) : null,
          guessedAt: x.guess != null ? completedAt : null,
          listingCity: loc?.city ?? null,
          listingState: loc?.state ?? null,
        });
        byKey.set(x.playerKey, rows);
      }
    }
    const userIds = await repo.existingUserIds(
      [...byKey.keys()].filter((k) => k.startsWith("u:")).map((k) => k.slice(2)),
    );
    for (const [playerKey, rows] of byKey) {
      if (!rows.some((r) => r.guess != null)) continue; // spec §7: only players who guessed
      const uid = playerKey.startsWith("u:") ? playerKey.slice(2) : null;
      games.push({
        playerKey,
        userId: uid && userIds.has(uid) ? uid : null,
        totalScore: rows.reduce((s, r) => s + r.score, 0),
        totalRounds: p.rounds.length,
        aggregates: computeGameAggregates(
          rows.map((r) => ({ score: r.score, accuracy: r.accuracy, guess: r.guess, soldPrice: deal.answers[r.roundNumber - 1] })),
        ),
        durationMs: Math.max(0, completedMs - startedAt.getTime()),
        rounds: rows,
      });
    }
  }

  // Standings snapshot for the final view / profile: no playerKeys (they hold user ids).
  const standings = {
    v: 1,
    env: staging ? "staging" : "production",
    players: p.players.map((x) => ({
      playerId: x.playerId,
      name: x.name,
      signedIn: x.signedIn,
      left: x.left,
      total: x.total,
      rank: x.rank,
      roundScores: x.roundScores,
    })),
    rounds: p.rounds.map((r) => ({
      n: r.n,
      listingId: r.listingId,
      actualPrice: r.actualPrice,
      results: r.results.map((x) => ({ playerId: x.playerId, guess: x.guess, score: x.score, tier: x.tier, errorPct: x.errorPct, lockMs: x.lockMs })),
    })),
  };

  const written = await repo.persistResults({
    dealId: deal.id,
    openHouseId: deal.openHouseId,
    startedAt,
    completedAt,
    standings,
    games,
  });
  await release();
  return { status: 200, body: { ok: true, duplicate: !written, games: written ? games.length : 0 } };
}

/** Exported for the worker contract test: its status enum must equal live/src/dealer.ts StatusPayload. */
export const StatusBody = z.object({
  code: z.string().max(16),
  status: z.enum(["lobby", "playing", "finished", "expired"]),
  at: z.number(),
});

/**
 * Status sync from the worker. `expired` is terminal (later updates are ignored) and releases
 * the guards of any game that never reported results.
 */
export async function syncOpenHouseStatus(
  deps: { repo: OpenHouseRepo; store: OpenHouseStore; nowMs: number },
  input: unknown,
): Promise<ServiceResult<{ ok: true; ignored: boolean }>> {
  const parsed = StatusBody.safeParse(input);
  if (!parsed.success) return fail(400, "invalid_request");
  const code = normalizeCode(parsed.data.code);
  if (!code) return fail(400, "invalid_request");
  const oh = await deps.repo.findOpenHouse(code);
  if (!oh) return fail(404, "not_found");
  if (oh.status === "expired") return { status: 200, body: { ok: true, ignored: true } };
  const at = Number.isFinite(parsed.data.at) && parsed.data.at <= deps.nowMs ? parsed.data.at : deps.nowMs;
  await deps.repo.setStatus(oh.id, parsed.data.status, new Date(at));
  if (parsed.data.status === "expired") {
    for (const d of await deps.repo.incompleteDeals(oh.id)) {
      await deps.store.releaseListings(d.listingIds, d.id).catch(() => 0);
    }
  }
  return { status: 200, body: { ok: true, ignored: false } };
}
