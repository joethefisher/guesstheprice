/**
 * Seed a LOCAL / CI Postgres with synthetic playable listings for the Open House end-to-end
 * suite (playwright.open-house.config.ts). Fictional addresses and prices, flat-colour photos:
 * no production data, so nothing here can leak a real listing's answer (the repo is public).
 *
 *   OH_E2E_DATABASE_URL=postgresql://ci:ci@localhost:5432/ci npx tsx scripts/open-house-e2e-seed.ts
 *
 * Refuses any database that isn't on localhost. Idempotent (fixed ids, upserts).
 */
import { PrismaClient } from "@prisma/client";

const url = process.env.OH_E2E_DATABASE_URL ?? "postgresql://gtp@127.0.0.1:54337/gtp";
if (!/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) {
  console.error("open-house-e2e-seed: refusing a non-local database");
  process.exit(1);
}

const CITIES: [string, string, string | null, number, number][] = [
  ["Austin", "TX", "Hyde Park", 30.31, -97.73],
  ["Portland", "OR", "Sellwood", 45.47, -122.65],
  ["Denver", "CO", "Highland", 39.76, -105.01],
  ["Raleigh", "NC", null, 35.78, -78.64],
  ["Tucson", "AZ", "Sam Hughes", 32.23, -110.94],
  ["Madison", "WI", null, 43.07, -89.4],
  ["Savannah", "GA", "Ardsley Park", 32.05, -81.1],
  ["Boise", "ID", "North End", 43.63, -116.21],
  ["Richmond", "VA", "The Fan", 37.55, -77.47],
  ["Omaha", "NE", "Dundee", 41.26, -96.0],
];
const STREETS = ["Maple St", "Cedar Ave", "Birch Ln", "Willow Ct", "Juniper Dr", "Aspen Way"];
const COLOURS = ["#c9b79c", "#a8c5da", "#b7c4a4", "#d8c3a5", "#9fb3c8", "#c4a99a"];

/** A flat-colour 4:3 placeholder photo (a data URI: no network in CI). */
const photo = (hex: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="${hex}"/></svg>`)}`;

async function main() {
  const db = new PrismaClient({ datasources: { db: { url } } });
  let n = 0;
  for (let i = 0; i < 30; i++) {
    const [city, state, neighborhood, lat, lng] = CITIES[i % CITIES.length];
    const id = `e2e_oh_${String(i).padStart(2, "0")}`;
    const price = 180_000 + ((i * 7919) % 40) * 45_000;
    const data = {
      source: "seed",
      streetAddress: `${100 + i * 37} ${STREETS[i % STREETS.length]}`,
      neighborhood,
      city,
      state,
      latitude: lat + (i % 5) * 0.004,
      longitude: lng - (i % 7) * 0.004,
      beds: 1 + (i % 5),
      baths: 1 + (i % 4) * 0.5,
      sqft: 900 + ((i * 131) % 2400),
      lotSqft: i % 3 === 0 ? null : 3000 + ((i * 577) % 9000),
      yearBuilt: 1910 + ((i * 13) % 110),
      homeType: "single_family",
      listPrice: price,
      soldPrice: Math.round(price * 0.8),
      isActive: true,
      qualityScore: 80,
    };
    await db.listing.upsert({ where: { id }, create: { id, ...data }, update: data });
    await db.photo.deleteMany({ where: { listingId: id } });
    await db.photo.createMany({
      data: [0, 1, 2].map((k) => ({ listingId: id, url: photo(COLOURS[(i + k) % COLOURS.length]), ordering: k })),
    });
    n++;
  }
  console.log(`open-house-e2e-seed: ${n} synthetic listings`);
  await db.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
