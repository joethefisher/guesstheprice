import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

export const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } as const;
export const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
} as const;

export interface Frame {
  at: number;
  payload: string;
}

export interface Player {
  name: string;
  ctx: BrowserContext;
  page: Page;
  /** Every WebSocket frame this page received, in order (the no-leak audit reads it). */
  frames: Frame[];
}

export async function newPlayer(browser: Browser, name: string, opts: typeof DESKTOP | typeof PHONE = DESKTOP): Promise<Player> {
  const ctx = await browser.newContext({ ...opts });
  // next dev's floating dev-tools badge is not part of the app: keep it out of screenshots.
  await ctx.addInitScript(() => {
    const hide = () => {
      const s = document.createElement("style");
      s.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(s);
    };
    if (document.head) hide();
    else document.addEventListener("DOMContentLoaded", hide);
  });
  const page = await ctx.newPage();
  const frames: Frame[] = [];
  const record = (p: Page) =>
    p.on("websocket", (ws) => {
      ws.on("framereceived", (f) => frames.push({ at: Date.now(), payload: typeof f.payload === "string" ? f.payload : f.payload.toString("utf8") }));
    });
  record(page);
  return { name, ctx, page, frames };
}

/** Host from /open-house with `rounds` houses (and optionally a `timerSec` timer); returns the invite code. */
export async function hostOpenHouse(p: Player, rounds: number, opts: { timerSec?: number } = {}): Promise<string> {
  await p.page.goto("/open-house");
  await p.page.getByTestId("host-name").fill(p.name);
  const houses = p.page.getByTestId("settings-panel").locator("[data-value]").first();
  while (Number(await houses.getAttribute("data-value")) > rounds) await p.page.getByRole("button", { name: "Fewer houses" }).click();
  while (Number(await houses.getAttribute("data-value")) < rounds) await p.page.getByRole("button", { name: "More houses" }).click();
  if (opts.timerSec) {
    const timer = p.page.getByTestId("settings-panel").locator("[data-value]").nth(1);
    while (Number(await timer.getAttribute("data-value")) > opts.timerSec) await p.page.getByRole("button", { name: "Fewer seconds" }).click();
    while (Number(await timer.getAttribute("data-value")) < opts.timerSec) await p.page.getByRole("button", { name: "More seconds" }).click();
  }
  await p.page.getByTestId("host").click();
  await expect(p.page).toHaveURL(/\/join\/[A-Z0-9]{6}$/);
  const code = (await p.page.getByTestId("invite-code").textContent())!.trim();
  expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  return code;
}

/** Open the invite link and pass the name step. */
export async function joinByLink(p: Player, url: string): Promise<void> {
  await p.page.goto(url);
  await p.page.getByTestId("name-input").fill(p.name);
  await p.page.getByTestId("join").click();
  await expect(p.page.getByTestId("player-list")).toBeVisible();
}

/** Type the invite code on /open-house, then the name step. */
export async function joinByTypedCode(p: Player, code: string): Promise<void> {
  await p.page.goto("/open-house");
  await p.page.getByTestId("code-input").fill(code.toLowerCase());
  await p.page.getByTestId("join-code").click();
  await expect(p.page).toHaveURL(new RegExp(`/join/${code}$`));
  await p.page.getByTestId("name-input").fill(p.name);
  await p.page.getByTestId("join").click();
  await expect(p.page.getByTestId("player-list")).toBeVisible();
}

export async function waitForRound(p: Player, n: number): Promise<void> {
  await expect(p.page.getByText(new RegExp(`ROUND\\s*${String(n).padStart(2, "0")}`))).toBeVisible({ timeout: 30_000 });
  await expect(p.page.getByTestId("lock-strip")).toBeVisible();
}

export async function lockGuess(p: Player, value: number): Promise<void> {
  await p.page.getByRole("tab", { name: "Type a number" }).click();
  await p.page.getByTestId("guess-input").fill(String(value));
  await p.page.getByTestId("lock-in").click();
  await expect(p.page.getByTestId("locked-guess")).toBeVisible();
}

export async function waitForReveal(p: Player, n: number): Promise<number> {
  const reveal = p.page.getByTestId("reveal");
  await expect(reveal).toBeVisible({ timeout: 30_000 });
  await expect(reveal.getByText(new RegExp(`House ${n} of`))).toBeVisible();
  return Number(await p.page.getByTestId("actual-price").getAttribute("data-value"));
}

/**
 * No-leak audit (spec §9.1): before the frame that reveals `price`, no frame this page received
 * contains it as a number.
 */
export function assertNoEarlyAnswer(p: Player, price: number): void {
  const re = new RegExp(`(^|[^0-9])${price}([^0-9]|$)`);
  const idx = p.frames.findIndex((f) => f.payload.includes('"type":"reveal"') && f.payload.includes(`"actualPrice":${price}`));
  expect(idx, `${p.name} never received the reveal for ${price}`).toBeGreaterThanOrEqual(0);
  const early = p.frames.slice(0, idx).filter((f) => re.test(f.payload));
  expect(early.map((f) => f.payload.slice(0, 200)), `${p.name} saw ${price} before its reveal`).toEqual([]);
}
