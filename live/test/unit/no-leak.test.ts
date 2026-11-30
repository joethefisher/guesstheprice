/**
 * Spec §9.1 / §11: no server → client frame before round n's reveal may contain round n's
 * answer, real listing id, street address or exact pin. Checked over EVERY frame the engine
 * emits, in order: a house's secrets are released by the engine's round → reveal transition
 * (the reveal frame itself, or any later step; e.g. a late joiner's snapshot of a reveal nobody
 * was connected to see). Houses that are never revealed must never appear at all.
 *
 * 1. a scripted full game (4 players, 5 rounds, a reconnect mid-round, a rematch);
 * 2. property-style: 150 seeded random event sequences (joins, drops, reconnects, guesses,
 *    host actions, settings, kicks, leaves, emotes, clock jumps) through the engine.
 * Every frame is also validated against the protocol's zod ServerMsg schema (RoundListing is
 * strict, so an extra field on a round listing fails too).
 */
import { describe, expect, it } from "vitest";
import { Sim, HOUSES, type Frame } from "../helpers";
import { COUNTDOWN_MS, ServerMsg, type ClientMsg } from "../../src/protocol";

interface Secret {
  listingId: string;
  /** numbers as they print in JSON (unsigned: the scan below drops a leading minus) */
  numbers: string[];
  strings: string[];
}

const SECRETS: Secret[] = HOUSES.map((h) => ({
  listingId: h.listing.id,
  numbers: [String(h.answer), ...(h.exact ? [String(Math.abs(h.exact.lat)), String(Math.abs(h.exact.lng))] : [])],
  strings: [h.listing.id, h.streetAddress],
}));
const ANSWERS = new Set(HOUSES.map((h) => h.answer));
/** every complete number in a JSON string (not a digit run inside a longer number) */
const numbersIn = (json: string) => new Set(json.match(/(?<![\d.])\d+(?:\.\d+)?(?![\d.])/g) ?? []);

/** Returns a list of leaks (empty = clean) and how many reveals the frames contained. */
function audit(frames: Frame[], playerKeys: string[]): { leaks: string[]; reveals: number } {
  const released = new Set<string>();
  const leaks: string[] = [];
  let reveals = 0;
  for (const [i, f] of frames.entries()) {
    const parsed = ServerMsg.safeParse(f.msg);
    if (!parsed.success) leaks.push(`frame ${i} (${f.msg.type}) violates the protocol: ${parsed.error.issues[0]?.message} at ${parsed.error.issues[0]?.path.join(".")}`);
    // a reveal releases its own house; it must not carry any other unreleased house
    if (f.msg.type === "reveal") {
      released.add(f.msg.listingId);
      reveals++;
    }
    if (f.msg.type === "final") for (const r of f.msg.rounds) released.add(r.listingId);
    const json = JSON.stringify(f.msg);
    const nums = numbersIn(json);
    for (const s of SECRETS) {
      // released = revealed by the engine in an earlier step, or by an earlier reveal/final frame
      if (released.has(s.listingId) || f.released.has(s.listingId)) continue;
      for (const v of s.numbers) if (nums.has(v)) leaks.push(`frame ${i} (${f.msg.type} → ${f.conn}) leaks ${v} of ${s.listingId} before its reveal`);
      for (const v of s.strings) if (json.includes(v)) leaks.push(`frame ${i} (${f.msg.type} → ${f.conn}) leaks "${v}" of ${s.listingId} before its reveal`);
    }
    for (const k of playerKeys) if (json.includes(k)) leaks.push(`frame ${i} (${f.msg.type}) contains playerKey ${k}`);
  }
  return { leaks, reveals };
}

/** A guess value that is never any house's answer (a player's own myGuess may echo it). */
const safeGuess = (v: number) => {
  let g = Math.max(1, Math.min(1_000_000_000, Math.round(v)));
  while (ANSWERS.has(g)) g++;
  return g;
};

