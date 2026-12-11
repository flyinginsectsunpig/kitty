import { formatMoney as fmt } from "@kitty/money";
import { coinFaces } from "../src/home/faces";
import type { CoinTotals } from "../src/home/totals";

const totals = (t: Partial<CoinTotals>): CoinTotals => ({ main: "ZAR", owe: 0, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 2, ...t });
const R1000 = { currency: "ZAR", minor: 100000 };

test("owe front with a limit and another currency", () => {
  const { front } = coinFaces(totals({ owe: 36700, oweExtras: [{ currency: "EUR", minor: 2000 }], owed: 52000, owedGroups: 1 }), R1000);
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

test("owing nothing but owed something opens on You're owed", () => {
  const { front, back } = coinFaces(totals({ owed: 52000, owedGroups: 2 }), null);
  expect(front).toMatchObject({ label: "You're owed", amount: fmt(52000, "ZAR"), line: "across 2 groups", ring: { tone: "owed", fraction: 1 } });
  expect(back?.label).toBe("You owe");
});

test("the owed face lists extras first and says group for one", () => {
  const { back } = coinFaces(totals({ owe: 100, owed: 500, owedExtras: [{ currency: "EUR", minor: 2000 }], owedGroups: 1 }), null);
  expect(back).toMatchObject({ label: "You're owed", line: `and ${fmt(2000, "EUR")} · across 1 group` });
});

test("owed face has no ring when nothing is owed", () => {
  expect(coinFaces(totals({ owe: 100 }), null).back?.ring).toBeNull();
});

test("all square has no back", () => {
  const { front, back } = coinFaces(totals({}), R1000);
  expect(front).toMatchObject({ label: "All square", amount: fmt(0, "ZAR"), line: null, ring: null, setLimit: false });
  expect(back).toBeNull();
});

test("the owed side doesn't say across 0 groups", () => {
  expect(coinFaces(totals({ owe: 100 }), null).back?.line).toBeNull();
});
