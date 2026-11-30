/**
 * Answer-leak test for the public, sitemap'd SEO pages (same approach as the
 * daily answer-leak test: render what a crawler or player gets, deep-scan it
 * for every listing's exact price). Every home on these pages is playable in
 * free play, so no page may print a figure that is one home's answer:
 *   /cities/[state]/[city]                           page + metadata + OG image
 *   /cities/[state]/[city]/neighborhoods/[hood]      page + metadata
 * (/md serves these same pages as markdown, so it is covered by the HTML.)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

type Row = { id: string; city: string; state: string; neighborhood: string | null; listPrice: number; beds: number; sqft: number; isActive: boolean };
const h = vi.hoisted(() => ({ rows: [] as Row[], og: null as unknown }));

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(el: unknown) {
      h.og = el;
    }
  },
}));
vi.mock("@/lib/db", () => {
  const match = (r: Row, where: Record<string, unknown>) =>
    r.isActive &&
    ["city", "state", "neighborhood"].every((k) => {
      const w = where[k];
      if (w === undefined) return true;
      if (w && typeof w === "object") return r[k as keyof Row] != null; // { not: null }
      return r[k as keyof Row] === w;
    });
  return {
    prisma: {
      listing: {
        findMany: async ({ where }: { where: Record<string, unknown> }) => h.rows.filter((r) => match(r, where)),
        groupBy: async ({ by, where }: { by: (keyof Row)[]; where: Record<string, unknown> }) => {
          const groups = new Map<string, { row: Row; n: number }>();
          for (const r of h.rows.filter((x) => match(x, where))) {
            const k = by.map((b) => String(r[b])).join("|");
            const g = groups.get(k) ?? { row: r, n: 0 };
            g.n++;
            groups.set(k, g);
          }
          return [...groups.values()].map(({ row, n }) => ({
            ...Object.fromEntries(by.map((b) => [b, row[b]])),
            _count: { _all: n },
          }));
        },
      },
    },
  };
});

import CityPage, { generateMetadata as cityMeta } from "../[state]/[city]/page";
import CityOg from "../[state]/[city]/opengraph-image";
import NeighborhoodPage, { generateMetadata as hoodMeta } from "../[state]/[city]/neighborhoods/[neighborhood]/page";

// Distinctive prices, so a hit can only be a leak.
let seq = 0;
function homes(n: number, neighborhood: string | null, city = "Austin", state = "TX"): Row[] {
  return Array.from({ length: n }, () => {
    const i = seq++;
    return { id: `l${i}`, city, state, neighborhood, listPrice: 431_677 + i * 17_913, beds: 3, sqft: 1500 + i, isActive: true };
  });
}

/** Every way a page could print `price`: 431677, 431,677, $431,677. */
function leaks(text: string, rows: Row[]): number[] {
  return rows
    .map((r) => r.listPrice)
    .filter((p) => text.includes(String(p)) || text.includes(p.toLocaleString("en-US")));
}

/**
 * React 18's static renderer can't run async server components (the city
 * page's NearbyMarkets), so resolve those first, the way the RSC renderer
 * would, then render the plain tree. Client components (Link) are left to
 * the renderer.
 */
async function resolveAsync(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveAsync));
  if (!isValidElement(node)) return node;
  const { type, props } = node as ReactElement<{ children?: ReactNode }>;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") {
    return resolveAsync(await (type as (p: unknown) => Promise<ReactNode>)(props));
  }
  if (props?.children === undefined) return node;
  const children = await resolveAsync(props.children);
  // Spread, so static children stay static (no spurious missing-key warnings).
  return cloneElement(node, undefined, ...(Array.isArray(props.children) ? (children as ReactNode[]) : [children]));
}
async function render(el: Promise<ReactNode> | ReactNode): Promise<string> {
  return renderToStaticMarkup(<>{await resolveAsync(await el)}</>);
}
async function cityOutput(state: string, city: string): Promise<string> {
  const params = Promise.resolve({ state, city });
  const html = await render(CityPage({ params }));
  const meta = JSON.stringify(await cityMeta({ params }));
  h.og = null;
  await CityOg({ params });
  return html + meta + renderToStaticMarkup(h.og as ReactElement);
}
async function hoodOutput(state: string, city: string, neighborhood: string): Promise<string> {
  const params = Promise.resolve({ state, city, neighborhood });
  return (await render(NeighborhoodPage({ params }))) + JSON.stringify(await hoodMeta({ params }));
}

beforeEach(() => {
  seq = 0;
  h.rows = [];
});

describe("SEO pages never print a home's exact price", () => {
  it("liveness: the scanner finds a price however it is formatted", () => {
    const rows = homes(1, "X");
    const p = rows[0].listPrice;
    expect(leaks(`median ${p}`, rows)).toEqual([p]);
    expect(leaks(`Median price $${p.toLocaleString("en-US")}`, rows)).toEqual([p]);
    expect(leaks("nothing here", rows)).toEqual([]);
  });

  it("neighborhood pages with 2, 3 and 9 homes show no median price (1-home hoods get no page)", async () => {
    const sizes = { Clarksville: 2, Hyde: 3, Mueller: 9 };
    h.rows.push(...homes(1, "Barton"));
    await expect(hoodOutput("tx", "austin", "barton")).rejects.toThrow("notFound");
    for (const [hood, n] of Object.entries(sizes)) h.rows.push(...homes(n, hood));
    for (const [hood, n] of Object.entries(sizes)) {
      const out = await hoodOutput("tx", "austin", hood.toLowerCase());
      expect(out).toContain(`Guess ${hood} home prices`); // the page really rendered
      expect(out).toContain(`${n} active listings`);
      expect(out).not.toContain("Median price");
      expect(out).not.toContain("Median list around");
      expect(leaks(out, h.rows)).toEqual([]);
    }
  });

  it("a neighborhood with 12 homes shows a rounded median, not any home's price", async () => {
    h.rows.push(...homes(12, "Zilker"), ...homes(2, "Barton"));
    const out = await hoodOutput("tx", "austin", "zilker");
    expect(out).toContain("Median price");
    expect(out).toMatch(/Median list around \$\d{3},000\./);
    expect(leaks(out, h.rows)).toEqual([]);
  });

  it("city page, metadata and OG image: no median under 10 homes; rounded above; never exact", async () => {
    h.rows.push(...homes(3, "Barton"), ...homes(3, null));
    let out = await cityOutput("tx", "austin");
    expect(out).toContain("Guess Austin, TX home prices");
    expect(out).not.toContain("Median price");
    expect(out).not.toContain("Median list around");
    expect(leaks(out, h.rows)).toEqual([]);

    h.rows.push(...homes(9, "Zilker"));
    out = await cityOutput("tx", "austin");
    expect(out).toContain("Median price");
    expect(out).toContain("Median list around");
    expect(leaks(out, h.rows)).toEqual([]);
  });
});
