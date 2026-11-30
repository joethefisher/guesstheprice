/**
 * The 50 states + DC: postal code → display name, and the URL slug derived
 * from the name. Spec: specs/market-modes.md §1.3.
 *
 * Copied (not imported) from src/app/cities/[state]/page.tsx: that page is
 * rewritten on the design/rebrand branch. Dedupe onto this module once the
 * rebrand merges.
 *
 * Pure and client-safe: no server imports.
 */

export const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina",
  ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee",
  TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
} as const;

export type StateCode = keyof typeof STATE_NAMES;

/** All 51 codes (50 states + DC), alphabetical by code. */
export const STATE_CODES: readonly StateCode[] = (Object.keys(STATE_NAMES) as StateCode[]).sort();

export function isStateCode(value: string): value is StateCode {
  return Object.prototype.hasOwnProperty.call(STATE_NAMES, value);
}

/** "New York" → "new-york", "District of Columbia" → "district-of-columbia". */
export function stateNameSlug(code: StateCode): string {
  return STATE_NAMES[code].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
