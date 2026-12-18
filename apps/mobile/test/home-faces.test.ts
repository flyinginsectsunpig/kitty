import { formatMoney as fmt } from "@kitty/money";
import type { CoinTotals } from "@kitty/core";
import { coinFaces, owingFace } from "../src/home/faces";

const totals = (t: Partial<CoinTotals>): CoinTotals => ({ main: "ZAR", owe: 0, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 2, ...t });
const R1000 = { currency: "ZAR", minor: 100000 };

test("owe front with a limit and another currency", () => {
  const { front } = coinFaces(totals({ owe: 36700, oweExtras: [{ currency: "EUR", minor: 2000 }] }), R1000);
  expect(front).toMatchObject({ label: "You owe", amount: fmt(36700, "ZAR"), line: `and ${fmt(2000, "EUR")} · of your ${fmt(100000, "ZAR")} limit`, lineTone: "muted", setLimit: false });
  expect(front.ring?.tone).toBe("owes");
  expect(front.ring?.fraction).toBeCloseTo(0.367);
});

test("no limit offers to set one and draws no ring", () => {
  const { front } = coinFaces(totals({ owe: 36700 }), null);
  expect(front).toMatchObject({ setLimit: true, ring: null, line: null });
  expect(coinFaces(totals({ owe: 36700, oweExtras: [{ currency: "EUR", minor: 2000 }, { currency: "USD", minor: 1500 }] }), null).front.line).toBe(
    `and ${fmt(2000, "EUR")}, ${fmt(1500, "USD")}`,
  );
});

test("over the limit says by how much, in the owes colour, with a full ring", () => {
  const { front } = coinFaces(totals({ owe: 112000 }), R1000);
  expect(front).toMatchObject({ line: `${fmt(12000, "ZAR")} over your limit`, lineTone: "owes", ring: { tone: "owes", fraction: 1 } });
});

test("a limit in another currency counts as no limit", () => {
  const { front } = coinFaces(totals({ main: "EUR", owe: 5000 }), R1000);
  expect(front).toMatchObject({ setLimit: true, ring: null });
});

test("owing nothing but owed something opens on You're owed, with nothing to flip to", () => {
  const { front, back } = coinFaces(totals({ owed: 52000, owedGroups: 2 }), null);
  expect(front).toMatchObject({ label: "You're owed", amount: fmt(52000, "ZAR"), line: "across 2 groups", ring: { tone: "owed", fraction: 1 } });
  expect(back).toBeNull();
});

test("owing and owed opens on You're owed, with You owe and the limit on the back", () => {
  const { front, back } = coinFaces(totals({ owe: 36700, owed: 52000, owedGroups: 1 }), R1000);
  expect(front).toMatchObject({ label: "You're owed", amount: fmt(52000, "ZAR"), line: "across 1 group", setLimit: false, ring: { tone: "owed", fraction: 1 } });
  expect(back).toMatchObject({ label: "You owe", amount: fmt(36700, "ZAR"), line: `of your ${fmt(100000, "ZAR")} limit`, ring: { tone: "owes" } });
  expect(back?.ring?.fraction).toBeCloseTo(0.367);
});

test("the owed face lists extras first and says group for one", () => {
  const { front } = coinFaces(totals({ owe: 100, owed: 500, owedExtras: [{ currency: "EUR", minor: 2000 }], owedGroups: 1 }), null);
  expect(front).toMatchObject({ label: "You're owed", line: `and ${fmt(2000, "EUR")} · across 1 group` });
});

test("owing only opens on You owe with nothing to flip to, even when it's all in another currency", () => {
  expect(coinFaces(totals({ owe: 100 }), null)).toMatchObject({ front: { label: "You owe", amount: fmt(100, "ZAR") }, back: null });
  expect(coinFaces(totals({ oweExtras: [{ currency: "EUR", minor: 2000 }] }), R1000)).toMatchObject({
    front: { label: "You owe", amount: fmt(0, "ZAR"), line: `and ${fmt(2000, "EUR")} · of your ${fmt(100000, "ZAR")} limit`, ring: { tone: "owes", fraction: 0 } },
    back: null,
  });
});

test("all square has no back", () => {
  const { front, back } = coinFaces(totals({}), R1000);
  expect(front).toMatchObject({ label: "All square", amount: fmt(0, "ZAR"), line: null, ring: null, setLimit: false });
  expect(back).toBeNull();
});

test("the owed side doesn't say across 0 groups", () => {
  expect(coinFaces(totals({ owedExtras: [{ currency: "EUR", minor: 2000 }] }), null).front).toMatchObject({ label: "You're owed", amount: fmt(0, "ZAR"), line: `and ${fmt(2000, "EUR")}` });
});

describe("the limit screen's coin", () => {
  test("says how much of the limit you owe friends, rounded down", () => {
    const face = owingFace(totals({ owe: 36790, owed: 52000 }), R1000);
    expect(face).toMatchObject({ amount: fmt(36790, "ZAR"), line: "36% of your limit", over: false });
    expect(face.fraction).toBeCloseTo(0.3679);
  });

  test("over the limit says by how much, with a full ring", () => {
    expect(owingFace(totals({ owe: 112000 }), R1000)).toEqual({ amount: fmt(112000, "ZAR"), line: `${fmt(12000, "ZAR")} over your limit`, over: true, fraction: 1 });
  });

  test("no limit, or one in another currency, draws no ring", () => {
    expect(owingFace(totals({ owe: 36700 }), null)).toEqual({ amount: fmt(36700, "ZAR"), line: null, over: false, fraction: 0 });
    expect(owingFace(totals({ main: "EUR", owe: 5000 }), R1000)).toEqual({ amount: fmt(5000, "EUR"), line: null, over: false, fraction: 0 });
  });
});
