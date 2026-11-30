import { describe, it, expect } from "vitest";
import {
  shareTone,
  tierShareEmoji,
  tierFromAccuracy,
  accuracyShareTone,
  accuracyShareEmoji,
  SHARE_EMOJI,
  SHARE_COLOR_DAY,
  SHARE_COLOR_NIGHT,
} from "../share-grid";
import { buildShareText } from "../daily/service";

describe("shareTone", () => {
  it.each([
    ["expert", "bullseye"],
    ["nailed", "close"],
    ["solid", "close"],
    ["ballpark", "miss"],
    ["off", "miss"],
    ["yikes", "miss"],
    ["unknown", "miss"],
  ])("maps %s to %s", (tier, tone) => {
    expect(shareTone(tier)).toBe(tone);
  });
});

describe("share emoji and colours", () => {
  it("matches the card: yellow bullseye, green close, white miss", () => {
    expect(tierShareEmoji("expert")).toBe("🟨");
    expect(tierShareEmoji("nailed")).toBe("🟩");
    expect(tierShareEmoji("solid")).toBe("🟩");
    expect(tierShareEmoji("ballpark")).toBe("⬜");
    expect(tierShareEmoji("off")).toBe("⬜");
    expect(tierShareEmoji("yikes")).toBe("⬜");
  });

  it("never uses a red or orange square", () => {
    const all = Object.values(SHARE_EMOJI).join("");
    expect(all).not.toMatch(/🟥|🟧/u);
  });

  it("uses the yellow, hit and miss tokens on the card", () => {
    expect(SHARE_COLOR_DAY).toEqual({ bullseye: "var(--sold)", close: "var(--hit)", miss: "var(--miss)" });
    expect(SHARE_COLOR_NIGHT).toEqual({ bullseye: "var(--sold)", close: "var(--night-hit)", miss: "var(--night-miss)" });
  });

  it("renders a five-round row in the card order", () => {
    const row = ["expert", "solid", "off", "nailed", "yikes"].map(tierShareEmoji).join("");
    expect(row).toBe("🟨🟩⬜🟩⬜");
  });
});

describe("daily accuracy to tier", () => {
  it.each([
    [100, "expert"],
    [98, "expert"],
    [97, "nailed"],
    [95, "nailed"],
    [94, "solid"],
    [85, "solid"],
    [84, "ballpark"],
    [70, "ballpark"],
    [69, "off"],
    [50, "off"],
    [49, "yikes"],
    [0, "yikes"],
  ])("accuracy %i is %s", (acc, tier) => {
    expect(tierFromAccuracy(acc)).toBe(tier);
  });

  it("gives the daily the same squares as freeplay", () => {
    expect(accuracyShareTone(98)).toBe("bullseye");
    expect(accuracyShareTone(85)).toBe("close");
    expect(accuracyShareTone(84)).toBe("miss");
    expect([99, 90, 72].map(accuracyShareEmoji).join("")).toBe("🟨🟩⬜");
  });

  it("drives the daily text export", () => {
    const text = buildShareText(204, 91, "90+", 3, [99, null, 90, 72]);
    expect(text.split("\n")[1]).toBe("🟨🟩⬜");
  });
});
