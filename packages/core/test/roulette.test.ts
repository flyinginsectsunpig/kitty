import type { SpinDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { errorMessage } from "../src/errors";
import { percentages, spinActivity, ticketsLabel } from "../src/roulette";

const entry = (memberId: string, displayName: string, tickets: number) => ({ memberId, displayName, tickets, chance: 0 });

const spin = (mode: string, entries: SpinDto["entries"]): SpinDto => ({
  id: "s1",
  mode,
  entries,
  winnerMemberId: "m1",
  winnerDisplayName: "Sipho",
  spunByMemberId: "m2",
  spunByDisplayName: "Thandi",
  createdAt: "2026-11-30T18:00:00Z",
});

test("percentages are whole and add up to 100, largest remainders first", () => {
  expect(percentages([7, 4, 4])).toEqual([47, 27, 26]);
  expect(percentages([1, 1, 1])).toEqual([34, 33, 33]);
  expect(percentages([10, 1])).toEqual([91, 9]);
  expect(percentages([10, 4, 1])).toEqual([67, 27, 6]);
});

test("a ticket label says how many and what share", () => {
  expect(ticketsLabel(entry("m1", "Sipho", 7), 47)).toBe("Sipho 7 tickets (47%)");
  expect(ticketsLabel(entry("m1", "You", 1), 9)).toBe("You 1 ticket (9%)");
});

test("a weighted spin names who pays, who spun, and everyone's tickets", () => {
  const line = spinActivity(spin("weighted", [entry("m1", "Sipho", 7), entry("m2", "Thandi", 4), entry("m3", "Lerato", 4)]), "Thandi");
  expect(line.text).toBe("Roulette (weighted): Sipho pays. Spun by Thandi");
  expect(line.detail).toBe("Sipho 7 tickets (47%) · Thandi 4 tickets (27%) · Lerato 4 tickets (26%)");
});

test("an equal spin lists who was in it", () => {
  const line = spinActivity(spin("equal", [entry("m1", "Sipho", 1), entry("m2", "Thandi", 1), entry("m3", "Lerato", 1)]), "Thandi");
  expect(line.text).toBe("Roulette (equal): Sipho pays. Spun by Thandi");
  expect(line.detail).toBe("In it: Sipho, Thandi, Lerato");
});

test("changed chances have their own message", () =>
  expect(errorMessage("chances_changed")).toBe("The chances changed. Check them and spin again."));
