import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  METRO_IDS,
  METRO_MAP_VERSION,
  METROS,
  findMapConflicts,
  isMetroId,
  metroMapCanonical,
  metroStates,
  normalizeCity,
  normalizeZip,
  resolveMetro,
} from "../metros";
import { isStateCode } from "../states";

const r = (city: string, state: string, zipCode?: string | null) => resolveMetro({ city, state, zipCode });

describe("normalizeCity", () => {
  it("lowercases, strips diacritics, collapses punctuation and spacing", () => {
    expect(normalizeCity("La Cañada Flintridge")).toBe("la canada flintridge");
    expect(normalizeCity("  STATEN   island ")).toBe("staten island");
    expect(normalizeCity("St. Albans")).toBe("st albans");
    expect(normalizeCity("Fuquay-Varina")).toBe("fuquay varina");
    expect(normalizeCity("Lee's Summit")).toBe("lees summit");
    expect(normalizeCity("Town 'n' Country")).toBe("town n country");
  });

  it("never expands abbreviations (variants are listed explicitly)", () => {
    expect(normalizeCity("St Albans")).not.toBe(normalizeCity("Saint Albans"));
  });
});

describe("normalizeZip", () => {
  it("keeps 5 digits, drops ZIP+4, restores a stripped leading zero", () => {
    expect(normalizeZip("11215")).toBe("11215");
    expect(normalizeZip("10001-1234")).toBe("10001");
    expect(normalizeZip("100011234")).toBe("10001");
    expect(normalizeZip("2116")).toBe("02116");
    expect(normalizeZip(" 94070 ")).toBe("94070");
  });

  it("returns null for missing or junk values", () => {
    expect(normalizeZip(null)).toBeNull();
    expect(normalizeZip(undefined)).toBeNull();
    expect(normalizeZip("")).toBeNull();
    expect(normalizeZip("abc")).toBeNull();
    expect(normalizeZip("123")).toBeNull();
  });
});

describe("resolveMetro: spec §8 cases (updated for 50 metros)", () => {
  it("keys by state: Glendale is LA, NYC, Phoenix, Denver or Milwaukee", () => {
    expect(r("Glendale", "CA")).toBe("la");
    expect(r("Glendale", "NY")).toBe("nyc");
    expect(r("Glendale", "AZ")).toBe("phoenix");
    expect(r("Glendale", "CO")).toBe("denver");
    expect(r("Glendale", "WI")).toBe("milwaukee");
    expect(r("Glendale", "OR")).toBeNull();
  });

  it("Newark: Bay Area in CA, Philadelphia in DE, unmapped in NJ (NYC is 5 boroughs)", () => {
    expect(r("Newark", "CA")).toBe("sf-bay");
    expect(r("Newark", "DE")).toBe("philadelphia");
    expect(r("Newark", "NJ")).toBeNull();
    expect(r("Newark", "OH")).toBe("columbus");
  });

  it("Richmond: VA metro, Bay Area in CA", () => {
    expect(r("Richmond", "VA")).toBe("richmond");
    expect(r("Richmond", "CA")).toBe("sf-bay");
    expect(r("Richmond", "TX")).toBe("houston");
  });

  it("NYC ZIP rules catch junk labels; Floral Park/Bellerose resolve by ZIP only", () => {
    expect(r("Ny", "NY", "11215")).toBe("nyc");
    expect(r("Floral Park", "NY", "11001")).toBeNull();
    expect(r("Floral Park", "NY", "11004")).toBe("nyc");
    expect(r("Floral Park", "NY")).toBeNull();
    expect(r("Bellerose", "NY", "11426")).toBe("nyc");
    expect(r("Bellerose", "NY", "11001")).toBeNull();
  });

  it("diacritics, case and spacing", () => {
    expect(r("La Cañada Flintridge", "CA")).toBe("la");
    expect(r("La Canada Flintridge", "CA")).toBe("la");
    expect(r("LA CANADA-FLINTRIDGE", "ca")).toBe("la");
    expect(r("  los   angeles ", " ca ")).toBe("la");
  });
});

