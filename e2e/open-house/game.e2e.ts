import { expect, test } from "@playwright/test";
import { DESKTOP, PHONE, assertNoEarlyAnswer, hostOpenHouse, joinByLink, joinByTypedCode, lockGuess, newPlayer, waitForReveal, waitForRound } from "./helpers";

/**
 * Spec multiplayer §11 (P3 slice): three browser contexts play a 3-house open house end to end:
 * host → join by invite link and by typed code → a lobby settings change reaches the guests →
 * start → guess → reveal (every guess, server-scored) → standings → final → rematch. One player
 * reloads mid-round after locking and comes back with the guess kept (snapshot restore). Every
 * WebSocket frame is recorded and audited: no house's price reaches any browser before its reveal.
 */
test("three players: create, join, play 3 houses with a mid-round reload, final, rematch", async ({ browser }) => {
  const host = await newPlayer(browser, "Hana", DESKTOP);
  const gus = await newPlayer(browser, "Gus", DESKTOP);
  const ivy = await newPlayer(browser, "Ivy", PHONE);
  const all = [host, gus, ivy];

  // --- create + join
  const code = await hostOpenHouse(host, 3);
  const link = await host.page.getByTestId("invite-link").getAttribute("title");
  expect(link).toMatch(new RegExp(`/join/${code}$`));
  await expect(host.page.getByTestId("start-game")).toBeDisabled(); // alone: can't start

  await joinByLink(gus, link!);
  await joinByTypedCode(ivy, code);
  for (const p of all) await expect(p.page.getByTestId("player-count")).toHaveText("3/12");
  await expect(gus.page.getByTestId("waiting-for-host")).toContainText("Hana");

  // --- a settings change in the lobby reaches the guests (read-only for them)
  await host.page.getByRole("button", { name: "More seconds" }).click();
  for (const p of [gus, ivy]) await expect(p.page.getByTestId("settings-summary")).toContainText("3 houses · 50 s to guess");
  await expect(gus.page.getByRole("button", { name: "More seconds" })).toHaveCount(0);

  // --- start
  await expect(host.page.getByTestId("start-game")).toBeEnabled();
  await host.page.getByTestId("start-game").click();
  for (const p of all) await waitForRound(p, 1);

  const guesses: Record<string, number[]> = { Hana: [450_000, 1_200_000, 800_000], Gus: [600_000, 900_000, 2_500_000], Ivy: [350_000, 700_000, 1_500_000] };

  for (let n = 1; n <= 3; n++) {
    if (n > 1) for (const p of all) await waitForRound(p, n);
    // Every player sees the same house.
    const where = await host.page.locator("h2.h3").first().textContent();
    for (const p of [gus, ivy]) await expect(p.page.locator("h2.h3").first()).toHaveText(where!);

    if (n === 2) {
      // Gus locks, reloads mid-round, and is back in round 2 with his guess kept.
      await lockGuess(gus, guesses.Gus[1]);
      await gus.page.reload();
      await waitForRound(gus, 2);
      await expect(gus.page.getByTestId("locked-guess")).toContainText("$900,000");
      await expect(host.page.getByTestId("lock-count")).toHaveText("1 of 3 locked in");
      await lockGuess(host, guesses.Hana[1]);
      await expect(gus.page.getByTestId("lock-count")).toHaveText("2 of 3 locked in");
      await lockGuess(ivy, guesses.Ivy[1]);
    } else {
      await lockGuess(host, guesses.Hana[n - 1]);
      await expect(gus.page.getByTestId("lock-count")).toHaveText("1 of 3 locked in");
      await lockGuess(gus, guesses.Gus[n - 1]);
      await lockGuess(ivy, guesses.Ivy[n - 1]);
    }

    // All locked → the server reveals early; everyone sees the same price and all 3 guesses.
    const price = await waitForReveal(host, n);
    expect(price).toBeGreaterThan(0);
    for (const p of [gus, ivy]) expect(await waitForReveal(p, n)).toBe(price);
    for (const p of all) {
      await expect(p.page.getByTestId("result-row")).toHaveCount(3);
      await expect(p.page.getByTestId("axis-label")).toHaveCount(3);
      assertNoEarlyAnswer(p, price);
    }

    // The standings tab: totals only ever come from the server.
    await gus.page.getByRole("tab", { name: "Standings" }).click();
    await expect(gus.page.getByTestId("standing-row")).toHaveCount(3);
    await host.page.getByTestId("next").click();
  }

  // --- final
  for (const p of all) {
    await expect(p.page.getByTestId("final")).toBeVisible({ timeout: 30_000 });
    await expect(p.page.getByTestId("podium-place")).toHaveCount(3);
    await expect(p.page.getByTestId("breakdown").locator("tbody tr")).toHaveCount(3);
  }
  const winner = await host.page.getByTestId("final-winner").textContent();
  for (const p of [gus, ivy]) {
    const theirs = (await p.page.getByTestId("final-winner").textContent())!;
    // "You win" on the winner's own screen, "<name> wins" elsewhere: same winner either way.
    if (!/^You /.test(theirs) && !/^You /.test(winner!)) expect(theirs).toBe(winner);
  }
  await expect(gus.page.getByTestId("rematch")).toHaveCount(0);

  // --- rematch: everyone back in the lobby, same players
  await host.page.getByTestId("rematch").click();
  for (const p of all) {
    await expect(p.page.getByTestId("player-list")).toBeVisible();
    await expect(p.page.getByTestId("player-count")).toHaveText("3/12");
  }

  for (const p of all) await p.ctx.close();
});
