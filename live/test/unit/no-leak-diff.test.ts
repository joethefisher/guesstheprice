/**
 * Differential no-leak test (review finding 4). The pattern audit in no-leak.test.ts looks for a
 * house's secrets as literal values; it can't see a signal DERIVED from them (a score preview, a
 * price band, a nudged timestamp). This test can: it plays the exact same game twice, once with
 * the fixture houses and once with one house's secrets changed (answer, street address, exact pin,
 * real listing id), and requires every frame sent before that house's reveal to be byte-identical.
 * Any pre-reveal frame that depends on a secret, however it is encoded, differs.
 *
 * No normalisation is applied: the simulator is deterministic (ids are a counter, the clock is
 * scripted), so ids and timestamps are already equal in both runs, and normalising them would
 * only hide a leak routed through an id or a timestamp.
 *
 * Also: every server → client object schema is `.strict()` (walked below), so an added field
 * fails ServerMsg.parse even where the bytes would not differ.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Sim, HOUSES } from "../helpers";
import { COUNTDOWN_MS, REVEAL_MS, ServerMsg, type ClientMsg } from "../../src/protocol";
import type { FixtureHouse } from "../../src/dealer";

/** House k with every secret changed, everything public kept. */
function variant(k: number): FixtureHouse[] {
  return HOUSES.map((h, i) => {
    if (i !== k) return h;
    return {
      ...h,
      listing: { ...h.listing, id: `variant-listing-${k}` },
      answer: h.answer * 3 + 12_345,
      streetAddress: `${900 + k} Variant Avenue`,
      exact: h.exact ? { lat: h.exact.lat + 0.0123, lng: h.exact.lng - 0.0456 } : { lat: 10.5, lng: -20.25 },
    };
  });
}

const ALL_ANSWERS = new Set([...HOUSES.map((h) => h.answer), ...HOUSES.map((_, k) => variant(k)[k].answer)]);
/** guesses are fixed numbers, never derived from an answer (and never equal to one) */
const fixedGuess = (seed: number) => {
  let g = 150_000 + ((seed * 7_919) % 1_850_000);
  while (ALL_ANSWERS.has(g)) g++;
  return g;
};

/** Frames that must be identical: emitted before house `id` was revealed (in the reveal step, the
 * frames before the first one that may carry it). */
function preReveal(sim: Sim, id: string): string[] {
  const at = sim.revealStep.get(id) ?? Infinity;
  const out: string[] = [];
  for (const f of sim.frames) {
    if (f.step > at) break;
    if (f.step === at && ["reveal", "final", "snapshot", "welcome"].includes(f.msg.type)) break;
    out.push(`${f.conn} ${JSON.stringify(f.msg)}`);
  }
  return out;
}

function firstDiff(a: string[], b: string[]): string | null {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const x = a[i] ?? "(none)";
    const y = b[i] ?? "(none)";
    let at = 0;
    while (at < x.length && x[at] === y[at]) at++;
    const cut = (s: string) => `${s.slice(0, s.indexOf(" ") + 1)}…${s.slice(Math.max(0, at - 80), at + 80)}`;
    return `frame ${i}, byte ${at}:\n  base    ${cut(x)}\n  variant ${cut(y)}`;
  }
  return null;
}

/** Runs `script` against the fixtures and against each house variant; returns the failures. */
function differential(script: (sim: Sim) => void, houses: number[]): { failures: string[]; compared: number; reveals: number } {
  const base = new Sim();
  script(base);
  const failures: string[] = [];
  let compared = 0;
  let reveals = 0;
  for (const k of houses) {
    const baseId = HOUSES[k].listing.id;
    if (!base.revealStep.has(baseId) && !base.frames.some((f) => JSON.stringify(f.msg).includes(baseId))) continue; // never dealt
    const v = new Sim();
    v.houses = variant(k);
    script(v);
    const vId = `variant-listing-${k}`;
    if (base.revealStep.has(baseId)) reveals++;
    if (base.revealStep.get(baseId) !== v.revealStep.get(vId)) failures.push(`house ${k}: revealed at step ${base.revealStep.get(baseId)} vs ${v.revealStep.get(vId)}`);
    const a = preReveal(base, baseId);
    const b = preReveal(v, vId);
    compared += a.length;
    const d = firstDiff(a, b);
    if (d) failures.push(`house ${k} (${baseId}) leaks before its reveal, ${d}`);
  }
  return { failures, compared, reveals };
}