describe("resolveMetro: NYC boroughs and how they appear in Listing.city", () => {
  it.each([
    ["New York"], ["new york"], ["Manhattan"], ["Brooklyn"], ["BROOKLYN"], ["Bronx"], ["The Bronx"],
    ["Staten Island"], ["staten  island"], ["Queens"], ["Astoria"], ["Long Island City"], ["Flushing"],
    ["Jamaica"], ["Forest Hills"], ["Saint Albans"], ["St. Albans"], ["Far Rockaway"],
  ])("%s, NY → nyc (no ZIP)", (city) => {
    expect(r(city, "NY")).toBe("nyc");
  });

  it("borough ZIPs map whatever the label (Queens has no 'Queens' rows from the provider)", () => {
    expect(r("Some Neighborhood", "NY", "11375")).toBe("nyc"); // Forest Hills, Queens
    expect(r("Unknown", "NY", "10301")).toBe("nyc"); // Staten Island
    expect(r("Unknown", "NY", "10451")).toBe("nyc"); // Bronx
    expect(r("Unknown", "NY", "11101")).toBe("nyc"); // Long Island City
    expect(r("Unknown", "NY", "11691")).toBe("nyc"); // Far Rockaway
  });

  it("stays the 5 boroughs: Yonkers, Westchester, Long Island, NJ are out", () => {
    expect(r("Yonkers", "NY", "10701")).toBeNull();
    expect(r("Scarsdale", "NY", "10583")).toBeNull();
    expect(r("Hempstead", "NY", "11550")).toBeNull();
    expect(r("Jersey City", "NJ", "07302")).toBeNull();
    expect(r("Hoboken", "NJ")).toBeNull();
  });

  it("ZIP rules only apply in their own state", () => {
    expect(r("Somewhere", "NJ", "10001")).toBeNull();
    // Other states' Brooklyns never become NYC.
    expect(r("Brooklyn", "MD", "21225")).toBe("baltimore");
    expect(r("Brooklyn", "OH")).toBe("cleveland");
    expect(r("Brooklyn", "MI")).toBeNull();
  });
});

describe("resolveMetro: ZIP rules settle name clashes", () => {
  it("San Carlos / Mission Hills in San Diego vs the Peninsula and LA", () => {
    expect(r("San Carlos", "CA", "92119")).toBe("san-diego");
    expect(r("San Carlos", "CA", "94070")).toBe("sf-bay");
    expect(r("San Carlos", "CA")).toBe("sf-bay");
    expect(r("Mission Hills", "CA", "92103")).toBe("san-diego");
    expect(r("Mission Hills", "CA", "91345")).toBe("la");
  });

  it("Brentwood: LA neighbourhood by ZIP, Contra Costa city by name", () => {
    expect(r("Brentwood", "CA", "90049")).toBe("la");
    expect(r("Brentwood", "CA", "94513")).toBe("sf-bay");
    expect(r("Brentwood", "TN")).toBe("nashville");
    expect(r("Brentwood", "MD")).toBe("washington-dc");
  });

  it("Cincinnati township values map by ZIP; Dayton's same-named townships don't", () => {
    expect(r("Green Township", "OH", "45247")).toBe("cincinnati");
    expect(r("Springfield Township", "OH", "45231")).toBe("cincinnati");
    expect(r("Washington Township", "OH", "45459")).toBeNull();
    expect(r("Green Township", "OH")).toBeNull();
  });

  it("every Rhode Island ZIP is Providence", () => {
    expect(r("Anywhere", "RI", "02840")).toBe("providence");
    expect(r("Anywhere", "RI", "02903")).toBe("providence");
  });

  it("4-digit New England ZIPs are padded before matching", () => {
    expect(r("Back Bay", "MA", "2116")).toBe("boston");
  });
});

