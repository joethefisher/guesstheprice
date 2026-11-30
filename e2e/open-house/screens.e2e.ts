import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { DATABASE_URL } from "./env.mjs";
import { DESKTOP, PHONE, hostOpenHouse, joinByLink, newPlayer, waitForReveal, waitForRound, type Player } from "./helpers";

/**
 * Design review captures (not a CI gate): the lobby, settings, round, reveal, scoreboard and
 * final screens at 390x844@2x and 1440x900 (plus the round at 390x664, a short phone), written to
 * design/staging/open-house/.
 * Run: OH_SCREENSHOTS=1 npx playwright test -c playwright.open-house.config.ts screens.e2e.ts
 *
 * To make the reveal look like a real game, guesses are spread around each house's real price,
 * read from the LOCAL e2e database (env.mjs refuses any other). Test-only; the app never does this.
 */
test.skip(!process.env.OH_SCREENSHOTS, "set OH_SCREENSHOTS=1 to capture design screenshots");

const OUT = path.join(process.cwd(), "design/staging/open-house");

async function settle(page: Page, ms = 1200) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

async function shot(p: Player, name: string) {
  await p.page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function priceOfCurrentHouse(db: PrismaClient, page: Page): Promise<number> {
  const bg = await page.locator('[style*="background-image"]').first().getAttribute("style");
  const url = /url\("?([^")]+)"?\)/.exec(bg ?? "")?.[1];
  const photo = url ? await db.photo.findFirst({ where: { url }, select: { listing: { select: { listPrice: true } } } }) : null;
  return photo?.listing.listPrice ?? 650_000;
}

async function slide(p: Player, frac: number) {
  const track = p.page.locator('[style*="touch-action: none"]').first();
  const box = (await track.boundingBox())!;
  await track.click({ position: { x: box.width * frac, y: box.height / 2 } });
}

async function lockTyped(p: Player, value: number) {
  await p.page.getByRole("tab", { name: "Type a number" }).click();
  await p.page.getByTestId("guess-input").fill(String(Math.round(value / 5000) * 5000));
  await p.page.getByTestId("lock-in").click();
  await expect(p.page.getByTestId("locked-guess")).toBeVisible();
}

test("capture open house screens", async ({ browser }) => {
  test.setTimeout(300_000);
  mkdirSync(OUT, { recursive: true });
  const db = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

  const host = await newPlayer(browser, "Hana", DESKTOP);
  const gus = await newPlayer(browser, "Gus", PHONE);
  const others = [await newPlayer(browser, "Ivy", DESKTOP), await newPlayer(browser, "Theo Park", DESKTOP), await newPlayer(browser, "Mara", DESKTOP)];
  const all = [host, gus, ...others];

  // settings (the create screen)
  await gus.page.goto("/open-house");
  await gus.page.getByTestId("host-name").fill("Gus");
  await settle(gus.page, 400);
  await shot(gus, "settings-mobile");
  await host.page.goto("/open-house");
  await host.page.getByTestId("host-name").fill("Hana");
  await settle(host.page, 400);
  await shot(host, "settings-desktop");

  // lobby
  const code = await hostOpenHouse(host, 3);
  const link = (await host.page.getByTestId("invite-link").getAttribute("title"))!;
  for (const p of [gus, ...others]) await joinByLink(p, link);
  for (const p of all) await expect(p.page.getByTestId("player-count")).toHaveText("5/12");
  await settle(host.page, 600);
  await shot(host, "lobby-desktop");
  await shot(gus, "lobby-mobile");
  expect(code).toHaveLength(6);

  await host.page.getByTestId("start-game").click();
  const factors: Record<string, number[]> = {
    Hana: [0.93, 1.18, 0.97],
    Gus: [1.22, 0.88, 1.31],
    Ivy: [0.78, 1.04, 0.83],
    "Theo Park": [1.07, 0.71, 1.12],
    Mara: [1.45, 0.95, 0.66],
  };

  for (let n = 1; n <= 3; n++) {
    for (const p of all) await waitForRound(p, n);
    const price = await priceOfCurrentHouse(db, host.page);
    if (n === 1) {
      // round: two players already locked, the host mid-guess on the slider
      await lockTyped(others[0], price * factors.Ivy[0]);
      await lockTyped(others[1], price * factors["Theo Park"][0]);
      await slide(host, 0.56);
      await slide(gus, 0.5);
      await settle(host.page, 2500);
      // "Lock it in" sits in the phone's fixed bottom bar: the guess shot scrolls to the slider
      await gus.page.getByTestId("guess-input-tabs").evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 140));
      await settle(gus.page, 300);
      await shot(gus, "round-mobile-guess");
      await gus.page.evaluate(() => window.scrollTo(0, 0));
      await settle(gus.page, 300);
      await shot(host, "round-desktop");
      await shot(gus, "round-mobile");
      await gus.page.setViewportSize({ width: 390, height: 664 });
      await settle(gus.page, 500);
      await shot(gus, "round-mobile-664");
      await gus.page.setViewportSize({ width: 390, height: 844 });
      await settle(gus.page, 300);
      await lockTyped(others[2], price * factors.Mara[0]);
      await lockTyped(host, price * factors.Hana[0]);
      await lockTyped(gus, price * factors.Gus[0]);
    } else {
      for (const p of all) await lockTyped(p, price * factors[p.name][n - 1]);
    }
    for (const p of all) await waitForReveal(p, n);

    if (n === 1) {
      await host.page.waitForTimeout(1600); // price ticker + axis marks
      await shot(host, "reveal-desktop");
      await shot(gus, "reveal-mobile");
    } else if (n === 2) {
      for (const p of [host, gus]) await p.page.getByRole("tab", { name: "Standings" }).click();
      await host.page.waitForTimeout(500);
      await shot(host, "scoreboard-desktop");
      await shot(gus, "scoreboard-mobile");
    } else {
      await host.page.getByTestId("next").click();
    }
  }

  for (const p of all) await expect(p.page.getByTestId("final")).toBeVisible({ timeout: 30_000 });
  await settle(host.page, 2500);
  await shot(host, "final-desktop");
  await shot(gus, "final-mobile");

  await db.$disconnect();
  for (const p of all) await p.ctx.close();
});
