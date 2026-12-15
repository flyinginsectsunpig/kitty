import { newExpenseForm } from "@kitty/core";
import { previewSplit } from "@kitty/money";
import { expect, test } from "vitest";
import { leftOver, levelShares, withShares } from "@/lib/level";

const [a, b, c, d] = ["a", "b", "c", "d"];
const minor = (shares: { memberId: string; minor: number }[]) => shares.map((s) => s.minor);

test("nobody typed: the same cents as the equal split", () => {
  expect(minor(levelShares(64000, [a!, b!, c!, d!], {}))).toEqual([16000, 16000, 16000, 16000]);
  const preview = previewSplit(1001, "equal", ["a", "b", "c"].map((memberId) => ({ memberId, value: null })));
  expect(levelShares(1001, ["a", "b", "c"], {})).toEqual(preview);
  expect(minor(levelShares(100, [a!, b!, c!], {}))).toEqual([34, 33, 33]);
});

test("what someone typed stays, and the others level out over the rest", () => {
  const shares = levelShares(64000, [a!, b!, c!, d!], { b: 20000 });
  expect(shares.find((s) => s.memberId === "b")!.minor).toBe(20000);
  const others = shares.filter((s) => s.memberId !== "b").map((s) => s.minor);
  expect(others.reduce((x, y) => x + y, 0)).toBe(44000);
  expect(Math.max(...others) - Math.min(...others)).toBeLessThanOrEqual(1);
  expect(shares.map((s) => s.memberId)).toEqual([a, b, c, d]);
});

test("someone typed who isn't in is ignored, and too much typed leaves the others nothing", () => {
  expect(minor(levelShares(1000, [a!, b!], { z: 500 }))).toEqual([500, 500]);
  expect(minor(levelShares(1000, [a!, b!, c!], { a: 1500 }))).toEqual([1500, 0, 0]);
});

test("left over: nothing, some still to split, too much", () => {
  expect(leftOver(64000, levelShares(64000, [a!, b!], { a: 30000, b: 34000 }))).toBe(0);
  expect(leftOver(64000, levelShares(64000, [a!, b!], { a: 30000, b: 32000 }))).toBe(2000);
  expect(leftOver(64000, levelShares(64000, [a!, b!], { a: 40000, b: 30000 }))).toBe(-6000);
});

const state = newExpenseForm({ id: "e", today: "2026-12-15", currency: "ZAR", meId: a!, memberIds: [a!, b!, c!] });

test("the form's state: nothing typed is equal, something typed is exact, in the box's words", () => {
  const filled = { ...state, amount: "640,00" };
  expect(withShares(filled, {}).method).toBe("equal");
  const exact = withShares(filled, { b: 20000 });
  expect(exact.method).toBe("exact");
  expect(exact.participants.map((p) => p.value)).toEqual(["220,00", "200,00", "220,00"]);
});

test("someone out has no value, and ¥ has no cents", () => {
  const yen = { ...state, currency: "JPY", amount: "1000", participants: state.participants.map((p) => (p.memberId === c ? { ...p, included: false } : p)) };
  expect(withShares(yen, { a: 300 }).participants.map((p) => p.value)).toEqual(["300", "700", ""]);
});

test("percent and shares are left as they are", () => {
  const percent = { ...state, method: "percent" as const, amount: "100,00" };
  expect(withShares(percent, { a: 100 })).toBe(percent);
});
