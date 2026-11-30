import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// FEATURE_OPEN_HOUSE off: /open-house and /join/[code] are indistinguishable from no page.
const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n)! } : undefined) }),
}));
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
const auth = vi.fn(async () => null);
vi.mock("@/lib/auth", () => ({ auth: () => auth() }));
const repo = { findOpenHouse: vi.fn(), username: vi.fn(async () => null) };
vi.mock("@/lib/open-house/deps", () => ({ openHouseDeps: () => ({ repo, store: null, now: () => Date.now() }) }));

import OpenHousePage, { generateMetadata as hostMeta } from "@/app/open-house/page";
import JoinPage, { generateMetadata as joinMeta } from "@/app/join/[code]/page";
import { devMemoryStore, getOpenHouseStore } from "@/lib/open-house/store";

const params = (code: string) => ({ params: Promise.resolve({ code }) });

beforeEach(() => {
  cookieJar.clear();
  repo.findOpenHouse.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Open House pages behind FEATURE_OPEN_HOUSE", () => {
  it.each([undefined, "", "0", "true", "on"])("flag %j: both pages 404 without touching the database", async (flag) => {
    if (flag === undefined) vi.stubEnv("FEATURE_OPEN_HOUSE", undefined as unknown as string);
    else vi.stubEnv("FEATURE_OPEN_HOUSE", flag);
    await expect(OpenHousePage()).rejects.toBeInstanceOf(NotFound);
    await expect(JoinPage(params("K7Q4XM"))).rejects.toBeInstanceOf(NotFound);
    expect(repo.findOpenHouse).not.toHaveBeenCalled();
    // the 404 carries no Open House title or description
    expect(await hostMeta()).toEqual({});
    expect(await joinMeta()).toEqual({});
  });

  it('flag "staff" without a staff cookie: 404', async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "staff");
    vi.stubEnv("STAFF_FLAG_TOKEN", "x".repeat(40));
    await expect(OpenHousePage()).rejects.toBeInstanceOf(NotFound);
    await expect(JoinPage(params("K7Q4XM"))).rejects.toBeInstanceOf(NotFound);
  });

  it('flag "1": the pages render; an unknown code shows the join error, a lower-case code redirects', async () => {
    vi.stubEnv("FEATURE_OPEN_HOUSE", "1");
    expect(await OpenHousePage()).toBeTruthy();
    expect((await hostMeta()).robots).toEqual({ index: false, follow: false });
    repo.findOpenHouse.mockResolvedValue(null);
    const el = (await JoinPage(params("K7Q4XM"))) as { props: { preview: { status: string } } };
    expect(el.props.preview.status).toBe("not_found");
    await expect(JoinPage(params("k7q4xm"))).rejects.toThrow("REDIRECT /join/K7Q4XM");
    repo.findOpenHouse.mockResolvedValue({ code: "K7Q4XM", status: "expired", expiresAt: new Date(Date.now() + 1000), createdByUserId: null });
    const ended = (await JoinPage(params("K7Q4XM"))) as { props: { preview: { status: string } } };
    expect(ended.props.preview.status).toBe("ended");
  });
});

describe("dev memory store", () => {
  it("only under next dev with the opt-in, never in a production build", () => {
    expect(devMemoryStore({ NODE_ENV: "production", OPEN_HOUSE_DEV_MEMORY_STORE: "1" })).toBeNull();
    expect(devMemoryStore({ NODE_ENV: "test", OPEN_HOUSE_DEV_MEMORY_STORE: "1" })).toBeNull();
    expect(devMemoryStore({ NODE_ENV: "development" })).toBeNull();
    const a = devMemoryStore({ NODE_ENV: "development", OPEN_HOUSE_DEV_MEMORY_STORE: "1" });
    expect(a).not.toBeNull();
    expect(devMemoryStore({ NODE_ENV: "development", OPEN_HOUSE_DEV_MEMORY_STORE: "1" })).toBe(a); // one per process
    expect(getOpenHouseStore({ NODE_ENV: "production", OPEN_HOUSE_DEV_MEMORY_STORE: "1" })).toBeNull();
  });
});
