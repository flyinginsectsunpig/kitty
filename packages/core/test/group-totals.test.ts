import type { GroupSummaryDto } from "@kitty/api-client";
import { expect, test } from "vitest";
import { coinTotals } from "../src/group/totals";

let n = 0;
/** A group summary in `base`, with my net in each [currency, netMinor] given. */
function g(base: string, ...nets: [string, number][]): GroupSummaryDto {
  n += 1;
  return {
    id: `g${n}`,
    name: `Group ${n}`,
    baseCurrency: base,
    memberCount: 2,
    myNet: nets.map(([currency, netMinor]) => ({ currency, netMinor })),
    createdAt: "2026-11-01T00:00:00Z",
  } as GroupSummaryDto;
}

test("sums negatives into owe and positives into owed, per currency", () => {
  const t = coinTotals([g("ZAR", ["ZAR", -36700]), g("ZAR", ["ZAR", 52000]), g("ZAR", ["ZAR", -1000], ["EUR", -2000])]);
  expect(t).toMatchObject({
    main: "ZAR",
    owe: 37700,
    owed: 52000,
    oweExtras: [{ currency: "EUR", minor: 2000 }],
    owedExtras: [],
    owedGroups: 1,
    groupCount: 3,
  });
});

test("extras are sorted by currency code", () => {
  const t = coinTotals([g("ZAR", ["USD", 500], ["EUR", 300])]);
  expect(t.owedExtras).toEqual([
    { currency: "EUR", minor: 300 },
    { currency: "USD", minor: 500 },
  ]);
});

test("main currency is the base most groups use; a tie goes to the first", () => {
  expect(coinTotals([g("EUR"), g("ZAR"), g("ZAR")]).main).toBe("ZAR");
  expect(coinTotals([g("USD"), g("ZAR")]).main).toBe("USD");
});

test("no groups: ZAR, nothing owed", () => {
  expect(coinTotals([])).toMatchObject({ main: "ZAR", owe: 0, owed: 0, oweExtras: [], owedExtras: [], owedGroups: 0, groupCount: 0 });
});

test("a group that owes me in two currencies counts once", () => {
  expect(coinTotals([g("ZAR", ["ZAR", 100], ["EUR", 200])]).owedGroups).toBe(1);
});