describe("resolveMetro: CBSA boundaries", () => {
  it("LA is LA + Orange County; the Inland Empire and Ventura are not", () => {
    expect(r("Woodland Hills", "CA")).toBe("la");
    expect(r("Beverly Hills", "CA")).toBe("la");
    expect(r("Irvine", "CA")).toBe("la");
    expect(r("Riverside", "CA")).toBe("inland-empire");
    expect(r("Moreno Valley", "CA")).toBe("inland-empire");
    expect(r("Rancho Cucamonga", "CA", "91730")).toBe("inland-empire");
    expect(r("Thousand Oaks", "CA", "91360")).toBeNull();
  });

  it("SF Bay includes San Jose and the South Bay; not Napa, Solano, Santa Cruz", () => {
    expect(r("San Jose", "CA")).toBe("sf-bay");
    expect(r("Sunnyvale", "CA")).toBe("sf-bay");
    expect(r("Oakland", "CA")).toBe("sf-bay");
    expect(r("San Rafael", "CA")).toBe("sf-bay");
    expect(r("Vallejo", "CA", "94590")).toBeNull();
    expect(r("Napa", "CA")).toBeNull();
    expect(r("Santa Cruz", "CA", "95060")).toBeNull();
  });

  it("separate CBSAs stay out: Boulder, Durham, Ann Arbor, Tucson, Dayton", () => {
    expect(r("Boulder", "CO")).toBeNull();
    expect(r("Durham", "NC")).toBeNull();
    expect(r("Ann Arbor", "MI", "48104")).toBeNull();
    expect(r("Tucson", "AZ")).toBeNull();
    expect(r("Dayton", "OH")).toBeNull();
  });

  it("multi-state metros", () => {
    expect(r("Kansas City", "MO")).toBe("kansas-city");
    expect(r("Kansas City", "KS")).toBe("kansas-city");
    expect(r("Overland Park", "KS")).toBe("kansas-city");
    expect(r("Vancouver", "WA")).toBe("portland");
    expect(r("Cherry Hill", "NJ")).toBe("philadelphia");
    expect(r("Covington", "KY")).toBe("cincinnati");
    expect(r("Arlington", "VA")).toBe("washington-dc");
    expect(r("Southaven", "MS")).toBe("memphis");
    expect(r("Fort Mill", "SC")).toBe("charlotte");
    expect(r("Kenosha", "WI")).toBe("chicago");
    expect(r("Jeffersonville", "IN")).toBe("louisville");
    expect(r("Portsmouth", "NH")).toBe("boston");
    expect(r("Fall River", "MA")).toBe("providence");
  });

  it("same name, different state", () => {
    expect(r("Portland", "OR")).toBe("portland");
    expect(r("Portland", "TN")).toBe("nashville");
    expect(r("Portland", "ME")).toBeNull();
    expect(r("Aurora", "CO")).toBe("denver");
    expect(r("Aurora", "IL")).toBe("chicago");
    expect(r("Aurora", "IN")).toBe("cincinnati");
  });

  it("explicit spelling variants", () => {
    expect(r("Lee's Summit", "MO")).toBe("kansas-city");
    expect(r("Lees Summit", "MO")).toBe("kansas-city");
    expect(r("O'Fallon", "MO")).toBe("st-louis");
    expect(r("O Fallon", "IL")).toBe("st-louis");
    expect(r("Saint Paul", "MN")).toBe("minneapolis");
    expect(r("St. Paul", "MN")).toBe("minneapolis");
    expect(r("Mt. Juliet", "TN")).toBe("nashville");
    expect(r("Land O Lakes", "FL")).toBe("tampa");
  });
});

