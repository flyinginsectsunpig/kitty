import type { BillLineDto, PersonalDto } from "@kitty/api-client";
import { personalTotals } from "../src/personal/totals";

let n = 0;
function bill(name: string, expectedMinor: number, opts: Partial<BillLineDto> = {}): BillLineDto {
  n += 1;
  return {
    id: `b${n}`,
    name,
    expectedMinor,
    currency: "ZAR",
    varies: false,
    repeat: "monthly",
    dayOfMonth: 1,
    onDate: null,
    dueOn: "2026-12-01",
    paid: false,
    actualMinor: null,
    paidDueOn: null,
    removed: false,
    ...opts,
  };
}
const personal = (bills: BillLineDto[], pay: PersonalDto["pay"] = null): PersonalDto => ({
  pay,
  period: { start: "2026-11-25", end: "2026-12-24" },
  bills,
  later: [],
});

test("unpaid counts expected amounts; committed adds what was actually paid", () => {
  const t = personalTotals(
    personal([bill("Rent", 600000), bill("Netflix", 19900, { paid: true, actualMinor: 19900 }), bill("Electricity", 80000, { varies: true })]),
    "ZAR",
  );
  expect(t).toEqual({ unpaid: 680000, committed: 699900, pay: null, periodEnd: "2026-12-24", otherCurrency: 0 });
});

test("a bill paid at a different amount counts at what was paid", () => {
  expect(personalTotals(personal([bill("Electricity", 80000, { varies: true, paid: true, actualMinor: 110000 })]), "ZAR").committed).toBe(110000);
});

test("bills in another currency are left out and counted as such", () => {
  const t = personalTotals(personal([bill("Rent", 600000), bill("Flat in Lisbon", 90000, { currency: "EUR" })]), "ZAR");
  expect(t).toMatchObject({ unpaid: 600000, committed: 600000, otherCurrency: 1 });
});

test("pay counts only in the main currency", () => {
  expect(personalTotals(personal([], { payMinor: 1800000, currency: "ZAR", payday: 25 }), "ZAR").pay).toBe(1800000);
  expect(personalTotals(personal([], { payMinor: 1800000, currency: "USD", payday: 25 }), "ZAR").pay).toBeNull();
});
