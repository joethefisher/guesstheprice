import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { DESKTOP, PHONE, hostOpenHouse, joinByLink, lockGuess, newPlayer, waitForReveal, waitForRound, type Player } from "./helpers";

/**
 * PR #21 review fixes, against the real worker (wrangler dev) and Next: the phone player's socket
 * runs through a fault-injecting route (Playwright routeWebSocket), so the network can lose a
 * guess and kill the socket, go half-open (frames vanish both ways, the socket looks open), or
 * refuse connections for a while.
 *
 *  1. BLOCKER: a guess lost in a dying socket is resent after the reconnect and locks.
 *  2. MAJOR: a guess into a half-open socket is noticed (5 s unanswered → probe → no pong) and locks.
 *  3. MAJOR: `online` probes a half-open socket and replaces it.
 *  4. MAJOR: a 12 s outage: retries never more than ~3 s apart, back within ~3 s of the network.
 *  Then the layout and a11y fixes on a 390-wide phone: Lock it in on screen without scrolling at
 *  390x844 and 390x664, 44 px targets, the reveal as a focused modal over an inert page.
 */

/**
 * Gaps between reconnect attempts: the client's 3 s cap + a ticket fetch and the upgrade (slow on
 * a CI runner's next dev). Even at the slack, two attempts land inside the 10 s resume grace.
 */
const CAP_MS = 3_000;
const SLACK_MS = 1_500;

interface Net {
  /** New connection attempts (ms timestamps). */
  opens: number[];
  /** Guess frames the page sent (whether or not they reached the server). */
  guessFrames: string[];
  /** Lose the next guess frame and kill that socket (both sides closed). */
  loseNextGuess(): void;
  /** Every open socket goes half-open: nothing passes either way, no close reaches the page. */
  strand(): void;
  /** Kill every socket and refuse new ones until up(). */
  down(): void;
  up(): void;
}

async function faultyNetwork(page: Page): Promise<Net> {
  let refusing = false;
  let loseGuess = false;
  const live: { page: WebSocketRoute; server: WebSocketRoute; dead: boolean }[] = [];
  const net: Net = {
    opens: [],
    guessFrames: [],
    loseNextGuess: () => {
      loseGuess = true;
    },
    strand: () => {
      for (const s of live) s.dead = true;
    },
    down: () => {
      refusing = true;
      for (const s of live.splice(0)) {
        s.dead = true;
        void s.page.close({ code: 1001, reason: "e2e: network down" });
        void s.server.close();
      }
    },
    up: () => {
      refusing = false;
    },
  };
  await page.routeWebSocket(/\/parties\/open-house\//, (ws) => {
    net.opens.push(Date.now());
    if (refusing) {
      void ws.close({ code: 1001, reason: "e2e: network down" });
      return;
    }
    const server = ws.connectToServer();
    const s = { page: ws, server, dead: false };
    live.push(s);
    ws.onMessage((m) => {
      if (s.dead) return;
      if (typeof m === "string" && m.includes('"type":"guess"')) {
        net.guessFrames.push(m);
        if (loseGuess) {
          // the guess never reaches the server, and the socket dies under it
          loseGuess = false;
          s.dead = true;
          void ws.close({ code: 1001, reason: "e2e: socket died" });
          void server.close();
          return;
        }
      }
      server.send(m);
    });
    server.onMessage((m) => {
      if (!s.dead) ws.send(m);
    });
    server.onClose((code, reason) => {
      if (!s.dead) void ws.close({ code, reason });
    });
    ws.onClose(() => {
      void server.close();
    });
  });
  return net;
}

async function typeGuess(p: Player, value: number) {
  await p.page.getByRole("tab", { name: "Type a number" }).click();
  await p.page.getByTestId("guess-input").fill(String(value));
}

async function finishRound(host: Player, gus: Player, n: number, hostGuess: number) {
  await lockGuess(host, hostGuess);
  await waitForReveal(host, n);
  await waitForReveal(gus, n);
  await host.page.getByTestId("next").click();
}

