// Generates fixtures/listings.json: 40 SYNTHETIC houses for FixtureDealer (tests, wrangler dev,
// staging until P1). Not real listings. Deterministic (seeded), so the file is reproducible:
//   node scripts/gen-fixtures.mjs > fixtures/listings.json
// Photo URLs use the reserved .invalid TLD and never contain the listing id, so the no-leak
// tests can search frames for the id.
let seed = 0x9e3779b9;
const rand = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
};
const pick = (a) => a[Math.floor(rand() * a.length)];
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");

const places = [
  ["Austin", "TX", 30.27, -97.74, ["Zilker", "Mueller", "Hyde Park"]],
  ["Denver", "CO", 39.74, -104.99, ["Highlands", "Wash Park", "Five Points"]],
  ["Portland", "OR", 45.52, -122.68, ["Alberta", "Sellwood", "Pearl"]],
  ["Raleigh", "NC", 35.78, -78.64, ["Oakwood", "Five Points", "Boylan Heights"]],
  ["Phoenix", "AZ", 33.45, -112.07, ["Arcadia", "Encanto", "Coronado"]],
  ["Chicago", "IL", 41.88, -87.63, ["Logan Square", "Lincoln Square", "Bridgeport"]],
  ["Nashville", "TN", 36.16, -86.78, ["East Nashville", "Germantown", "12 South"]],
  ["Tampa", "FL", 27.95, -82.46, ["Seminole Heights", "Hyde Park", "Ybor"]],
];
const types = ["Single Family", "Townhouse", "Condo", "Bungalow"];
const streets = ["Fixture", "Sample", "Example", "Test", "Mock", "Demo"];

const out = [];
for (let i = 0; i < 40; i++) {
  const [city, state, lat0, lng0, hoods] = pick(places);
  const lat = +(lat0 + (rand() - 0.5) * 0.2).toFixed(6);
  const lng = +(lng0 + (rand() - 0.5) * 0.2).toFixed(6);
  const beds = 1 + Math.floor(rand() * 5);
  const sqft = 600 + Math.floor(rand() * 3400);
  // distinctive 6-7 digit asking prices (no round numbers), $180k-$2.9M
  const answer = 180_000 + Math.floor(rand() * 2_720_000) + 7;
  out.push({
    listing: {
      id: `fxl_${hex(16)}`,
      neighborhood: pick(hoods),
      city,
      state,
      beds,
      baths: Math.max(1, beds - 1 + (rand() < 0.5 ? 0.5 : 0)),
      sqft,
      lotSqft: rand() < 0.2 ? null : sqft * 2 + Math.floor(rand() * 6000),
      yearBuilt: 1905 + Math.floor(rand() * 118),
      yearSold: rand() < 0.3 ? null : 1995 + Math.floor(rand() * 28),
      homeType: pick(types),
      photos: Array.from({ length: 3 }, (_, k) => ({
        url: `https://fixtures.invalid/photos/${hex(12)}/${k}.jpg`,
        caption: null,
        thumbnailUrl: null,
      })),
      map: { centroid: { lat: Math.floor(lat * 100) / 100 + 0.005, lng: Math.floor(lng * 100) / 100 + 0.005 }, zoom: 14 },
    },
    answer,
    streetAddress: `${100 + Math.floor(rand() * 8900)} ${pick(streets)} ${pick(["St", "Ave", "Ln", "Way"])}`,
    exact: { lat, lng },
  });
}
process.stdout.write(JSON.stringify(out, null, 1) + "\n");
