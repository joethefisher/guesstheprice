import { describe, it, expect } from "vitest";
import { isGamePath } from "../FooterGate";

describe("isGamePath", () => {
  it("hides the site footer on the game routes", () => {
    expect(isGamePath("/play")).toBe(true);
    expect(isGamePath("/play/summary")).toBe(true);
    expect(isGamePath("/play/")).toBe(true);
  });

  it("keeps it on home, leaderboard, the daily and content pages", () => {
    for (const p of ["/", "/leaderboard", "/daily", "/how-it-works", "/cities/wa/seattle", "/player", null]) {
      expect(isGamePath(p)).toBe(false);
    }
  });
});
