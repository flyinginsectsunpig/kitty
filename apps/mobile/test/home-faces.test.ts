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

describe("with bills and pay", () => {
  const { dayMonth } = require("../src/lib/day-month");
  const P = (p: Partial<import("../src/personal/totals").PersonalTotals>) => ({ unpaid: 0, committed: 0, pay: null, periodEnd: "2026-12-24", otherCurrency: 0, ...p });

  test("You owe adds unpaid bills and says which part is which", () => {
    const { front } = coinFaces(totals({ owe: 36700 }), null, P({ unpaid: 600000, committed: 600000 }));
    expect(front).toMatchObject({ label: "You owe", amount: fmt(636700, "ZAR"), line: `${fmt(36700, "ZAR")} friends · ${fmt(600000, "ZAR")} bills` });
  });

  test("bills alone say so", () => {
    const { front } = coinFaces(totals({}), null, P({ unpaid: 600000, committed: 600000 }));
    expect(front).toMatchObject({ label: "You owe", amount: fmt(600000, "ZAR"), line: `${fmt(600000, "ZAR")} in bills` });
  });

  test("the limit counts bills unless told not to", () => {
    const withBills = coinFaces(totals({ owe: 36700 }), R1000, P({ unpaid: 600000, committed: 600000 })).front;
    expect(withBills).toMatchObject({ lineTone: "owes", ring: { tone: "owes", fraction: 1 } });
    expect(withBills.line).toContain(`${fmt(536700, "ZAR")} over your limit`);
    const friendsOnly = coinFaces(totals({ owe: 36700 }), R1000, P({ unpaid: 600000, committed: 600000 }), false).front;
    expect(friendsOnly.line).toContain(`of your ${fmt(100000, "ZAR")} limit`);
    expect(friendsOnly.ring?.fraction).toBeCloseTo(0.367);
  });

  test("with pay set, the front is what's left of it", () => {
    const { front } = coinFaces(totals({ owe: 36700, owed: 52000 }), null, P({ unpaid: 680000, committed: 699900, pay: 1800000 }));
    expect(front).toMatchObject({ label: "Left of your pay", amount: fmt(1063400, "ZAR"), line: `of ${fmt(1800000, "ZAR")} · until ${dayMonth("2026-12-24")}`, lineTone: "muted" });
    expect(front.ring?.tone).toBe("left");
    expect(front.ring?.fraction).toBeCloseTo(1063400 / 1800000);
  });

  test("past your pay it says by how much", () => {
    const { front } = coinFaces(totals({ owe: 100000 }), null, P({ unpaid: 0, committed: 1820000, pay: 1800000 }));
    expect(front).toMatchObject({ label: "Left of your pay", amount: fmt(0, "ZAR"), line: `${fmt(120000, "ZAR")} over your pay`, lineTone: "owes", ring: { tone: "owes", fraction: 1 } });
  });

  test("its back breaks down what you owe and what you're owed", () => {
    const { back } = coinFaces(totals({ owe: 36700, owed: 52000 }), null, P({ unpaid: 680000, committed: 699900, pay: 1800000 }));
    expect(back).toMatchObject({ label: "You owe", amount: fmt(716700, "ZAR"), line: `${fmt(36700, "ZAR")} friends · ${fmt(680000, "ZAR")} bills · you're owed ${fmt(52000, "ZAR")}` });
  });
});