function scriptedGame(sim: Sim): void {
  const conn: Record<string, string> = { a: "c1", b: "c2", c: "c3", d: "c4" };
  sim.connect("c1", "u:host", "Avery", { creator: true });
  sim.connect("c2", "a:p2", "Blake");
  sim.connect("c3", "a:p3", "Casey");
  sim.connect("c4", "a:p4", "Drew");
  sim.msg("c1", { type: "set_settings", settings: { rounds: 5, timerSec: 20 } });
  for (let game = 0; game < 2; game++) {
    sim.msg("c1", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    const rounds = sim.s.game!.rounds.length;
    for (let n = 1; n <= rounds; n++) {
      expect(sim.s.phase).toBe("round");
      expect(sim.s.game!.n).toBe(n);
      const g = (who: string, i: number) => sim.msg(conn[who], { type: "guess", n, value: fixedGuess(n * 10 + i + game * 100) });
      g("a", 1);
      sim.msg(conn.c, { type: "emote", emote: "wow" });
      g("b", 2);
      if (n === 2) {
        // drop + reconnect mid-round: the welcome snapshot carries the round, not the answer
        sim.drop(conn.b);
        conn.b = `c2-${game}`;
        sim.connect(conn.b, "a:p2", "Blake");
      }
      if (n === 3 && game === 0) {
        conn.e = "c5"; // a late joiner's snapshot, mid-round (plays from round 4)
        sim.connect("c5", "a:late", "Eve");
      }
      g("c", 3);
      if (conn.e && n >= 4 - game * 4) g("e", 5);
      if (n % 2 === 0) g("d", 4); // d sits out odd rounds: the timer (or the host) reveals
      if (sim.s.phase === "round") {
        if (sim.s.settings.timerSec === null) sim.msg("c1", { type: "reveal_now" });
        else sim.advance(20_501);
      }
      expect(sim.s.phase).toBe("reveal");
      if (n === rounds) sim.advance(REVEAL_MS); // the last reveal → final by its timer
      else sim.msg("c1", { type: "next" });
    }
    expect(sim.s.phase).toBe("final");
    sim.msg("c1", { type: "rematch" });
    sim.msg("c1", { type: "set_settings", settings: { rounds: 3, timerSec: null } });
  }
}

describe("differential: a house's secrets change nothing before its reveal", () => {
  it("scripted: 2 games (5 timed + 3 untimed rounds), reconnect, late joiner, emotes, rematch", () => {
    const { failures, compared, reveals } = differential(scriptedGame, [0, 1, 2, 3, 4, 5, 6, 7]);
    expect(failures).toEqual([]);
    expect(reveals).toBe(8); // every house of both games was compared up to its own reveal
    expect(compared).toBeGreaterThan(300);
  }, 60_000);

  it("40 random event sequences (guesses independent of the answers)", () => {
    let reveals = 0;
    let compared = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const script = (sim: Sim) => {
        let x = seed * 2654435761;
        const rnd = () => {
          x = (x + 0x6d2b79f5) | 0;
          let t = Math.imul(x ^ (x >>> 15), 1 | x);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
        const keys = ["u:host", "a:p0", "a:p1"];
        let connN = 0;
        const join = (key: string) => sim.connect(`k${++connN}`, key, `Player ${key.slice(2)}`, { creator: key === "u:host" });
        keys.forEach(join);
        for (let step = 0; step < 250 && !sim.s.expired; step++) {
          const r = rnd();
          const conns = sim.s.players.filter((p) => p.conn).map((p) => p.conn!);
          const host = sim.s.players.find((p) => p.id === sim.s.hostId)?.conn ?? null;
          const send = (c: string | null, m: ClientMsg) => c && sim.msg(c, m);
          if (r < 0.05 && keys.length < 10) {
            keys.push(`a:p${keys.length}`);
            join(keys[keys.length - 1]);
          } else if (r < 0.1) join(pick(keys));
          else if (r < 0.15 && conns.length) sim.drop(pick(conns));
          else if (r < 0.45 && conns.length && sim.s.game) send(pick(conns), { type: "guess", n: sim.s.game.n || 1, value: fixedGuess(seed * 1000 + step) });
          else if (r < 0.57) send(host, pick<ClientMsg>([{ type: "start" }, { type: "next" }, { type: "reveal_now" }, { type: "rematch" }]));
          else if (r < 0.6) send(host, { type: "set_settings", settings: { rounds: 1 + Math.floor(rnd() * 4), timerSec: pick([null, 10, 30]) } });
          else if (r < 0.62 && conns.length) send(host, { type: "kick", playerId: pick(sim.s.players).id });
          else if (r < 0.64 && conns.length) send(pick(conns), { type: "leave" });
          else if (r < 0.7 && conns.length) send(pick(conns), { type: "emote", emote: "lol" });
          else sim.advance(pick([200, 1_000, 3_000, 10_000, 31_000]));
        }
      };
      const res = differential(script, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      if (res.failures.length) throw new Error(`seed ${seed}: ${res.failures[0]}`);
      reveals += res.reveals;
      compared += res.compared;
    }
    // not vacuous
    expect(reveals).toBeGreaterThan(80);
    expect(compared).toBeGreaterThan(5_000);
  }, 60_000);
});

/** Every ZodObject reachable from a schema, with its path. */
function objectsIn(schema: z.ZodTypeAny, path = "ServerMsg", seen = new Set<z.ZodTypeAny>()): { path: string; obj: z.ZodObject<z.ZodRawShape> }[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const out: { path: string; obj: z.ZodObject<z.ZodRawShape> }[] = [];
  if (schema instanceof z.ZodObject) {
    out.push({ path, obj: schema });
    for (const [k, v] of Object.entries(schema.shape as Record<string, z.ZodTypeAny>)) out.push(...objectsIn(v, `${path}.${k}`, seen));
  } else if (schema instanceof z.ZodDiscriminatedUnion || schema instanceof z.ZodUnion) {
    for (const [i, o] of (schema.options as z.ZodTypeAny[]).entries()) out.push(...objectsIn(o, `${path}[${i}]`, seen));
  } else if (schema instanceof z.ZodArray) out.push(...objectsIn(schema.element, `${path}[]`, seen));
  else if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) out.push(...objectsIn(schema.unwrap(), path, seen));
  else if (schema instanceof z.ZodEffects) out.push(...objectsIn(schema.innerType(), path, seen));
  return out;
}

describe("server → client schemas", () => {
  it("every object in ServerMsg, nested ones included, is .strict()", () => {
    const objs = objectsIn(ServerMsg);
    expect(objs.length).toBeGreaterThan(20);
    expect(objs.filter((o) => o.obj._def.unknownKeys !== "strict").map((o) => o.path)).toEqual([]);
  });

  it("an extra field anywhere in a frame fails the protocol", () => {
    const sim = new Sim();
    sim.connect("c1", "u:host", "Avery", { creator: true });
    sim.connect("c2", "a:b", "Blake");
    sim.msg("c1", { type: "start" });
    sim.advance(COUNTDOWN_MS);
    const rs = sim.last("c2", "round_start")!;
    expect(ServerMsg.safeParse(rs).success).toBe(true);
    expect(ServerMsg.safeParse({ ...rs, priceHint: 4 }).success).toBe(false);
    expect(ServerMsg.safeParse({ ...rs, listing: { ...rs.listing, photos: [{ ...rs.listing.photos[0], alt: "x" }] } }).success).toBe(false);
    const w = sim.connect("c3", "a:c", "Casey");
    const snap = sim.last("c3", "welcome")!;
    expect(w).not.toBeNull();
    expect(ServerMsg.safeParse({ ...snap, snapshot: { ...snap.snapshot, round: { ...snap.snapshot.round!, scorePreview: 812 } } }).success).toBe(false);
  });
});
