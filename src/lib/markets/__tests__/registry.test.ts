import { describe, expect, it } from "vitest";
import { METRO_IDS } from "../metros";
import {
  MARKETS,
  METRO_MARKETS,
  RESERVED_PLAY_SLUGS,
  STATE_MARKETS,
  marketById,
  metroMarket,
  resolveMarketSlug,
  stateMarket,
} from "../registry";
import { STATE_CODES, STATE_NAMES, isStateCode, stateNameSlug } from "../states";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe("states", () => {
  it("has the 50 states + DC", () => {
    expect(STATE_CODES).toHaveLength(51);
    expect(STATE_CODES).toContain("DC");
    expect(isStateCode("DC")).toBe(true);
    expect(isStateCode("PR")).toBe(false);
    expect(isStateCode("ca")).toBe(false);
  });

  it("derives slugs from names", () => {
    expect(stateNameSlug("CA")).toBe("california");
    expect(stateNameSlug("NY")).toBe("new-york");
    expect(stateNameSlug("NC")).toBe("north-carolina");
    expect(stateNameSlug("DC")).toBe("district-of-columbia");
  });
});

describe("registry completeness", () => {
  it("has 51 state markets (50 + DC) and 50 metro markets", () => {
    expect(STATE_MARKETS).toHaveLength(51);
    expect(STATE_MARKETS.map((m) => m.state).sort()).toEqual([...STATE_CODES].sort());
    expect(METRO_MARKETS).toHaveLength(50);
    expect(METRO_MARKETS.map((m) => m.metro)).toEqual([...METRO_IDS]);
    expect(MARKETS).toHaveLength(101);
  });

  it("ids are unique and well-formed", () => {
    const ids = MARKETS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of MARKETS) {
      if (m.kind === "state") expect(m.id).toBe(`state:${m.state}`);
      else expect(m.id).toBe(`metro:${m.metro}`);
      expect(marketById(m.id)).toBe(m);
    }
  });

  it("slugs and aliases are unique across ALL markets and never collide with each other", () => {
    const all = MARKETS.flatMap((m) => [m.slug, ...m.aliases]);
    const dupes = all.filter((s, i) => all.indexOf(s) !== i);
    expect(dupes).toEqual([]);
    for (const s of all) expect(s).toMatch(SLUG_RE);
  });

  it("no slug or alias is a reserved /play child", () => {
    expect(RESERVED_PLAY_SLUGS).toContain("summary");
    for (const m of MARKETS) {
      expect(RESERVED_PLAY_SLUGS).not.toContain(m.slug);
      for (const a of m.aliases) expect(RESERVED_PLAY_SLUGS).not.toContain(a);
    }
    expect(resolveMarketSlug("summary")).toBeNull();
    expect(resolveMarketSlug("SUMMARY")).toBeNull();
  });

  it("names and short names are present; states use STATE_NAMES", () => {
    for (const m of MARKETS) {
      expect(m.name.trim()).not.toBe("");
      expect(m.shortName.trim()).not.toBe("");
    }
    for (const m of STATE_MARKETS) {
      expect(m.name).toBe(STATE_NAMES[m.state!]);
      expect(m.shortName).toBe(m.state);
    }
  });

  it("nothing is forced off today", () => {
    expect(MARKETS.filter((m) => m.forced === "off")).toEqual([]);
  });
});

describe("resolveMarketSlug", () => {
  it.each(STATE_CODES.map((c) => [c]))("state %s resolves by its canonical slug", (code) => {
    const res = resolveMarketSlug(stateNameSlug(code));
    expect(res).toEqual({ market: stateMarket(code), canonical: true });
  });

  it.each(STATE_CODES.filter((c) => c !== "LA").map((c) => [c]))("state %s resolves by its postal-code alias", (code) => {
    const res = resolveMarketSlug(code.toLowerCase());
    expect(res?.market.id).toBe(`state:${code}`);
    expect(res?.canonical).toBe(false);
  });

  it("'la' is Los Angeles (spec alias); Louisiana is reached by 'louisiana' only", () => {
    expect(resolveMarketSlug("la")?.market.id).toBe("metro:la");
    expect(resolveMarketSlug("louisiana")).toEqual({ market: stateMarket("LA"), canonical: true });
    expect(stateMarket("LA")?.aliases).toEqual([]);
  });

  it("spec metro slugs and aliases", () => {
    expect(metroMarket("nyc").slug).toBe("nyc");
    expect(metroMarket("la").slug).toBe("los-angeles");
    expect(metroMarket("sf-bay").slug).toBe("sf-bay-area");
    const to = (s: string) => resolveMarketSlug(s)?.market.slug;
    expect(to("new-york-city")).toBe("nyc");
    expect(to("la")).toBe("los-angeles");
    for (const a of ["sf", "san-francisco", "bay-area"]) expect(to(a)).toBe("sf-bay-area");
    expect(resolveMarketSlug("san-jose")).toBeNull(); // San Jose is inside sf-bay, not its own market
  });

  it.each(METRO_MARKETS.map((m) => [m.slug]))("metro %s resolves canonically; its aliases redirect", (slug) => {
    const res = resolveMarketSlug(slug)!;
    expect(res.canonical).toBe(true);
    for (const a of res.market.aliases) {
      expect(resolveMarketSlug(a)).toEqual({ market: res.market, canonical: false });
    }
  });

  it("is case-insensitive (non-canonical casing redirects) and trims", () => {
    expect(resolveMarketSlug("California")).toEqual({ market: stateMarket("CA"), canonical: false });
    expect(resolveMarketSlug("NYC")?.canonical).toBe(false);
    expect(resolveMarketSlug("  nyc ")).toEqual({ market: metroMarket("nyc"), canonical: true });
  });

  it("unknown or empty → null", () => {
    expect(resolveMarketSlug("")).toBeNull();
    expect(resolveMarketSlug("atlantis")).toBeNull();
    expect(resolveMarketSlug("state:CA")).toBeNull();
  });

  it("stateMarket takes either case; rejects non-states", () => {
    expect(stateMarket("ca")?.id).toBe("state:CA");
    expect(stateMarket("XX")).toBeNull();
    expect(marketById("metro:san-jose")).toBeNull();
  });
});