test("resilience: lost guess, half-open sockets, a 12 s outage", async ({ browser }) => {
  test.setTimeout(240_000);
  const host = await newPlayer(browser, "Hana", DESKTOP);
  const gus = await newPlayer(browser, "Gus", PHONE);
  const net = await faultyNetwork(gus.page);

  const code = await hostOpenHouse(host, 3, { timerSec: 120 });
  await joinByLink(gus, `/join/${code}`);
  await host.page.getByTestId("start-game").click();
  for (const p of [host, gus]) await waitForRound(p, 1);

  // --- 1. BLOCKER: the socket dies right after "Lock it in", the guess with it.
  await typeGuess(gus, 610_000);
  net.loseNextGuess();
  const opensBefore = net.opens.length;
  await gus.page.getByTestId("lock-in").click();
  await expect(gus.page.getByTestId("locked-guess")).toContainText("$610,000", { timeout: 10_000 });
  expect(net.opens.length).toBeGreaterThan(opensBefore); // it reconnected
  expect(net.guessFrames.filter((f) => f.includes("610000"))).toHaveLength(2); // lost once, resent once
  await expect(host.page.getByTestId("lock-count")).toHaveText("1 of 2 locked in");
  await finishRound(host, gus, 1, 450_000);

  // --- 2. MAJOR: a guess into a half-open socket.
  for (const p of [host, gus]) await waitForRound(p, 2);
  await gus.page.waitForTimeout(500);
  net.strand();
  await typeGuess(gus, 720_000);
  const clicked = Date.now();
  await gus.page.getByTestId("lock-in").click();
  await expect(gus.page.getByTestId("lock-in")).toHaveText(/Locking in/);
  await expect(gus.page.getByTestId("locked-guess")).toContainText("$720,000", { timeout: 15_000 });
  const lockedAfter = Date.now() - clicked;
  // 5 s unanswered + 4 s probe + a reconnect: far from the 58.9 s the review measured
  expect(lockedAfter).toBeLessThan(12_000);
  await expect(host.page.getByTestId("lock-count")).toHaveText("1 of 2 locked in");
  console.log(`[resilience] half-open guess locked ${(lockedAfter / 1000).toFixed(1)} s after the click`);
  await finishRound(host, gus, 2, 800_000);

  // --- 3. MAJOR: back online with a half-open socket: the probe replaces it.
  for (const p of [host, gus]) await waitForRound(p, 3);
  await gus.page.waitForTimeout(500);
  net.strand();
  const before = net.opens.length;
  const online = Date.now();
  await gus.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => net.opens.length, { timeout: 8_000 }).toBeGreaterThan(before);
  const replacedAfter = net.opens[before] - online;
  expect(replacedAfter).toBeLessThan(4_000 + 2_000); // PROBE_TIMEOUT_MS + a ticket fetch
  await expect(gus.page.getByTestId("reconnecting")).toHaveCount(0, { timeout: 5_000 });
  console.log(`[resilience] online → half-open socket replaced after ${(replacedAfter / 1000).toFixed(1)} s`);

  // --- 4. MAJOR: a 12 s outage. Retries stay ≤ ~3 s apart; back within ~3 s of the network.
  const cut = Date.now();
  net.down();
  await expect(gus.page.getByTestId("reconnecting")).toBeVisible({ timeout: 5_000 });
  await gus.page.waitForTimeout(12_000 - (Date.now() - cut));
  net.up();
  const restored = Date.now();
  await expect(gus.page.getByTestId("reconnecting")).toHaveCount(0, { timeout: 10_000 });
  const backAfter = Date.now() - restored;
  const attempts = net.opens.filter((t) => t >= cut);
  const gaps = attempts.map((t, i) => t - (i === 0 ? cut : attempts[i - 1]));
  console.log(`[resilience] 12 s outage: attempts at ${attempts.map((t) => ((t - cut) / 1000).toFixed(1)).join(", ")} s; back ${(backAfter / 1000).toFixed(1)} s after the network`);
  expect(attempts.length).toBeGreaterThanOrEqual(5);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(CAP_MS + SLACK_MS);
  expect(backAfter).toBeLessThanOrEqual(CAP_MS + SLACK_MS);
  // still in round 3, and the guess still goes through
  await lockGuess(gus, 905_000);
  await finishRound(host, gus, 3, 990_000);
  await expect(gus.page.getByTestId("final")).toBeVisible({ timeout: 30_000 });

  for (const p of [host, gus]) await p.ctx.close();
});

