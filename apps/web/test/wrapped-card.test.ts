import { describe, expect, test } from "vitest";
import { clientIp } from "@/lib/client-ip";
import { cardLimiter, parseCard } from "@/lib/wrapped-card";

const card = { title: "The Great Durban Braai Tour", dates: "3 Jul 2026 - 6 Jul 2026", facts: ["9 expenses", "The big one", "Thandi, 64%"] };

describe("parseCard", () => {
  test("swaps characters the card's font can't draw (dashes, ellipsis)", () => {
    expect(parseCard({ ...card, dates: "3 Jul 2026 – 6 Jul 2026", facts: ["Long story…", "a—b"] })).toEqual({
      ...card,
      dates: "3 Jul 2026 - 6 Jul 2026",
      facts: ["Long story...", "a-b"],
    });
  });

  test("an 80-character fact the app shortened with an ellipsis still fits", () => {
    expect(parseCard({ ...card, facts: ["f".repeat(79) + "…"] })?.facts).toEqual(["f".repeat(79) + "..."]);
  });

  test("drops what the built-in font can't draw, so nothing is fetched from font or emoji servers", () => {
    expect(parseCard({ ...card, title: "Durban \u{1F3D6}️ trip", facts: ["Zoë and 中文 paid"] })).toEqual({
      ...card,
      title: "Durban trip",
      facts: ["Zoë and paid"],
    });
  });

  test("a line of only undrawable characters is refused", () => {
    expect(parseCard({ ...card, title: "\u{1F389}\u{1F389}" })).toBeNull();
  });

  test("accepts a card, trimmed", () => {
    expect(parseCard({ ...card, title: "  Durban  " })).toEqual({ ...card, title: "Durban" });
  });

  test.each([
    ["a 61-character title", { ...card, title: "x".repeat(61) }],
    ["an empty title", { ...card, title: "   " }],
    ["41-character dates", { ...card, dates: "d".repeat(41) }],
    ["four facts", { ...card, facts: ["a", "b", "c", "d"] }],
    ["no facts", { ...card, facts: [] }],
    ["an empty fact", { ...card, facts: ["a", " "] }],
    ["an 81-character fact", { ...card, facts: ["f".repeat(81)] }],
    ["a fact that isn't text", { ...card, facts: [42] }],
    ["not an object", "hello"],
    ["nothing", null],
  ])("rejects %s", (_name, body) => expect(parseCard(body)).toBeNull());
});

describe("cardLimiter", () => {
  test("allows 30 a minute per key, then waits for the minute to pass", () => {
    const allow = cardLimiter();
    for (let i = 0; i < 30; i++) expect(allow("1.2.3.4", 1000 + i)).toBe(true);
    expect(allow("1.2.3.4", 2000)).toBe(false);
    expect(allow("5.6.7.8", 2000)).toBe(true); // someone else
    expect(allow("1.2.3.4", 61_001)).toBe(true);
  });
});

describe("clientIp", () => {
  const from = (value?: string) => new Headers(value === undefined ? {} : { "x-forwarded-for": value });
  test("the proxy's last entry, only when trusted", () => {
    expect(clientIp(from("6.6.6.6, 10.0.0.7"), true)).toBe("10.0.0.7");
    expect(clientIp(from("10.0.0.7"), false)).toBe("unknown");
    expect(clientIp(from("not-an-ip"), true)).toBe("unknown");
    expect(clientIp(from(), true)).toBe("unknown");
  });
});
