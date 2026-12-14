import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney as fmt } from "@kitty/money";
import { owingFace } from "../src/home/faces";
import { limitStep, stepped } from "../src/home/limitSteps";
import type { CoinTotals } from "../src/home/totals";
import { clearLimit, loadCountBills, loadLimit, saveCountBills, saveLimit } from "../src/home/limit";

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

test("a corrupt stored value reads as null", async () => {
  await AsyncStorage.setItem("kitty.owingLimit.user-a", "{not json");
  expect(await loadLimit("user-a")).toBeNull();
  await AsyncStorage.setItem("kitty.owingLimit.user-a", JSON.stringify({ currency: "ZAR", minor: "lots" }));
  expect(await loadLimit("user-a")).toBeNull();
});

test("bills count toward the limit by default; turning that off is kept per user", async () => {
  expect(await loadCountBills("user-a")).toBe(true);
  await saveCountBills("user-a", false);
  expect(await loadCountBills("user-a")).toBe(false);
  expect(await loadCountBills("user-b")).toBe(true);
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
  const totals = (owe: number): CoinTotals => ({ main: "ZAR", owe, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 1 });
  const bills = (unpaid: number) => ({ unpaid, committed: unpaid, pay: null, periodEnd: "2026-12-31", otherCurrency: 0 });
  const limit = (minor: number) => ({ currency: "ZAR", minor });

  test("a percentage, rounded down, so it's never 100% too soon", () => {
    expect(owingFace(totals(41900), limit(100000), null, true)).toEqual({ amount: fmt(41900, "ZAR"), line: "41% of your limit", over: false, fraction: 0.419 });
    expect(owingFace(totals(99999), limit(100000), null, true).line).toBe("99% of your limit");
    expect(owingFace(totals(100000), limit(100000), null, true)).toMatchObject({ line: "100% of your limit", over: false, fraction: 1 });
    expect(owingFace(totals(29), limit(100), null, true).line).toBe("29% of your limit"); // 0.29 × 100 isn't quite 29 to a computer
  });

  test("over it, by how much, with a full ring", () => {
    expect(owingFace(totals(105000), limit(100000), null, true)).toMatchObject({ line: `${fmt(5000, "ZAR")} over your limit`, over: true, fraction: 1 });
  });

  test("the amount always has the bills in it; the ring only when they count", () => {
    expect(owingFace(totals(50000), limit(100000), bills(60000), true)).toMatchObject({ amount: fmt(110000, "ZAR"), over: true });
    expect(owingFace(totals(50000), limit(100000), bills(60000), false)).toMatchObject({ amount: fmt(110000, "ZAR"), line: "50% of your limit" });
  });

  test("no limit, or one in another currency, is just the amount", () => {
    const plain = { amount: fmt(50000, "ZAR"), line: null, over: false, fraction: 0 };
    expect(owingFace(totals(50000), null, null, true)).toEqual(plain);
    expect(owingFace(totals(50000), { currency: "EUR", minor: 100 }, null, true)).toEqual(plain);
  });
});
