import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney as fmt } from "@kitty/money";
import type { CoinTotals } from "@kitty/core";
import { owingFace } from "../src/home/faces";
import { limitStep, stepped } from "../src/home/limitSteps";
import { clearLimit, loadLimit, saveLimit } from "../src/home/limit";

test("save then load returns the same limit", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  expect(await loadLimit("user-a")).toEqual({ currency: "ZAR", minor: 100000 });
});

test("another user key sees no limit", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  expect(await loadLimit("user-b")).toBeNull();
});

test("clear removes it", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  await clearLimit("user-a");
  expect(await loadLimit("user-a")).toBeNull();
});

test("saving again replaces it", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  await saveLimit("user-a", { currency: "ZAR", minor: 50000 });
  expect(await loadLimit("user-a")).toEqual({ currency: "ZAR", minor: 50000 });
});

test("each user's limit is their own: clearing one leaves the other's", async () => {
  await saveLimit("user-a", { currency: "ZAR", minor: 100000 });
  await saveLimit("user-b", { currency: "EUR", minor: 5000 });
  await clearLimit("user-a");
  expect(await loadLimit("user-a")).toBeNull();
  expect(await loadLimit("user-b")).toEqual({ currency: "EUR", minor: 5000 });
});

test.each([
  ["empty", ""],
  ["not JSON", "{not json"],
  ["null", "null"],
  ["a list", "[]"],
  ["an amount that isn't a number", JSON.stringify({ currency: "ZAR", minor: "lots" })],
  ["zero", JSON.stringify({ currency: "ZAR", minor: 0 })],
  ["a negative amount", JSON.stringify({ currency: "ZAR", minor: -100 })],
  ["a fraction of a cent", JSON.stringify({ currency: "ZAR", minor: 12.5 })],
  ["an amount too big to count exactly", JSON.stringify({ currency: "ZAR", minor: 2 ** 53 })],
  ["no currency", JSON.stringify({ minor: 100 })],
  ["a currency that isn't text", JSON.stringify({ currency: 7, minor: 100 })],
])("a corrupt stored value reads as null: %s", async (_, raw) => {
  await AsyncStorage.setItem("kitty.owingLimit.user-a", raw);
  expect(await loadLimit("user-a")).toBeNull();
});

test("only the currency and amount are read back, whatever an older version stored beside them", async () => {
  await AsyncStorage.setItem("kitty.owingLimit.user-a", JSON.stringify({ currency: "ZAR", minor: 100000, countBills: false }));
  expect(await loadLimit("user-a")).toEqual({ currency: "ZAR", minor: 100000 });
});

test.each([
  [100000, -1, 90000],
  [90000, 1, 91000],
  [150000, 1, 160000],
  [10000, -1, 9000],
  [9000, 1, 9100],
  [100, -1, 100], // one step is as low as it goes
  [150, -1, 100],
  [50, -1, 50], // typed below a step: − doesn't put it up
  [50, 1, 150],
] as const)("from %i cents, %i step is %i", (from, by, to) => expect(stepped(from, by, "ZAR")).toBe(to));

test("a currency without cents moves by the same sizes", () => {
  expect(limitStep(1000, "JPY")).toBe(100);
  expect(stepped(1000, -1, "JPY")).toBe(900);
  expect(stepped(1, -1, "JPY")).toBe(1);
});

describe("what the limit screen's coin says", () => {
  const totals = (owe: number, more: Partial<CoinTotals> = {}): CoinTotals => ({ main: "ZAR", owe, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 1, ...more });
  const limit = (minor: number, currency = "ZAR") => ({ currency, minor });

  test("a percentage, rounded down, so it's never 100% too soon", () => {
    expect(owingFace(totals(0), limit(100000))).toEqual({ amount: fmt(0, "ZAR"), line: "0% of your limit", over: false, fraction: 0 });
    expect(owingFace(totals(41900), limit(100000))).toEqual({ amount: fmt(41900, "ZAR"), line: "41% of your limit", over: false, fraction: 0.419 });
    expect(owingFace(totals(99999), limit(100000)).line).toBe("99% of your limit");
    expect(owingFace(totals(100000), limit(100000))).toMatchObject({ line: "100% of your limit", over: false, fraction: 1 });
    expect(owingFace(totals(29), limit(100)).line).toBe("29% of your limit"); // 0.29 × 100 isn't quite 29 to a computer
  });

  test("over it, by how much, with a full ring", () => {
    expect(owingFace(totals(105000), limit(100000))).toMatchObject({ line: `${fmt(5000, "ZAR")} over your limit`, over: true, fraction: 1 });
    expect(owingFace(totals(100001), limit(100000))).toMatchObject({ line: `${fmt(1, "ZAR")} over your limit`, over: true, fraction: 1 }); // a cent is over
  });

  test("only what I owe friends in the main currency counts: not what I'm owed, nor other currencies", () => {
    const mixed = totals(41900, { owed: 900000, owedGroups: 2, oweExtras: [{ currency: "EUR", minor: 500000 }] });
    expect(owingFace(mixed, limit(100000))).toEqual({ amount: fmt(41900, "ZAR"), line: "41% of your limit", over: false, fraction: 0.419 });
  });

  test("no limit, or one in another currency, is just the amount", () => {
    const plain = { amount: fmt(50000, "ZAR"), line: null, over: false, fraction: 0 };
    expect(owingFace(totals(50000), null)).toEqual(plain);
    expect(owingFace(totals(50000), limit(100, "EUR"))).toEqual(plain);
    // the main currency changed under a saved limit: nothing is converted
    expect(owingFace(totals(500, { main: "EUR" }), limit(100000))).toEqual({ amount: fmt(500, "EUR"), line: null, over: false, fraction: 0 });
  });
});
