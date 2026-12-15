import { expect, test } from "vitest";
import { faceLetter, faceTint } from "../src/face";

test("a name always gets the same colours, and a few names land on different ones", () => {
  expect(faceTint("Thandi")).toBe(faceTint("Thandi"));
  expect(new Set(["Ann", "Ben", "Cat", "Dee", "Eve", "Fay"].map((n) => faceTint(n).light.bg)).size).toBeGreaterThan(3);
});

// The colours people already know themselves by: changing the rule would recolour everyone.
test.each([["Thandi", "#ffedd5"], ["Sipho", "#ffe4e6"], ["Lerato", "#e0f2fe"], ["Sam", "#fef3c7"]])("%s keeps the circle they have today", (name, bg) => {
  expect(faceTint(name).light.bg).toBe(bg);
});

test("the letter is the name's first, as a capital, whole even when it's an emoji, and ? without a name", () => {
  expect(["sam", "  ann", "Élodie", "😀 Zed", "   "].map(faceLetter)).toEqual(["S", "A", "É", "😀", "?"]);
});