test("phone layout and a11y: Lock it in above the fold, 44 px targets, the reveal is a focused modal", async ({ browser }) => {
  const host = await newPlayer(browser, "Hana", DESKTOP);
  const gus = await newPlayer(browser, "Gus", PHONE);
  const code = await hostOpenHouse(host, 1, { timerSec: 60 });

  // lobby (host): switches and Manage are 44 px tall targets
  await joinByLink(gus, `/join/${code}`);
  for (const sw of await host.page.getByRole("switch").all()) {
    const b = (await sw.boundingBox())!;
    expect(b.height, "switch height").toBeGreaterThanOrEqual(44);
    expect(b.width, "switch width").toBeGreaterThanOrEqual(44);
  }
  const manage = (await host.page.getByRole("button", { name: "Manage Gus" }).boundingBox())!;
  expect(manage.width).toBeGreaterThanOrEqual(44);
  expect(manage.height).toBeGreaterThanOrEqual(44);

  await host.page.getByTestId("start-game").click();
  for (const p of [host, gus]) await waitForRound(p, 1);

  // a timed round on a 390x844 phone, then 390x664: Lock it in is on screen without scrolling
  for (const height of [844, 664]) {
    await gus.page.setViewportSize({ width: 390, height });
    await gus.page.evaluate(() => window.scrollTo(0, 0));
    await gus.page.waitForTimeout(300);
    const lock = (await gus.page.getByTestId("lock-in").boundingBox())!;
    expect(lock.y, `Lock it in top at 390x${height}`).toBeGreaterThanOrEqual(0);
    expect(lock.y + lock.height, `Lock it in bottom at 390x${height}`).toBeLessThanOrEqual(height);
    await expect(gus.page.getByTestId("round-timer")).toBeInViewport();
  }
  await gus.page.setViewportSize({ width: 390, height: 844 });
  for (const tab of await gus.page.getByRole("tab").all()) expect((await tab.boundingBox())!.height, "guess tab height").toBeGreaterThanOrEqual(44);
  // the page end is reachable: the map card's bottom clears the fixed bar
  await gus.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await gus.page.waitForTimeout(300);
  const bar = (await gus.page.getByTestId("round-actions").boundingBox())!;
  const lastContent = await gus.page.evaluate(() => {
    const els = [...document.querySelectorAll("main *")].filter((e) => !e.closest('[data-testid="round-actions"]') && (e as HTMLElement).offsetHeight > 0 && !(e as HTMLElement).getAttribute("aria-hidden"));
    return Math.max(...els.map((e) => e.getBoundingClientRect().bottom));
  });
  expect(lastContent).toBeLessThanOrEqual(bar.y + 1);
  // no per-second chatter: the clock isn't a live timer; the announcer is
  await expect(gus.page.getByRole("timer")).toHaveCount(0);
  await expect(gus.page.getByTestId("time-announcer")).toHaveAttribute("aria-live", "assertive");

  await lockGuess(gus, 640_000);
  await lockGuess(host, 700_000);
  await waitForReveal(gus, 1);

  // the reveal: a labelled modal dialog with focus inside; the round behind it is inert
  const dialog = gus.page.getByRole("dialog", { name: /House 1 of 1/ });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(await gus.page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await expect(gus.page.getByTestId("inert-background")).toHaveAttribute("inert", "");
  // Tab never leaves the dialog for the round underneath
  for (let i = 0; i < 6; i++) {
    await gus.page.keyboard.press("Tab");
    expect(await gus.page.evaluate(() => !document.activeElement?.closest('[data-testid="inert-background"]'))).toBe(true);
  }
  await gus.page.waitForTimeout(600); // the dialog scales in from 0.96: measure at rest
  for (const tab of await dialog.getByRole("tab").all()) expect((await tab.boundingBox())!.height, "reveal tab height").toBeGreaterThanOrEqual(44);

  for (const p of [host, gus]) await p.ctx.close();
});