describe("no answer leaves the server before its reveal", () => {
  it("scripted full game: 4 players, 5 rounds, a reconnect, a rematch", () => {
    const sim = new Sim();
    const keys = ["u:host", "a:p2", "a:p3", "a:p4"];
    sim.connect("c1", keys[0], "Avery", { creator: true });
    sim.connect("c2", keys[1], "Blake");
    sim.connect("c3", keys[2], "Casey");
    sim.connect("c4", keys[3], "Drew");
    sim.msg("c1", { type: "set_settings", settings: { rounds: 5, timerSec: 20 } });
    for (let game = 0; game < 2; game++) {
      sim.msg("c1", { type: "start" });
      sim.advance(COUNTDOWN_MS);
      for (let n = 1; n <= 5; n++) {
        expect(sim.s.phase).toBe("round");
        const ans = sim.round().answer;
        sim.msg("c1", { type: "guess", n, value: safeGuess(ans * 1.07) });
        sim.msg("c2", { type: "guess", n, value: safeGuess(ans * 0.8) });
        if (n === 3) {
          // reconnect mid-round: the snapshot carries the listing, not the answer
          sim.drop("c2");
          sim.connect("c2", keys[1], "Blake");
        }
        sim.msg("c3", { type: "guess", n, value: safeGuess(ans * 1.6) });
        if (n % 2) sim.advance(20_501); // c4 never guesses on odd rounds: the timer reveals
        else sim.msg("c4", { type: "guess", n, value: safeGuess(ans * 1.01) });
        expect(sim.s.phase).toBe("reveal");
        sim.advance(10_000);
      }
      expect(sim.s.phase).toBe("final");
      sim.msg("c1", { type: "rematch" });
    }
    const { leaks, reveals } = audit(sim.frames, keys);
    expect(reveals).toBe(10 * 4); // 2 games × 5 rounds × 4 recipients
    expect(leaks).toEqual([]);
    expect(sim.frames.length).toBeGreaterThan(150);
  });

  it("150 random event sequences", () => {
    let totalReveals = 0;
    let totalFrames = 0;
    for (let seed = 1; seed <= 150; seed++) {
      let x = seed * 2654435761;
      const rnd = () => {
        x = (x + 0x6d2b79f5) | 0;
        let t = Math.imul(x ^ (x >>> 15), 1 | x);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
      const sim = new Sim();
      const keys: string[] = [];
      let connN = 0;
      const live = () => sim.s.players.filter((p) => p.conn).map((p) => p.conn!) as string[];
      const hostConn = () => sim.s.players.find((p) => p.id === sim.s.hostId)?.conn ?? null;
      const join = (key: string) => sim.connect(`k${++connN}`, key, `Player ${key.slice(2)}`, { creator: key === "u:host" });
      keys.push("u:host");
      join("u:host");
      for (let i = 0; i < 2; i++) {
        keys.push(`a:p${i}`);
        join(`a:p${i}`);
      }
      for (let step = 0; step < 300; step++) {
        const r = rnd();
        const conns = live();
        const host = hostConn();
        const send = (c: string | null, m: ClientMsg) => c && sim.msg(c, m);
        if (r < 0.05 && keys.length < 14) {
          const k = `a:p${keys.length}`;
          keys.push(k);
          join(k);
        } else if (r < 0.1) {
          join(pick(keys)); // reconnect (or a new tab)
        } else if (r < 0.16 && conns.length) {
          sim.drop(pick(conns));
        } else if (r < 0.45 && conns.length && sim.s.game) {
          const n = sim.s.game.n || 1;
          const ans = sim.s.game.rounds[n - 1]?.answer ?? 500_000;
          send(pick(conns), { type: "guess", n: rnd() < 0.9 ? n : 1 + Math.floor(rnd() * 5), value: safeGuess(ans * (0.3 + rnd() * 1.5)) });
        } else if (r < 0.55) {
          send(host, pick<ClientMsg>([{ type: "start" }, { type: "next" }, { type: "reveal_now" }, { type: "rematch" }]));
        } else if (r < 0.6) {
          send(host, { type: "set_settings", settings: { rounds: 1 + Math.floor(rnd() * 4), timerSec: pick([null, 10, 30]) } });
        } else if (r < 0.63 && conns.length) {
          const target = pick(sim.s.players);
          send(host, pick<ClientMsg>([{ type: "kick", playerId: target.id }, { type: "make_host", playerId: target.id }]));
        } else if (r < 0.65 && conns.length) {
          send(pick(conns), { type: "leave" });
        } else if (r < 0.72 && conns.length) {
          send(pick(conns), { type: "emote", emote: "wow" });
        } else if (r < 0.74 && conns.length) {
          send(pick(conns), { type: "rename", name: `Renamed ${step}` });
        } else {
          sim.advance(pick([200, 1_000, 3_000, 10_000, 31_000, 70_000]));
        }
        if (sim.s.expired) break;
      }
      const { leaks, reveals } = audit(sim.frames, keys);
      if (leaks.length) throw new Error(`seed ${seed}: ${leaks.slice(0, 3).join("\n")}`);
      totalReveals += reveals;
      totalFrames += sim.frames.length;
    }
    // not vacuous: plenty of rounds were actually played and revealed
    expect(totalReveals).toBeGreaterThan(300);
    expect(totalFrames).toBeGreaterThan(10_000);
  }, 60_000);
});