describe("resolveMetro: suburbs carry the slug-quirk metros (Orlando 75, Philadelphia 41, Detroit 314, Raleigh 437)", () => {
  it.each([
    ["Kissimmee", "FL", "orlando"], ["Winter Park", "FL", "orlando"], ["Sanford", "FL", "orlando"], ["Clermont", "FL", "orlando"],
    ["King of Prussia", "PA", "philadelphia"], ["Bensalem", "PA", "philadelphia"], ["Wilmington", "DE", "philadelphia"],
    ["Dearborn", "MI", "detroit"], ["Troy", "MI", "detroit"], ["Sterling Heights", "MI", "detroit"], ["Novi", "MI", "detroit"],
    ["Cary", "NC", "raleigh"], ["Apex", "NC", "raleigh"], ["Wake Forest", "NC", "raleigh"], ["Fuquay Varina", "NC", "raleigh"],
  ])("%s, %s → %s", (city, state, metro) => {
    expect(r(city, state)).toBe(metro);
  });

  it("core-city ZIPs map whatever the label", () => {
    expect(r("Fishtown", "PA", "19125")).toBe("philadelphia");
    expect(r("Lake Nona", "FL", "32827")).toBe("orlando");
    expect(r("Corktown", "MI", "48216")).toBe("detroit");
    expect(r("North Hills", "NC", "27609")).toBe("raleigh");
  });
});

describe("map invariants", () => {
  it("has exactly 50 unique metro ids, all defined", () => {
    expect(METRO_IDS).toHaveLength(50);
    expect(new Set(METRO_IDS).size).toBe(50);
    expect(Object.keys(METROS).sort()).toEqual([...METRO_IDS].sort());
    expect(isMetroId("nyc")).toBe(true);
    expect(isMetroId("san-jose")).toBe(false);
  });

  it("no (state, city), (state, zip3) or (state, zip5) belongs to two metros or repeats", () => {
    expect(findMapConflicts()).toEqual([]);
  });

  it.each(METRO_IDS.map((id) => [id]))("%s is well-formed", (id) => {
    const d = METROS[id];
    expect(d.name.trim()).not.toBe("");
    expect(d.shortName.trim()).not.toBe("");
    expect(d.basis).toMatch(/CBSA|CSA|boroughs/);
    const states = Object.keys(d.cities);
    expect(states.length).toBeGreaterThan(0);
    for (const st of states) {
      expect(isStateCode(st)).toBe(true);
      const names = d.cities[st as keyof typeof d.cities]!;
      expect(names.length).toBeGreaterThan(0);
      for (const n of names) expect(normalizeCity(n)).not.toBe("");
    }
    for (const [st, zips] of Object.entries(d.zip3 ?? {})) {
      expect(isStateCode(st)).toBe(true);
      for (const z of zips!) expect(z).toMatch(/^\d{3}$/);
    }
    for (const [st, zips] of Object.entries(d.zip5 ?? {})) {
      expect(isStateCode(st)).toBe(true);
      for (const z of zips!) expect(z).toMatch(/^\d{5}$/);
    }
    // the core city (first name listed in the first state) resolves to this metro
    const [firstState] = states;
    const core = d.cities[firstState as keyof typeof d.cities]![0];
    expect(resolveMetro({ city: core, state: firstState })).toBe(id);
    expect(metroStates(id)).toEqual(expect.arrayContaining(states));
  });

  // Fails on ANY membership change (cities, ZIP rules; display text is
  // excluded). Bump METRO_MAP_VERSION, then update both values below (the new
  // hash is in the failure diff). After deploy, re-run the metro backfill
  // (M2+) so stored Listing.metro matches the new map.
  it("fingerprint matches METRO_MAP_VERSION", () => {
    const sha256 = createHash("sha256").update(metroMapCanonical()).digest("hex");
    expect({ version: METRO_MAP_VERSION, sha256 }).toEqual({
      version: 1,
      sha256: "9b875c973f041911e3843af5c245dd8fa2fbad5ea66d4cd565eab4f42fb2366b",
    });
  });
});
