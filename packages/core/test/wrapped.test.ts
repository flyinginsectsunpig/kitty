import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { WrappedDto } from "@kitty/api-client";
import { describe, expect, test } from "vitest";
import { builtinWrapped, cardFacts, datesLabel, formatDay, moments, wrappedRange } from "../src/wrapped";

type Case = { name: string; facts: Omit<WrappedDto, "you">; expected: { title: string; lines: Record<string, string> } };
const cases: Case[] = JSON.parse(readFileSync(fileURLToPath(new URL("../../../contracts/fixtures/wrapped-lines.json", import.meta.url)), "utf8"));
const money = (minor: number) => ({ currency: "ZAR", minor, text: `R ${minor / 100},00` });
const withYou = (facts: Case["facts"], count = 3, share = 1200): WrappedDto => ({ ...facts, you: { share: money(share), count } });

describe("built-in lines match the shared fixture", () => {
  test.each(cases)("$name", ({ facts, expected }) => {
    const { title, lines } = builtinWrapped(withYou(facts));
    expect(title).toBe(expected.title);
    const { you: _you, ...group } = lines;
    expect(group).toEqual(expected.lines);
  });
});

test("dates read like 30 Nov 2026", () => {
  expect(formatDay("2026-11-30")).toBe("30 Nov 2026");
  expect(formatDay("2026-01-05")).toBe("5 Jan 2026");
  expect(datesLabel("2026-03-12", "2026-11-30")).toBe("12 Mar 2026 – 30 Nov 2026");
  expect(datesLabel("2026-11-30", "2026-11-30")).toBe("30 Nov 2026");
  expect(datesLabel(null, null)).toBe("");
});

test("your bit says your share, or that you sat it out", () => {
  const full = cases[0]!.facts;
  expect(builtinWrapped(withYou(full, 3, 1200)).lines.you).toBe("You were in 3 of them. Your share: R 12,00.");
  expect(builtinWrapped(withYou(full, 0, 0)).lines.you).toBe("You sat this one out.");
});

test("moments use the AI's words in order, never for your bit, and skip what's empty", () => {
  const facts = withYou(cases[1]!.facts); // one expense: no busiest day
  const shown = moments(facts, { title: "Pizza Night", lines: { total: "One glorious pizza.", you: "AI must not write this", busiest: "nope" } });
  expect(shown.map((m) => m.key)).toEqual(["title", "total", "bigOne", "banker", "where", "you"]);
  expect(shown[0]!.line).toBe("Pizza Night");
  expect(shown[1]!.line).toBe("One glorious pizza.");
  expect(shown[2]!.line).toBe(builtinWrapped(facts).lines.bigOne); // the AI gave no line for it
  expect(shown.at(-1)!.line).toBe(builtinWrapped(facts).lines.you);
});

test("ranges", () => {
  expect(wrappedRange("everything", "2026-11-30")).toEqual({});
  expect(wrappedRange("thisMonth", "2026-11-30")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  expect(wrappedRange("lastMonth", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  expect(wrappedRange("lastMonth", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  expect(wrappedRange("thisYear", "2026-11-30")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
});

test("every moment but the title carries its big fact from the ledger, whatever the words say", () => {
  const facts = withYou(cases[0]!.facts); // Durban trip
  const shown = moments(facts, { title: "Durban!", lines: { banker: "Thandi, queen of the tab." } });
  const figure = Object.fromEntries(shown.map((m) => [m.key, m.figure]));
  expect(figure).toEqual({
    title: undefined,
    total: facts.group.total.text,
    bigOne: facts.group.bigOne!.amount.text,
    banker: "64%",
    where: facts.group.topCategory!.total.text,
    busiest: "4 Jul 2026",
    you: facts.you.share.text,
  });
});

test("the card's facts are Kitty's own lines, so each carries its number", () => {
  const facts = withYou(cases[0]!.facts);
  const own = builtinWrapped(facts).lines;
  expect(cardFacts(facts)).toEqual([own.total, own.bigOne, own.banker]);
  expect(cardFacts(withYou(cases[1]!.facts))).toHaveLength(3);
});
